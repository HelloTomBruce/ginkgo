import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import { comparePinnedRecords } from "@/lib/pinnedOrder";
import { getSessionStorageDir, writeJsonAtomic } from "@/lib/storagePaths";

/**
 * 会话存储层（server-only：依赖 node:fs，禁止在客户端组件引入）。
 *
 * 单个会话 = data/sessions/<id>.json 一个文件（不可变值对象，更新即整体替换）：
 * - 列表只回摘要（不含 messages 全文 + messageCount），避免载荷膨胀
 * - 活跃会话指针存 data/sessions/_meta.json（readAll 只扫 sess_*.json，无碰撞）
 * - 写入走「临时文件 + fsync + rename」原子替换（writeJsonAtomic），崩溃不留半截文件
 * - 坏 JSON / 形态不符的文件静默跳过（沿用 dashboardStore 容错哲学）
 * - messages 结构宽容：只校验 {id, role} 锚点字段，parts/toolInvocations 等
 *   AI SDK 扩展字段原样透传（存储层不绑定具体 SDK 版本的消息结构）
 *
 * context 命名空间（TASK-123 · O5，磁盘 v2 形态）：
 * - `context.host`：宿主治理键（lastPromptTokens/summary/summaryUptoMessageId/
 *   pendingHumanInput/resumable）——平台（llm 编排）独占写，应用通道写被拒；
 * - `context.apps[appId]`：应用通道键（pendingPlan + 应用自有扩展键）——按
 *   appId 隔离，宿主治理键混入即结构化拒绝（DEC-1798185079292 收口）；
 * - 顶层 `schemaVersion`：状态 schema 版本（缺省/1 = 旧扁平 context，2 = 命名空间）。
 * - 双读单写窗口：读路径同时识别旧扁平与新命名空间（旧扁平在内存归一为命名
 *   形态投影），写一律落新形态；迁移管线见 migrateSessionContextNamespaces。
 * - 消费者投影：get/list/update 返回的 record.context 恒为「扁平合并视图」
 *   （host 键 + apps[record.appId] 键），llm 编排 / 客户端 API / app-sdk 通道
 *   消费面零改动；命名空间形态只存在于磁盘与命名空间增量 patch（内部写路径）。
 *
 * 纯校验（validateSessionFields）与 IO 分离；工厂 createSessionStore 由调用方
 * 注入目录，应用级单例见文件底部。
 */

export const SESSION_TITLE_MAX = 200;
/** 单会话消息条数上限 */
export const SESSION_MESSAGES_MAX = 1000;
/** 单会话 messages 序列化上限（8MB；超出 413） */
export const SESSION_MESSAGES_PAYLOAD_MAX = 8 * 1024 * 1024;
/** 单条消息 id / context.summaryUptoMessageId 上限 */
export const SESSION_MESSAGE_ID_MAX = 200;
/** 上下文摘要上限（64KB，TASK-033 摘要缓存） */
export const SESSION_CONTEXT_SUMMARY_MAX = 64 * 1024;
/**
 * 上下文状态键（pendingHumanInput/resumable）标量字段上限（TASK-124 C0-A）：
 * id/purpose/askedAt/runId/reason/at 属短标识或枚举，上限防御性收敛，
 * 防模型幻觉输出把会话 JSON 撑爆（instruction 单独放宽，见下）。
 */
export const SESSION_CONTEXT_STATE_FIELD_MAX = 200;
/** 挂起指引文本上限（模型生成，与摘要同量级收敛到 8KB） */
export const SESSION_CONTEXT_INSTRUCTION_MAX = 8 * 1024;
/**
 * 增量合并后 context 总大小上限（字节；TASK-123 复用 64KB 既有约束值）：
 * host + apps 两域合并后整体序列化超限 → 413（经 funnel 遥测可见）。
 */
export const SESSION_CONTEXT_TOTAL_MAX = SESSION_CONTEXT_SUMMARY_MAX;
/**
 * 会话状态 schema 版本（TASK-123 命名空间迁移）：
 * 1/缺省 = 旧扁平 context（迁移前存量）；2 = host/apps 命名空间（现行写形态）。
 */
export const SESSION_STATE_SCHEMA_VERSION = 2;
/** 旧扁平 context 的 schema 版本（读路径识别用） */
export const SESSION_STATE_SCHEMA_VERSION_LEGACY = 1;
/**
 * 宿主治理键域（context.host，TASK-123）：平台独占写。应用通道（apps 域）
 * patch 触碰其中任一键 → 结构化拒绝（DEC-1798185079292）。
 */
export const SESSION_HOST_CONTEXT_KEYS = [
  "lastPromptTokens",
  "summary",
  "summaryUptoMessageId",
  "pendingHumanInput",
  "pendingInteraction",
  "resumable",
] as const;
export type SessionHostContextKey = (typeof SESSION_HOST_CONTEXT_KEYS)[number];
/** 应用 ID 命名规则：1~64 位字母、数字、下划线、中划线 */
export const APP_ID_RE = /^[a-z0-9_-]{1,64}$/i;
/** 源 id 规则与数据源配置层一致（packages/ginkgo-datasources SOURCE_ID_PATTERN） */
const SOURCE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

const ID_RE = /^sess_[0-9a-f]{8}$/;
/** 活跃指针文件名：下划线前缀，天然避开 readAll 的 sess_*.json 扫描 */
const META_FILE = "_meta.json";

/**
 * 消息锚点结构：存储层只承诺这两个字段存在，
 * 其余字段（content/parts/toolInvocations/annotations…）原样保留。
 */
export interface SessionMessage {
  id: string;
  role: string;
  [key: string]: unknown;
}

/** 上下文治理元数据（TASK-033）：token 锚点与摘要缓存，投影式压缩的会话级状态 */
export interface SessionContextMeta {
  /** 最近一次响应 usage.promptTokens 实测值（下次估算的锚点） */
  lastPromptTokens?: number;
  /** 旧历史摘要文本（第二道压缩产物，缓存复用） */
  summary?: string;
  /** 摘要覆盖到的最后一条消息 id（增量更新依据） */
  summaryUptoMessageId?: string;
  /**
   * 应用编排待执行状态（应用经 sessions 通道读写，如分析方法卡 id 列表；
   * 与 @ginkgolab/llm 的 SessionContextMeta 同构）。
   * null = 显式清除（DEC-1798185257155③：三状态键统一 null=清除，契约同步
   * `| null`；历史置空写法 {methodIds: []} 继续有效）。
   */
  pendingPlan?: ({ methodIds: string[] } & Record<string, unknown>) | null;
  /**
   * HITL 挂起标记（llm 平台级写读）：模型发起 request_human_input 后写入；
   * 用户回应后的下一 run 消费（注入系统段）并写 null 清除。
   * 卡片渲染数据经时间线注解并行下发，不经本键。
   */
  pendingHumanInput?: {
    id: string;
    purpose: string;
    instruction: string;
    askedAt: string;
  } | null;
  /**
   * 交互卡挂起标记（InteractionSpec，llm 平台级写读）：controls 形态挂起，
   * interactionReply 配对消费后写 null 清除。旧 pendingHumanInput 只读兼容。
   */
  pendingInteraction?: {
    id: string;
    title: string;
    kind: "collect" | "confirm";
    controls: unknown[];
    askedAt: string;
  } | null;
  /**
   * 断点续跑标记（llm 平台级写）：run 以非正常终态结束（预算熔断/步数截断/
   * 中止）时写入 { runId, reason, at }；正常终态写 null 清除。
   * T0.4 评级 low（「继续」入口未落地，消费侧缺位）；键位先补齐防再漂移。
   */
  resumable?: { runId: string; reason: string; at: string } | null;
  [key: string]: unknown;
}

/**
 * 宿主治理域（context.host，TASK-123）：五键由平台（llm 编排）独占写，
 * 应用通道 / 应用域 patch 触碰即结构化拒绝。
 */
export interface SessionHostContext {
  /** 最近一次响应 usage.promptTokens 实测值（下次估算的锚点） */
  lastPromptTokens?: number;
  /** 旧历史摘要文本（第二道压缩产物，缓存复用） */
  summary?: string;
  /** 摘要覆盖到的最后一条消息 id（增量更新依据） */
  summaryUptoMessageId?: string;
  /** HITL 挂起标记（写对象 = 挂起；写 null = 用户回应后清除） */
  pendingHumanInput?: {
    id: string;
    purpose: string;
    instruction: string;
    askedAt: string;
  } | null;
  /**
   * 交互卡挂起标记（InteractionSpec，docs/interaction-spec-plan.md；llm 平台级
   * 写读）：request_human_input controls 形态写入；interactionReply 按 id 配对
   * 消费（或自由文本兜底）后写 null 清除。旧 pendingHumanInput 保留只读兼容。
   */
  pendingInteraction?: {
    id: string;
    title: string;
    kind: "collect" | "confirm";
    controls: unknown[];
    askedAt: string;
  } | null;
  /** 断点续跑标记（非正常终态写对象；正常终态写 null 清除） */
  resumable?: { runId: string; reason: string; at: string } | null;
}

/**
 * context 命名空间形态（磁盘 v2，TASK-123）：
 * - host：宿主治理键域（SessionHostContext）；
 * - apps：按 appId 键控的应用域（pendingPlan + 应用自有键，域内键透传）。
 * 消费者（llm / API / 应用通道）只见扁平合并投影，本形态仅存于磁盘与
 * 命名空间增量 patch（内部写路径）。
 */
export interface NamespacedSessionContext {
  host?: SessionHostContext;
  apps?: Record<string, Record<string, unknown>>;
}

export interface SessionRecord {
  id: string;
  /** 所属应用 ID；缺省回落至 DEFAULT_APP_ID（registry 唯一定义） */
  appId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: SessionMessage[];
  /** 会话启用的数据源 id；undefined = 全选（跟随全局启用项） */
  enabledSources?: string[];
  /**
   * 上下文治理元数据（可选；缺省 = 从未计量/压缩过）。
   * 本字段是**扁平合并投影**（host 键 + 本会话应用域键），命名空间形态
   * （context.host / context.apps[appId]）只在磁盘 v2 文件上存在。
   */
  context?: SessionContextMeta;
  /**
   * 会话状态 schema 版本（TASK-123）：1/缺省 = 旧扁平 context（存量文件，
   * 双读窗口）；2 = host/apps 命名空间（现行写形态）。
   */
  schemaVersion?: number;
  /** 先出思路开关（Plan-first）；undefined = 默认开（true） */
  planMode?: boolean;
  /** 所属工作区 ID；未指定时归入默认工作区 */
  workspaceId?: string;
  /** 置顶时间戳（正整数，存在即置顶，按置顶时间降序排列） */
  pinnedAt?: number;
}

/** 列表摘要：不含 messages 全文 */
export type SessionSummary = Omit<SessionRecord, "messages"> & {
  appId: string;
  messageCount: number;
  workspaceId?: string;
};

export function toSummary(record: SessionRecord): SessionSummary {
  return {
    id: record.id,
    appId: record.appId ?? DEFAULT_APP_ID,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.workspaceId !== undefined ? { workspaceId: record.workspaceId } : {}),
    ...(record.enabledSources !== undefined
      ? { enabledSources: record.enabledSources }
      : {}),
    ...(record.planMode !== undefined ? { planMode: record.planMode } : {}),
    ...(record.context !== undefined ? { context: record.context } : {}),
    ...(record.schemaVersion !== undefined
      ? { schemaVersion: record.schemaVersion }
      : {}),
    ...(record.pinnedAt !== undefined ? { pinnedAt: record.pinnedAt } : {}),
    messageCount: record.messages.length,
  };
}

/** 入参宽容（未经校验的 JSON body）；校验统一收敛在 validateSessionFields */
export interface SessionWriteInput {
  appId?: unknown;
  workspaceId?: unknown;
  title?: unknown;
  messages?: unknown;
  /** 数组 = 设置；null = 清除（恢复全选语义）；undefined = 不改动 */
  enabledSources?: unknown;
  /**
   * 两种形态（TASK-123）：
   * - 扁平增量（既有 API 形态）：按键域路由——宿主治理键 → context.host，
   *   应用键（pendingPlan 等）→ context.apps[本会话 appId]；
   * - 命名空间增量（内部写路径：应用通道收窄包装 / 迁移管线）：
   *   { host?: {...}, apps?: { [appId]: {...} } }，host/apps 为 v2 保留键名；
   * null = 整体清除（rewind 语义，两域一并清除）；undefined = 不改动。
   */
  context?: unknown;
  /** boolean = 设置；null = 恢复默认（开）；undefined = 不改动 */
  planMode?: unknown;
  /** 正整数时间戳 = 置顶；null = 取消置顶；undefined = 不改动 */
  pinnedAt?: unknown;
  /** 仅 create 生效：迁移旧数据时保留原始时间戳 */
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface ValidFields {
  appId?: string;
  workspaceId?: string | null;
  title?: string;
  messages?: SessionMessage[];
  /** undefined = 未提供；null = 显式清除；数组 = 设置 */
  enabledSources?: string[] | null;
  /** 扁平规范化 meta 或已校验命名空间增量（形态由 isNamespacedContext 判别） */
  context?: SessionContextMeta | NamespacedSessionContext | null;
  /** undefined = 未提供；null = 恢复默认；boolean = 设置 */
  planMode?: boolean | null;
  /** undefined = 未提供；null = 取消置顶；number = 置顶时间戳 */
  pinnedAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
}

export type SessionVerdict<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 413; errors: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

/** 非空且有界字符串（上下文状态键标量字段的统一形态判定） */
function isBoundedString(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= max;
}

/** 消息形态校验：数组长度 + 每条 {id, role} 锚点 + 序列化总量预算 */
function validateMessages(raw: unknown): SessionVerdict<SessionMessage[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, status: 400, errors: ["messages 必须是数组"] };
  }
  if (raw.length > SESSION_MESSAGES_MAX) {
    return {
      ok: false,
      status: 413,
      errors: [`messages 超过 ${SESSION_MESSAGES_MAX} 条上限`],
    };
  }
  for (let i = 0; i < raw.length; i++) {
    const m = raw[i];
    if (!isRecord(m)) {
      return { ok: false, status: 400, errors: [`messages[${i}] 必须是对象`] };
    }
    if (
      typeof m.id !== "string" ||
      m.id.length === 0 ||
      m.id.length > SESSION_MESSAGE_ID_MAX
    ) {
      return {
        ok: false,
        status: 400,
        errors: [
          `messages[${i}].id 必须是 1~${SESSION_MESSAGE_ID_MAX} 字符的字符串`,
        ],
      };
    }
    if (typeof m.role !== "string" || m.role.length === 0 || m.role.length > 32) {
      return {
        ok: false,
        status: 400,
        errors: [`messages[${i}].role 必须是非空字符串`],
      };
    }
  }
  // 总量预算按序列化长度计（内容形态多样，序列化是唯一公平口径）
  const payloadBytes = Buffer.byteLength(JSON.stringify(raw), "utf-8");
  if (payloadBytes > SESSION_MESSAGES_PAYLOAD_MAX) {
    return {
      ok: false,
      status: 413,
      errors: [
        `messages 序列化大小超过 ${SESSION_MESSAGES_PAYLOAD_MAX} 字符上限（8MB）`,
      ],
    };
  }
  return { ok: true, value: raw as SessionMessage[] };
}

function validateContextMeta(raw: unknown): SessionVerdict<SessionContextMeta> {
  if (!isRecord(raw)) {
    return { ok: false, status: 400, errors: ["context 必须是对象"] };
  }
  const errors: string[] = [];
  // v2 命名空间保留键（TASK-123）：扁平形态下出现 host/apps 键名 → 显式 400
  //（此前会被白名单静默丢弃——显式拒绝防应用扩展键撞保留命名空间名）
  if ("host" in raw) {
    errors.push("context.host 是 v2 保留命名空间键（扁平形态不接受写入）");
  }
  if ("apps" in raw) {
    errors.push("context.apps 是 v2 保留命名空间键（扁平形态不接受写入）");
  }
  const meta: SessionContextMeta = {};
  validateHostKeysInto(raw, meta, errors);
  validatePendingPlanInto(raw, "context.pendingPlan", meta, errors);
  if (errors.length > 0) return { ok: false, status: 400, errors };
  return { ok: true, value: meta };
}

/**
 * 宿主治理键（5 键）校验与装载（扁平白名单与 context.host 子树共用，TASK-123）：
 * 语义与 TASK-124 C0-A 修复完全一致——null 清除存活（pendingHumanInput/resumable
 * 存字面 null；锚点键 null 归一为未提供）、非法形态 400。
 */
function validateHostKeysInto(
  raw: Record<string, unknown>,
  host: SessionHostContext,
  errors: string[]
): void {
  if (raw.lastPromptTokens !== undefined && raw.lastPromptTokens !== null) {
    if (!isPositiveInt(raw.lastPromptTokens)) {
      errors.push("context.lastPromptTokens 必须是正整数");
    } else {
      host.lastPromptTokens = raw.lastPromptTokens;
    }
  }
  if (raw.summary !== undefined && raw.summary !== null) {
    if (typeof raw.summary !== "string" || raw.summary.trim().length === 0) {
      errors.push("context.summary 必须是非空字符串");
    } else if (raw.summary.length > SESSION_CONTEXT_SUMMARY_MAX) {
      errors.push(
        `context.summary 超过 ${SESSION_CONTEXT_SUMMARY_MAX} 字符上限（64KB）`
      );
    } else {
      host.summary = raw.summary;
    }
  }
  if (
    raw.summaryUptoMessageId !== undefined &&
    raw.summaryUptoMessageId !== null
  ) {
    if (
      typeof raw.summaryUptoMessageId !== "string" ||
      raw.summaryUptoMessageId.length === 0 ||
      raw.summaryUptoMessageId.length > SESSION_MESSAGE_ID_MAX
    ) {
      errors.push(
        `context.summaryUptoMessageId 必须是 1~${SESSION_MESSAGE_ID_MAX} 字符的字符串`
      );
    } else {
      host.summaryUptoMessageId = raw.summaryUptoMessageId;
    }
  }
  if (raw.pendingHumanInput !== undefined) {
    if (raw.pendingHumanInput === null) {
      // 显式清除（用户回应后的下一 run 消费时写 null，turnAssembly）
      host.pendingHumanInput = null;
    } else if (!isRecord(raw.pendingHumanInput)) {
      errors.push("context.pendingHumanInput 必须是对象或 null");
    } else {
      const p = raw.pendingHumanInput;
      const shapeOk =
        isBoundedString(p.id, SESSION_MESSAGE_ID_MAX) &&
        isBoundedString(p.purpose, SESSION_CONTEXT_STATE_FIELD_MAX) &&
        isBoundedString(p.instruction, SESSION_CONTEXT_INSTRUCTION_MAX) &&
        isBoundedString(p.askedAt, SESSION_CONTEXT_STATE_FIELD_MAX);
      if (!shapeOk) {
        errors.push(
          "context.pendingHumanInput 必须含 id/purpose/instruction/askedAt 非空字符串字段"
        );
      } else {
        host.pendingHumanInput = {
          id: p.id as string,
          purpose: p.purpose as string,
          instruction: p.instruction as string,
          askedAt: p.askedAt as string,
        };
      }
    }
  }
  if (raw.pendingInteraction !== undefined) {
    if (raw.pendingInteraction === null) {
      // 显式清除（interactionReply 配对消费 / 自由文本兜底消费后写 null，turnAssembly）
      host.pendingInteraction = null;
    } else if (!isRecord(raw.pendingInteraction)) {
      errors.push("context.pendingInteraction 必须是对象或 null");
    } else {
      const p = raw.pendingInteraction;
      const shapeOk =
        isBoundedString(p.id, SESSION_MESSAGE_ID_MAX) &&
        isBoundedString(p.title, SESSION_CONTEXT_STATE_FIELD_MAX) &&
        (p.kind === "collect" || p.kind === "confirm") &&
        isBoundedString(p.askedAt, SESSION_CONTEXT_STATE_FIELD_MAX) &&
        Array.isArray(p.controls) &&
        p.controls.length >= 1 &&
        p.controls.length <= 6 &&
        p.controls.every((c) => {
          if (!isRecord(c)) return false;
          const type = (c as { type?: unknown }).type;
          if (typeof type !== "string") return false;
          // confirm 控件是纯动作（accept/reject），schema 上无 name/label——豁免；
          // 其余控件必须可回填（name 键 + label 展示文案）。
          if (type === "confirm") return true;
          return (
            isBoundedString((c as { name?: unknown }).name, 64) &&
            isBoundedString((c as { label?: unknown }).label, 200)
          );
        });
      if (!shapeOk) {
        errors.push(
          "context.pendingInteraction 必须含 id/title/kind(collect|confirm)/askedAt 字符串字段与 1~6 个含 type/name/label 的控件对象"
        );
      } else {
        host.pendingInteraction = {
          id: p.id as string,
          title: p.title as string,
          kind: p.kind as "collect" | "confirm",
          controls: p.controls as unknown[],
          askedAt: p.askedAt as string,
        };
      }
    }
  }
  if (raw.resumable !== undefined) {
    if (raw.resumable === null) {
      // 正常终态清除标记（resumable writer 写 null）
      host.resumable = null;
    } else if (!isRecord(raw.resumable)) {
      errors.push("context.resumable 必须是对象或 null");
    } else {
      const r = raw.resumable;
      const shapeOk =
        isBoundedString(r.runId, SESSION_CONTEXT_STATE_FIELD_MAX) &&
        isBoundedString(r.reason, SESSION_CONTEXT_STATE_FIELD_MAX) &&
        isBoundedString(r.at, SESSION_CONTEXT_STATE_FIELD_MAX);
      if (!shapeOk) {
        errors.push(
          "context.resumable 必须含 runId/reason/at 非空字符串字段"
        );
      } else {
        host.resumable = {
          runId: r.runId as string,
          reason: r.reason as string,
          at: r.at as string,
        };
      }
    }
  }
}

/**
 * pendingPlan 校验与装载（扁平白名单与应用域共用，TASK-123）：
 * DEC-1798185257155③ —— null = 显式清除（三状态键统一 null=清除语义），
 * 历史置空写法 {methodIds: []} 继续有效。
 */
function validatePendingPlanInto(
  raw: Record<string, unknown>,
  keyLabel: string,
  target: Record<string, unknown>,
  errors: string[]
): void {
  if (raw.pendingPlan === undefined) return;
  if (raw.pendingPlan === null) {
    // DEC③：null = 显式清除（清除写必须存活，同 pendingHumanInput/resumable）
    target.pendingPlan = null;
    return;
  }
  if (!isRecord(raw.pendingPlan)) {
    errors.push(`${keyLabel} 必须是对象或 null`);
    return;
  }
  const methodIds = raw.pendingPlan.methodIds;
  if (
    methodIds !== undefined &&
    (!Array.isArray(methodIds) || methodIds.some((m) => typeof m !== "string"))
  ) {
    errors.push(`${keyLabel}.methodIds 必须是字符串数组`);
    return;
  }
  // 浅透传（保留契约索引签名扩展字段；嵌套不深合并，整键替换）
  target.pendingPlan = raw.pendingPlan as SessionContextMeta["pendingPlan"];
}

/**
 * 键域划分（TASK-123；宿主组合根应用通道执法与迁移管线共用）：
 * 宿主治理键 → host 域，其余（pendingPlan + 应用自有键）→ apps 域。
 */
export function partitionContextKeys(keys: readonly string[]): {
  hostKeys: string[];
  appKeys: string[];
} {
  const hostKeys: string[] = [];
  const appKeys: string[] = [];
  for (const key of keys) {
    if ((SESSION_HOST_CONTEXT_KEYS as readonly string[]).includes(key)) {
      hostKeys.push(key);
    } else {
      appKeys.push(key);
    }
  }
  return { hostKeys, appKeys };
}

/**
 * v2 命名空间形态判别（双读窗口）：context 顶层出现 host/apps 键且值形态
 * 为对象（或缺席/null）即视为命名空间。旧扁平文件中恰好叫 host/apps 的应用
 * 扩展键（值为标量）不误判——按旧扁平处理（迁移时归入 apps 域保留）。
 */
export function isNamespacedContext(
  raw: unknown
): raw is NamespacedSessionContext {
  if (!isRecord(raw)) return false;
  if (!("host" in raw || "apps" in raw)) return false;
  const hostOk =
    raw.host === undefined || raw.host === null || isRecord(raw.host);
  const appsOk =
    raw.apps === undefined || raw.apps === null || isRecord(raw.apps);
  return hostOk && appsOk;
}

/** context.host 子树校验（命名空间增量写）：只接受 5 个宿主治理键 */
function validateHostContextPatch(
  raw: unknown
): SessionVerdict<SessionHostContext> {
  if (!isRecord(raw)) {
    return { ok: false, status: 400, errors: ["context.host 必须是对象"] };
  }
  const errors: string[] = [];
  const host: SessionHostContext = {};
  validateHostKeysInto(raw, host, errors);
  for (const key of Object.keys(raw)) {
    if (!(SESSION_HOST_CONTEXT_KEYS as readonly string[]).includes(key)) {
      errors.push(
        `context.host.${key} 不属于宿主治理域（应用域键请写 context.apps[appId]）`
      );
    }
  }
  if (errors.length > 0) return { ok: false, status: 400, errors };
  return { ok: true, value: host };
}

/**
 * 应用域子树校验（命名空间增量写，TASK-123 键域执法）：
 * - 宿主治理键混入 → 结构化拒绝（DEC-1798185079292：应用不得覆写宿主治理态）；
 * - pendingPlan 形态校验（域内已知契约键）；其余应用自有键透传（应用域键集
 *   归应用自治，大小由 context 64KB 总量预算统一约束）。
 */
function validateAppContextPatch(
  raw: unknown
): SessionVerdict<Record<string, unknown>> {
  if (!isRecord(raw)) {
    return {
      ok: false,
      status: 400,
      errors: ["context.apps[appId] 必须是对象"],
    };
  }
  const errors: string[] = [];
  const { hostKeys } = partitionContextKeys(Object.keys(raw));
  if (hostKeys.length > 0) {
    errors.push(
      `context.apps[appId] 不得写宿主治理键（context.host 域为平台独占）: ${hostKeys.join(", ")}`
    );
  }
  const app: Record<string, unknown> = {};
  validatePendingPlanInto(
    raw,
    "context.apps[appId].pendingPlan",
    app,
    errors
  );
  if (errors.length > 0) return { ok: false, status: 400, errors };
  // 应用自有键透传（pendingPlan 已装载，其余原样保留）
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "pendingPlan") app[key] = value;
  }
  return { ok: true, value: app };
}

/** 命名空间增量 patch 校验（host / apps 两域分别校验，顶层保留键外混入拒绝） */
function validateNamespacedContextPatch(
  raw: unknown
): SessionVerdict<NamespacedSessionContext> {
  if (!isRecord(raw)) {
    return { ok: false, status: 400, errors: ["context 必须是对象"] };
  }
  const errors: string[] = [];
  const ns: NamespacedSessionContext = {};
  if (raw.host !== undefined) {
    if (raw.host === null) {
      errors.push("context.host 必须是对象（整体清除请置 context: null）");
    } else {
      const verdict = validateHostContextPatch(raw.host);
      if (verdict.ok) ns.host = verdict.value;
      else errors.push(...verdict.errors);
    }
  }
  if (raw.apps !== undefined) {
    if (raw.apps === null || !isRecord(raw.apps)) {
      errors.push("context.apps 必须是对象");
    } else {
      ns.apps = {};
      for (const [appId, subtree] of Object.entries(raw.apps)) {
        if (!APP_ID_RE.test(appId)) {
          errors.push(`context.apps["${appId}"] 不是合法应用 ID`);
          continue;
        }
        const verdict = validateAppContextPatch(subtree);
        if (verdict.ok) {
          ns.apps[appId] = verdict.value;
        } else {
          for (const message of verdict.errors) {
            errors.push(
              message.replaceAll("context.apps[appId]", `context.apps["${appId}"]`)
            );
          }
        }
      }
    }
  }
  for (const key of Object.keys(raw)) {
    if (key !== "host" && key !== "apps") {
      errors.push(
        `context.${key} 位于 v2 保留命名空间之外（扁平增量请走既有扁平形态）`
      );
    }
  }
  if (errors.length > 0) return { ok: false, status: 400, errors };
  return { ok: true, value: ns };
}

/**
 * 字段级校验（全部字段可选，必填语义由调用方叠加）：
 * 返回 400（形态非法）/ 413（超限）/ ok（规范化后的字段，字符串已 trim）。
 */
export function validateSessionFields(
  body: unknown
): SessionVerdict<ValidFields> {
  const errors: string[] = [];
  if (!isRecord(body)) {
    return { ok: false, status: 400, errors: ["请求体必须是 JSON 对象"] };
  }

  let appId: string | undefined;
  if (body.appId !== undefined && body.appId !== null && body.appId !== "") {
    if (typeof body.appId !== "string") {
      errors.push("appId 必须是字符串");
    } else {
      const trimmed = body.appId.trim();
      if (!APP_ID_RE.test(trimmed)) {
        errors.push("appId 格式不合法（只允许 1~64 位字母、数字、下划线与中划线）");
      } else {
        appId = trimmed;
      }
    }
  }

  let workspaceId: string | null | undefined;
  if (body.workspaceId === null) {
    workspaceId = null;
  } else if (body.workspaceId !== undefined && body.workspaceId !== "") {
    if (typeof body.workspaceId !== "string") {
      errors.push("workspaceId 必须是字符串或 null");
    } else {
      workspaceId = body.workspaceId.trim();
    }
  }

  let title: string | undefined;
  if (body.title !== undefined && body.title !== null && body.title !== "") {
    if (typeof body.title !== "string") {
      errors.push("title 必须是字符串");
    } else {
      const trimmed = body.title.trim();
      if (trimmed.length === 0) {
        errors.push("title 不能为空白");
      } else if (trimmed.length > SESSION_TITLE_MAX) {
        errors.push(`title 超过 ${SESSION_TITLE_MAX} 字符上限`);
      } else {
        title = trimmed;
      }
    }
  }

  let messages: SessionMessage[] | undefined;
  if (body.messages !== undefined && body.messages !== null) {
    const verdict = validateMessages(body.messages);
    if (!verdict.ok) return verdict;
    messages = verdict.value;
  }

  let enabledSources: string[] | null | undefined;
  if (body.enabledSources === null) {
    enabledSources = null; // 显式清除 = 恢复全选语义
  } else if (body.enabledSources !== undefined) {
    const raw = body.enabledSources;
    if (!Array.isArray(raw)) {
      errors.push("enabledSources 必须是字符串数组或 null");
    } else if (raw.length === 0) {
      enabledSources = null; // 空数组归一为清除（与 undefined 全选语义对齐）
    } else if (raw.length > 50) {
      errors.push("enabledSources 最多 50 项");
    } else if (!raw.every((id) => typeof id === "string" && SOURCE_ID_RE.test(id))) {
      errors.push("enabledSources 每项必须是合法的源 id");
    } else {
      enabledSources = raw as string[];
    }
  }

  let context: SessionContextMeta | NamespacedSessionContext | null | undefined;
  if (body.context === null) {
    context = null; // 显式清除（如 rewind 后重置计量锚点；两域一并清除）
  } else if (body.context !== undefined) {
    if (isNamespacedContext(body.context)) {
      // 命名空间增量（内部写路径：应用通道收窄包装 / 迁移管线）
      const verdict = validateNamespacedContextPatch(body.context);
      if (!verdict.ok) return verdict;
      context = verdict.value;
    } else {
      // 扁平增量（既有 API 形态；存储层按键域路由）
      const verdict = validateContextMeta(body.context);
      if (!verdict.ok) return verdict;
      context = verdict.value;
    }
  }

  let planMode: boolean | null | undefined;
  if (body.planMode === null) {
    planMode = null; // 显式清除 = 恢复默认（开）
  } else if (body.planMode !== undefined) {
    if (typeof body.planMode !== "boolean") {
      errors.push("planMode 必须是布尔值或 null");
    } else {
      planMode = body.planMode;
    }
  }

  let pinnedAt: number | null | undefined;
  if (body.pinnedAt === null) {
    pinnedAt = null;
  } else if (body.pinnedAt !== undefined) {
    if (!isPositiveInt(body.pinnedAt)) {
      errors.push("pinnedAt 必须是正整数时间戳或 null");
    } else {
      pinnedAt = body.pinnedAt;
    }
  }

  let createdAt: number | undefined;
  if (body.createdAt !== undefined && body.createdAt !== null) {
    if (!isPositiveInt(body.createdAt)) {
      errors.push("createdAt 必须是正整数时间戳");
    } else {
      createdAt = body.createdAt;
    }
  }
  let updatedAt: number | undefined;
  if (body.updatedAt !== undefined && body.updatedAt !== null) {
    if (!isPositiveInt(body.updatedAt)) {
      errors.push("updatedAt 必须是正整数时间戳");
    } else {
      updatedAt = body.updatedAt;
    }
  }

  if (errors.length > 0) return { ok: false, status: 400, errors };
  return {
    ok: true,
    value: {
      ...(appId !== undefined ? { appId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(messages !== undefined ? { messages } : {}),
      ...(enabledSources !== undefined ? { enabledSources } : {}),
      ...(context !== undefined ? { context } : {}),
      ...(planMode !== undefined ? { planMode } : {}),
      ...(pinnedAt !== undefined ? { pinnedAt } : {}),
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    },
  };
}

/**
 * 磁盘记录内部形态：context 恒为命名空间形态（读路径双读归一——旧扁平文件
 * 在内存中按 key-ownership 拆分；文件本身在下次写入前保持原样，双读窗口）。
 */
type DiskSessionRecord = Omit<SessionRecord, "context"> & {
  schemaVersion: number;
  context?: NamespacedSessionContext;
};

/**
 * 磁盘形态解析（双读窗口，TASK-123）：
 * - v2 文件（schemaVersion=2 或 context 呈命名空间形态）→ 原样装载；
 * - 旧扁平文件（schemaVersion 缺省/1）→ context 按键域拆分进内存命名空间
 *   形态（host 键 → host；其余 → apps[record.appId]），**文件不落任何写**；
 *   下次经本存储层写入时整体落 v2（访问期迁移，「写一律新形态」）。
 * 形态不符（锚点缺失/context 非对象）→ null（坏文件容错，调用方跳过）。
 */
function parseDiskRecord(raw: unknown): DiskSessionRecord | null {
  if (!isRecord(raw)) return null;
  // 形态校验：缺关键字段或类型不对按坏文件跳过
  if (
    typeof raw.id !== "string" ||
    !ID_RE.test(raw.id) ||
    typeof raw.title !== "string" ||
    !Array.isArray(raw.messages) ||
    !isPositiveInt(raw.createdAt) ||
    !isPositiveInt(raw.updatedAt)
  ) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const appId = typeof rec.appId === "string" ? rec.appId : DEFAULT_APP_ID;
  const schemaVersion =
    typeof rec.schemaVersion === "number" && Number.isInteger(rec.schemaVersion)
      ? rec.schemaVersion
      : SESSION_STATE_SCHEMA_VERSION_LEGACY;
  let context: NamespacedSessionContext | undefined;
  if (rec.context !== undefined) {
    if (isNamespacedContext(rec.context)) {
      context = normalizeNamespacedForRead(rec.context);
    } else if (isRecord(rec.context)) {
      // 旧扁平 context → 内存归一（双读）；磁盘内容保持原样直到下一次写入
      context = splitFlatContext(rec.context, appId);
    } else {
      return null;
    }
  }
  const disk: DiskSessionRecord = {
    ...(rec as unknown as Omit<SessionRecord, "context">),
    appId,
    schemaVersion: Math.max(schemaVersion, SESSION_STATE_SCHEMA_VERSION_LEGACY),
  };
  if (context !== undefined) disk.context = context;
  return disk;
}

/** 读路径宽容归一：host/apps 子树非对象时丢弃该域（坏段不拖垮整文件可读性） */
function normalizeNamespacedForRead(
  raw: NamespacedSessionContext
): NamespacedSessionContext {
  const ns: NamespacedSessionContext = {};
  if (raw.host !== undefined && raw.host !== null) ns.host = raw.host;
  if (raw.apps !== undefined && raw.apps !== null) {
    ns.apps = {};
    for (const [appId, subtree] of Object.entries(raw.apps)) {
      if (isRecord(subtree)) ns.apps[appId] = subtree;
    }
  }
  return ns;
}

/**
 * 扁平 context → 命名空间形态（按键域拆分）：宿主治理键 → host；其余
 * （pendingPlan + 应用自有键，含恰好叫 host/apps 的标量扩展键）→ apps[appId]。
 */
function splitFlatContext(
  flat: Record<string, unknown>,
  appId: string
): NamespacedSessionContext {
  const ns: NamespacedSessionContext = {};
  const host: Record<string, unknown> = {};
  let app: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(flat)) {
    if ((SESSION_HOST_CONTEXT_KEYS as readonly string[]).includes(key)) {
      host[key] = value;
    } else {
      (app ??= {})[key] = value;
    }
  }
  if (Object.keys(host).length > 0) ns.host = host as SessionHostContext;
  if (app !== undefined) ns.apps = { [appId]: app };
  return ns;
}

/**
 * 消费者投影：命名空间 → 扁平合并视图（host 键 + apps[record.appId] 键）。
 * llm 编排 / 客户端 API / app-sdk 通道的消费面形状与迁移前逐字段一致；
 * 其他应用域的键不进入本会话投影（跨 appId 隔离的投影面）。
 */
function projectFlatContext(
  ns: NamespacedSessionContext | undefined,
  appId: string
): SessionContextMeta | undefined {
  if (!ns) return undefined;
  const own = ns.apps?.[appId];
  return { ...(ns.host ?? {}), ...(own ?? {}) };
}

/** 磁盘记录 → 公开记录（扁平投影 + schemaVersion 透传） */
function toPublicRecord(disk: DiskSessionRecord): SessionRecord {
  const { context, ...rest } = disk;
  const record = rest as SessionRecord;
  const flat = projectFlatContext(context, record.appId ?? DEFAULT_APP_ID);
  if (flat !== undefined) record.context = flat;
  return record;
}

/**
 * context 总量预算（TASK-123）：host + apps 两域合并后整体序列化字节上限
 * （复用 64KB 既有约束值）。超限 413 —— verdict 经 funnel 遥测可见。
 */
function checkContextByteCap(
  ns: NamespacedSessionContext | undefined
): { ok: true } | { ok: false; errors: string[] } {
  if (!ns) return { ok: true };
  const bytes = Buffer.byteLength(JSON.stringify(ns), "utf-8");
  if (bytes > SESSION_CONTEXT_TOTAL_MAX) {
    return {
      ok: false,
      errors: [
        `context 合并后序列化大小 ${bytes} 字节，超过 ${SESSION_CONTEXT_TOTAL_MAX} 字节上限（64KB）`,
      ],
    };
  }
  return { ok: true };
}

export interface SessionStore {
  /** 摘要列表（updatedAt 降序；坏文件静默跳过；支持按 appId 过滤） */
  list(options?: { appId?: string }): Promise<SessionSummary[]>;
  /** 详情（含 messages）；未知/坏文件返回 null */
  get(id: string): Promise<SessionRecord | null>;
  /** 新建会话：生成 id；createdAt/updatedAt 可选（迁移场景保留原时间戳） */
  create(
    body: SessionWriteInput
  ): Promise<
    | { ok: true; record: SessionRecord }
    | { ok: false; status: 400 | 413; errors: string[] }
  >;
  /** 局部更新：title / messages / enabledSources / context 至少一项 */
  update(
    id: string,
    body: SessionWriteInput
  ): Promise<
    | { ok: true; record: SessionRecord }
    | { ok: false; status: 400 | 404 | 413; errors: string[] }
  >;
  /** 删除；不存在返回 false。删除的是活跃会话时指针一并清除 */
  remove(id: string): Promise<boolean>;
  /** 活跃会话指针（指向不存在的会话时原样返回，由调用方回落） */
  getActiveId(): Promise<string | null>;
  /** 设置活跃会话指针；null 清除。指向不存在会话返回 false */
  setActiveId(id: string | null): Promise<boolean>;
}

export function createSessionStore(opts: { dir: string }): SessionStore {
  const dir = opts.dir;
  const fileFor = (id: string) => path.join(dir, `${id}.json`);
  const metaFile = () => path.join(dir, META_FILE);

  /** 严格 id 白名单（防路径穿越；id 一律由本存储层生成） */
  const isValidId = (id: string) => ID_RE.test(id);

  async function readRecord(fileName: string): Promise<DiskSessionRecord | null> {
    try {
      const raw = await fs.readFile(path.join(dir, fileName), "utf-8");
      return parseDiskRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async function readAll(): Promise<DiskSessionRecord[]> {
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const records = await Promise.all(
      names
        .filter((n) => ID_RE.test(n.replace(/\.json$/, "")) && n.endsWith(".json"))
        .map((n) => readRecord(n))
    );
    return records.filter((r): r is DiskSessionRecord => r !== null);
  }

  /**
   * 原子写（TASK-123 升级为 writeJsonAtomic：临时文件 + fsync + rename，
   * 沿 replaceAppState 模式）；崩溃不留半截 JSON。**写一律落 v2 命名空间形态**
   * （schemaVersion = 2）——旧扁平文件经任何一次写路径即完成访问期迁移。
   */
  async function writeRecord(record: DiskSessionRecord): Promise<void> {
    await writeJsonAtomic(fileFor(record.id), {
      ...record,
      schemaVersion: SESSION_STATE_SCHEMA_VERSION,
    });
  }

  async function readMeta(): Promise<{ activeId?: string | null }> {
    try {
      const raw = await fs.readFile(metaFile(), "utf-8");
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return {};
      return { activeId: typeof parsed.activeId === "string" ? parsed.activeId : null };
    } catch {
      return {};
    }
  }

  async function writeMeta(activeId: string | null): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${metaFile()}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, JSON.stringify({ activeId }), "utf-8");
    await fs.rename(tmp, metaFile());
  }

  /**
   * 合并可选字段（create/update 共用）：null 语义 = 删除字段。
   * context 三形态（TASK-123）：
   * - null → 整体删除（两域一并清除，rewind 语义）；
   * - 命名空间增量 → host 子树浅合并 + apps 逐 appId 子树浅合并（两级浅合并，
   *   杜绝「patch 带 apps 整容器整树替换、A 应用抹掉 B 应用」——T0.4 §5.2-2）；
   * - 扁平增量（既有 API 形态）→ 按键域路由进 host / apps[record.appId]。
   */
  function applyOptionalFields(
    base: DiskSessionRecord,
    fields: ValidFields
  ): DiskSessionRecord {
    const record: DiskSessionRecord = {
      ...base,
      ...(fields.appId !== undefined ? { appId: fields.appId } : {}),
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      ...(fields.messages !== undefined ? { messages: fields.messages } : {}),
    };
    if (fields.enabledSources !== undefined) {
      if (fields.enabledSources === null) delete record.enabledSources;
      else record.enabledSources = fields.enabledSources;
    }
    if (fields.workspaceId !== undefined) {
      if (fields.workspaceId === null) delete record.workspaceId;
      else record.workspaceId = fields.workspaceId;
    }
    if (fields.context !== undefined) {
      if (fields.context === null) {
        delete record.context;
      } else if (isNamespacedContext(fields.context)) {
        const ns = record.context ?? {};
        const next: NamespacedSessionContext = { ...ns };
        if (fields.context.host !== undefined) {
          next.host = { ...(ns.host ?? {}), ...fields.context.host };
        }
        if (fields.context.apps !== undefined) {
          const apps: Record<string, Record<string, unknown>> = { ...(ns.apps ?? {}) };
          for (const [appId, subtree] of Object.entries(fields.context.apps)) {
            apps[appId] = { ...(apps[appId] ?? {}), ...subtree };
          }
          next.apps = apps;
        }
        if (next.host !== undefined || next.apps !== undefined) {
          record.context = next;
        } else {
          delete record.context;
        }
      } else {
        const appId = record.appId ?? DEFAULT_APP_ID;
        const routed = splitFlatContext(fields.context, appId);
        const ns = record.context ?? {};
        const next: NamespacedSessionContext = { ...ns };
        if (routed.host !== undefined) {
          next.host = { ...(ns.host ?? {}), ...routed.host };
        }
        if (routed.apps !== undefined) {
          const apps: Record<string, Record<string, unknown>> = { ...(ns.apps ?? {}) };
          for (const [routedAppId, subtree] of Object.entries(routed.apps)) {
            apps[routedAppId] = { ...(apps[routedAppId] ?? {}), ...subtree };
          }
          next.apps = apps;
        }
        if (next.host !== undefined || next.apps !== undefined) {
          record.context = next;
        } else {
          delete record.context;
        }
      }
    }
    if (fields.planMode !== undefined) {
      if (fields.planMode === null) delete record.planMode;
      else record.planMode = fields.planMode;
    }
    if (fields.pinnedAt !== undefined) {
      if (fields.pinnedAt === null) delete record.pinnedAt;
      else record.pinnedAt = fields.pinnedAt;
    }
    return record;
  }

  // 并发写互斥锁（按会话 id 串行化写操作，彻底杜绝 updateContext 与 messages 保存并发无锁竞争导致 context 被冲刷覆盖）
  const sessionWriteLocks = new Map<string, Promise<unknown>>();

  async function runWithSessionLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = sessionWriteLocks.get(id) ?? Promise.resolve();
    let resolveNext!: () => void;
    const next = new Promise<void>((r) => {
      resolveNext = r;
    });
    sessionWriteLocks.set(id, next);
    try {
      await prev;
      return await fn();
    } finally {
      resolveNext();
      if (sessionWriteLocks.get(id) === next) {
        sessionWriteLocks.delete(id);
      }
    }
  }

  return {
    async list(options?: { appId?: string }) {
      const records = await readAll();
      let filtered = records;
      if (options?.appId) {
        filtered = filtered.filter(
          (r) => (r.appId ?? DEFAULT_APP_ID) === options.appId
        );
      }
      filtered.sort(comparePinnedRecords);
      return filtered.map((disk) => toSummary(toPublicRecord(disk)));
    },

    async get(id) {
      if (!isValidId(id)) return null;
      const disk = await readRecord(`${id}.json`);
      return disk ? toPublicRecord(disk) : null;
    },

    async create(body) {
      const verdict = validateSessionFields(body);
      if (!verdict.ok) return verdict;
      const fields = verdict.value;

      const now = Date.now();
      const record = applyOptionalFields(
        {
          id: `sess_${crypto.randomBytes(4).toString("hex")}`,
          appId: fields.appId ?? DEFAULT_APP_ID,
          title: fields.title ?? "新建分析会话",
          createdAt: fields.createdAt ?? now,
          updatedAt: fields.updatedAt ?? now,
          messages: fields.messages ?? [],
          schemaVersion: SESSION_STATE_SCHEMA_VERSION,
        },
        fields
      );
      const cap = checkContextByteCap(record.context);
      if (!cap.ok) return { ok: false, status: 413, errors: cap.errors };
      await writeRecord(record);
      return { ok: true, record: toPublicRecord(record) };
    },

    async update(id, body) {
      if (!isValidId(id)) {
        return { ok: false, status: 404, errors: [`会话不存在: ${id}`] };
      }
      return runWithSessionLock(id, async () => {
        const existing = await readRecord(`${id}.json`);
        if (!existing) {
          return { ok: false, status: 404, errors: [`会话不存在: ${id}`] };
        }
        const verdict = validateSessionFields(body);
        if (!verdict.ok) return verdict;
        const fields = verdict.value;
        if (
          fields.appId === undefined &&
          fields.workspaceId === undefined &&
          fields.title === undefined &&
          fields.messages === undefined &&
          fields.enabledSources === undefined &&
          fields.context === undefined &&
          fields.planMode === undefined &&
          fields.pinnedAt === undefined
        ) {
          return { ok: false, status: 400, errors: ["无可更新字段"] };
        }

        // 仅切换置顶状态时不改写 updatedAt，避免取消置顶后旧会话伪造"刚刚"更新
        const onlyPinChange =
          fields.pinnedAt !== undefined &&
          fields.appId === undefined &&
          fields.workspaceId === undefined &&
          fields.title === undefined &&
          fields.messages === undefined &&
          fields.enabledSources === undefined &&
          fields.context === undefined &&
          fields.planMode === undefined;

        const record = applyOptionalFields(
          { ...existing, updatedAt: onlyPinChange ? existing.updatedAt : Date.now() },
          fields
        );
        // 增量合并字节上限（TASK-123）：合并后 context 总量预算，超限 413
        //（verdict 经组合根 funnel 遥测可见；落盘不被触碰）
        const cap = checkContextByteCap(record.context);
        if (!cap.ok) return { ok: false, status: 413, errors: cap.errors };
        await writeRecord(record);
        return { ok: true, record: toPublicRecord(record) };
      });
    },

    async remove(id) {
      if (!isValidId(id)) return false;
      return runWithSessionLock(id, async () => {
        const record = await readRecord(`${id}.json`);
        if (!record) return false;
        try {
          await fs.unlink(fileFor(id));
          // 活跃指针指向被删会话时一并清除（调用方回落到列表首条）
          const meta = await readMeta();
          if (meta.activeId === id) await writeMeta(null);
          return true;
        } catch {
          return false;
        }
      });
    },

    async getActiveId() {
      const meta = await readMeta();
      return typeof meta.activeId === "string" ? meta.activeId : null;
    },

    async setActiveId(id) {
      if (id !== null) {
        if (!isValidId(id)) return false;
        const existing = await readRecord(`${id}.json`);
        if (!existing) return false;
      }
      await writeMeta(id);
      return true;
    },
  };
}

/** 应用级单例：落盘位置支持 GINKGO_HOME / 环境变量 / 用户主目录自适应 */
export const sessionStore = createSessionStore({
  dir: getSessionStorageDir(),
});

// ============================================================================
// 命名空间迁移管线（TASK-123 · O5：旧扁平 context → host/apps 命名空间）
// ============================================================================

/** 单键迁移归属判定（dry-run 报告与迁移账目共用） */
export interface SessionContextMigrationKeyEntry {
  key: string;
  /** 归属域："host"（宿主治理键）或 "apps.<appId>"（应用域） */
  domain: "host" | `apps.${string}`;
}

export interface SessionContextMigrationItem {
  id: string;
  /** 键归属判定清单（宿主键 → host；其余 → apps[record.appId]） */
  keys: SessionContextMigrationKeyEntry[];
  /**
   * 应用迁移 hook 消费结果：none = 应用未声明（旧键原样保留，缺省语义）/
   * transform = hook 返回对象（以其为迁移后应用域内容）/ discard = hook 返回
   * null（应用显式丢弃旧键集，自担后果）。
   */
  hookApplied: "none" | "transform" | "discard";
}

export interface SessionContextMigrationReport {
  dryRun: boolean;
  targetSchemaVersion: number;
  /** 扫描的会话文件总数（不含 _meta.json / .bak） */
  scanned: number;
  /** dryRun=true 时为迁移计划，false 时为已迁移账目 */
  migrations: SessionContextMigrationItem[];
  /** 已是 v2 命名空间形态（幂等跳过，零写入） */
  alreadyNamespaced: string[];
  /** 无 context 或空 context（无物可迁，零写入） */
  skippedNoContext: string[];
  /** 失败清单：对应文件**停在旧版可读形态**（原文件未动），重跑可续 */
  failures: Array<{ id: string; error: string }>;
  /** 旧键下线计划（双读窗口何时可移除） */
  legacyKeyRetirement: string;
}

/**
 * 旧键下线计划（双读窗口退役条件，TASK-123）：
 * 1. 存量全量迁移完成：所有会话文件 schemaVersion=2（本管线 dryRun=false 跑平）；
 * 2. 外仓应用（npm 安装形态 app-sdk 消费方，如 analytics 的 pendingPlan 读写）
 *    升级到命名空间感知版本，且旧扁平键读兼容观察满一个发布周期；
 * 3. 备份窗口关闭（.bak 与上一版本回滚路径不再需要）。
 * 三条件齐备后：移除 parseDiskRecord 的旧扁平识别分支（splitFlatContext）与
 * SESSION_STATE_SCHEMA_VERSION_LEGACY 词汇，双读窗口退役。
 */
const LEGACY_KEY_RETIREMENT_PLAN =
  "双读窗口（旧扁平 context 读兼容）按三条件退役：①存量全量迁移完成（全部会话文件 schemaVersion=2）；" +
  "②外仓应用升级到命名空间感知 app-sdk 并观察一个发布周期（旧扁平键读兼容期）；" +
  "③.bak 备份与上一版本回滚窗口关闭。届时移除 parseDiskRecord 的扁平识别分支（splitFlatContext）。";

export interface MigrateSessionContextNamespacesOptions {
  /** 会话存储目录（与 createSessionStore 的 dir 同源） */
  dir: string;
  /** true = 只出归属判定报告，不落任何写入（含 .bak） */
  dryRun?: boolean;
  /**
   * 应用迁移 hook 解析器（按 appId 取 AppSessionContextChannel.migrate 声明）：
   * 未提供 / 返回 undefined = 无 hook，应用旧键原样保留进 apps[appId] 域。
   * 应用侧声明位归 app-sdk AppSessionContextChannel.migrate（宿主组合根装配时
   * 从应用声明解析——应用声明接缝的落地随 server 契约解冻另行收口）。
   */
  resolveAppMigrateHook?: (
    appId: string
  ) => ((legacy: Record<string, unknown>) => Record<string, unknown> | null) | undefined;
}

/**
 * 命名空间迁移（TASK-123）：逐文件把旧扁平 context 拆进 host/apps 命名空间。
 *
 * 保证：
 * - dry-run：列出将迁移的文件、每个键的归属判定与应用 hook 消费结果，零写入；
 * - 原子性：每文件独立「.bak 备份（原文）→ tmp + fsync + rename」（沿
 *   writeJsonAtomic / replaceAppState 模式），崩溃最坏留下未迁移旧文件或
 *   完整新文件，绝无半截 JSON；
 * - 失败停旧态：单文件失败（读/解析/hook 抛错/写入）只记入 failures，
 *   该文件保持旧版可读形态（双读窗口保证迁移期间存储层始终可读）；
 * - 幂等：已是 v2 的文件直接跳过（alreadyNamespaced），重复执行零副作用、
 *   .bak 不被重写；
 * - 时间戳保留：迁移不改写 createdAt/updatedAt。
 */
export async function migrateSessionContextNamespaces(
  opts: MigrateSessionContextNamespacesOptions
): Promise<SessionContextMigrationReport> {
  const { dir } = opts;
  const report: SessionContextMigrationReport = {
    dryRun: opts.dryRun === true,
    targetSchemaVersion: SESSION_STATE_SCHEMA_VERSION,
    scanned: 0,
    migrations: [],
    alreadyNamespaced: [],
    skippedNoContext: [],
    failures: [],
    legacyKeyRetirement: LEGACY_KEY_RETIREMENT_PLAN,
  };

  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    // 目录不存在 = 无存量可迁，零迁移零失败
    return report;
  }

  for (const name of names.filter(
    (n) => n.endsWith(".json") && ID_RE.test(n.replace(/\.json$/, ""))
  )) {
    const id = name.replace(/\.json$/, "");
    report.scanned += 1;

    let rawText: string;
    let parsed: unknown;
    try {
      rawText = await fs.readFile(path.join(dir, name), "utf-8");
      parsed = JSON.parse(rawText);
    } catch (err) {
      report.failures.push({
        id,
        error: `读取/解析失败（文件保持原样）：${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }
    if (!isRecord(parsed)) {
      report.failures.push({ id, error: "形态不符（非 JSON 对象），保持原样" });
      continue;
    }
    // 幂等判别：schemaVersion=2 或 context 已呈命名空间形态 → 跳过零写入
    const diskVersion =
      typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 0;
    const ctxOnDisk = parsed.context;
    if (
      diskVersion >= SESSION_STATE_SCHEMA_VERSION ||
      (ctxOnDisk !== undefined && isNamespacedContext(ctxOnDisk))
    ) {
      report.alreadyNamespaced.push(id);
      continue;
    }
    if (
      ctxOnDisk === undefined ||
      ctxOnDisk === null ||
      !isRecord(ctxOnDisk) ||
      Object.keys(ctxOnDisk).length === 0
    ) {
      // 无物可迁：不为打 schemaVersion 标记而落写（保持迁移零副作用边界）
      report.skippedNoContext.push(id);
      continue;
    }

    const disk = parseDiskRecord(parsed);
    if (!disk) {
      report.failures.push({
        id,
        error: "形态不符（存储层锚点校验不过），保持原样",
      });
      continue;
    }
    const appId = disk.appId ?? DEFAULT_APP_ID;

    // 归属判定：宿主治理键 → host；其余 → apps[appId]（保留原值）
    const keys: SessionContextMigrationKeyEntry[] = [];
    const hostPart: Record<string, unknown> = {};
    const appPart: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(ctxOnDisk)) {
      if ((SESSION_HOST_CONTEXT_KEYS as readonly string[]).includes(key)) {
        hostPart[key] = value;
        keys.push({ key, domain: "host" });
      } else {
        appPart[key] = value;
        keys.push({ key, domain: `apps.${appId}` });
      }
    }

    // 应用迁移 hook（最小契约，三支：未声明保留 / 对象替换 / null 丢弃）
    let hookApplied: SessionContextMigrationItem["hookApplied"] = "none";
    let migratedApp: Record<string, unknown> | undefined = appPart;
    const hook = opts.resolveAppMigrateHook?.(appId);
    if (hook) {
      try {
        const result = hook({ ...appPart });
        if (result === null) {
          hookApplied = "discard";
          migratedApp = undefined;
        } else if (isRecord(result)) {
          hookApplied = "transform";
          migratedApp = result;
        } else {
          report.failures.push({
            id,
            error: "migrate hook 返回非法（既非对象也非 null），文件保持原样",
          });
          continue;
        }
      } catch (err) {
        report.failures.push({
          id,
          error: `migrate hook 抛错（文件保持原样）：${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }
    }

    const ns: NamespacedSessionContext = {};
    if (Object.keys(hostPart).length > 0) {
      ns.host = hostPart as SessionHostContext;
    }
    if (migratedApp !== undefined && Object.keys(migratedApp).length > 0) {
      ns.apps = { [appId]: migratedApp };
    }

    if (opts.dryRun === true) {
      report.migrations.push({ id, keys, hookApplied });
      continue;
    }

    // 落盘：.bak 备份原文 → 原子写迁移结果（rename 是最后一步，失败即停在旧态）
    try {
      await writeJsonAtomic(path.join(dir, `${name}.bak`), rawText);
      // 剥离 parseDiskRecord 的内存归一 context（双读中间态），只落迁移判定 ns
      const diskRest: Record<string, unknown> = { ...disk };
      delete diskRest.context;
      const migrated: Record<string, unknown> = {
        ...diskRest,
        schemaVersion: SESSION_STATE_SCHEMA_VERSION,
      };
      if (Object.keys(ns).length > 0) migrated.context = ns;
      await writeJsonAtomic(path.join(dir, name), migrated);
      report.migrations.push({ id, keys, hookApplied });
    } catch (err) {
      report.failures.push({
        id,
        error: `写入失败（原文件未动，停在旧版可读形态）：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return report;
}

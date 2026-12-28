/**
 * @ginkgolab/app-sdk · 应用运行时上下文 V2（typed sub-context 拆分）
 *
 * 事实来源：tasks/architecture-optimization-plan.md §5 O4——
 * 「拆 typed sub-context（request/conversation/workspace/capabilities/observability）
 * 而非继续平铺；请求字段与平台权威状态区分（selection=偏好，active=服务端验证后）；
 * 每契约字段加机器可读 metadata」。
 *
 * 冻结约束（117/118 先例）：本文件**只新增**类型与纯映射函数，`AppServerContext`
 * 平铺契约一个字段不动——应用迁移自愿，宿主装配暂仍产旧形态（`AppServerContext`
 * 消费方零切换）。`toV2`/`fromV2` 双向映射保证旧字段读取路径零破坏。
 *
 * 归组依据（TASK-122 盘点）：`server.ts` AppServerContext 全部 17 个平铺字段 +
 * 全仓消费点 grep（producer=宿主装配/解析点，consumer=应用 prompt/tools 读取点）。
 * 归属有争议的字段收进 `legacy` 组并在字段注释标注待裁决。
 *
 * 注意：`ctx.datasources`（DatasourceCapability，F1.5）与 `ctx.execution`（AppActionContext）
 * **尚不在** AppServerContext 平铺字段集内——前者由并行线 datasources 包接线后自然
 * 落入 capabilities 组，后者属 action 通道契约（contracts/execution.ts）。
 */

import type { AppWorkspaceContext, AppSessionContextChannel } from "./workspace";
import type { AppStorageChannel } from "./storage";
import type { AppMcpChannel } from "./mcp";
import type { TurnMode } from "./turn";
import type { AppPermission } from "./manifest";
import type { AppServerContext } from "./server";

/* ------------------------------------------------------------------ *
 * 字段元数据词汇（O4：每契约字段加机器可读 metadata）
 * ------------------------------------------------------------------ */

/** 字段生产者词汇（宿主装配/解析点；none = 当前无生产者） */
export type ContextFieldProducer =
  /** 客户端请求体透传（宿主原样携带） */
  | "client-request"
  /** 宿主从路由/注册表解析（appId） */
  | "host-route"
  /** 宿主服务端权威归一（normalizeTurn 等；请求原文不透传） */
  | "host-authority"
  /** 宿主从其他请求字段派生（userQuery ← messages） */
  | "host-derived"
  /** 宿主按权限声明注入的通道对象（workspace/sessions/storage/mcp） */
  | "host-channel"
  /** 宿主装配期产出（activeSources ← MCP 装配） */
  | "host-assembly"
  /** 当前无生产者（deprecated 死字段） */
  | "none";

/** 字段消费方词汇 */
export type ContextFieldConsumer =
  | "app-prompt"
  | "app-tools"
  | "app-both"
  | "platform"
  | "none";

/** 字段生命周期词汇 */
export type ContextFieldLifecycle =
  /** 逐轮有效，不持久化 */
  | "per-turn"
  /** 会话域（身份/通道/沙箱跨轮稳定） */
  | "per-session"
  /** 待裁决退役 */
  | "deprecated";

/** 字段信任级词汇（请求字段与平台权威状态区分——O4 判别轴） */
export type ContextFieldTrustLevel =
  /** 服务端权威：请求原文不可覆写（mode/confirm/activeSources/注入通道） */
  | "platform-authority"
  /** 宿主归一后形状可信、内容不可信（actionPayload） */
  | "host-normalized"
  /** 客户端数据：按不可信数据处置，不得当指令注入系统提示词 */
  | "client-data";

/**
 * 单字段机器可读元数据（O4）。requiredPermissions 仅 default-deny 注入通道
 * 必填（storage → "app.storage"、mcp → "mcp.access"）。
 */
export interface FieldMeta {
  producer: ContextFieldProducer;
  consumer: ContextFieldConsumer;
  lifecycle: ContextFieldLifecycle;
  trustLevel: ContextFieldTrustLevel;
  /** 注入该字段所需的 manifest 权限声明（缺省 = 无需权限门控） */
  requiredPermissions?: readonly AppPermission[];
}

/* ------------------------------------------------------------------ *
 * V2 五组子对象（按平铺字段逐字段归组；全部字段可选性与平铺契约 1:1）
 * ------------------------------------------------------------------ */

/**
 * request 组 · 请求面（逐轮请求输入；selection=用户偏好）。
 * enabledSources 是**选择**（selection，三态语义见 datasource.ts F1.1），
 * 平台验证后的**活跃**源清单在 capabilities.activeSources——两组判别即 O4
 * 「请求字段与平台权威状态区分」的落地。
 */
export interface AppRequestContext {
  /** 当前应用 ID（宿主从路由/注册表解析的目标应用身份） */
  appId?: string;
  /**
   * 会话档位：`plan` 规划 / `build` 直接构建交付。
   * 平台权威：宿主 normalizeTurn 收敛后的二值，请求原文（direct/execute 等）永不透传。
   */
  mode?: TurnMode;
  /** 本轮由用户确认动作发起（确认方案 / 批准提权）。平台权威：服务端归一。 */
  confirm?: boolean;
  /**
   * 渲染动作携带的结构化载荷。**形状可信（宿主已归一），内容不可信**：
   * 可能源自模型生成的 DSL，按不可信数据处置。
   */
  actionPayload?: Record<string, unknown>;
  /** 最新用户提问文本（宿主从 messages 派生；语义召回/口径匹配等用途） */
  userQuery?: string;
  /** 界面语言（BCP-47，随请求透传）。界面语言 ≠ AI 输出语言。 */
  locale?: string;
  /** AI 输出语言覆盖（BCP-47）：携带时优先于 locale。 */
  outputLocale?: string;
  /**
   * 当前会话启用的数据源 id 列表——**用户选择（selection）**，非服务端验证结果；
   * 三态语义（undefined=应用缺省 / []=显式清空 / 非空=过滤）必须保持可区分。
   * 平台验证后的活跃源见 capabilities.activeSources。
   */
  enabledSources?: string[];
}

/** conversation 组 · 会话面（会话身份、历史与状态读写通道） */
export interface AppConversationContext {
  /** 会话 ID */
  sessionId?: string;
  /** 用户前序消息上下文（客户端数据，按不可信处置） */
  messages?: unknown[];
  /** 会话上下文读写通道（应用编排状态如 pendingPlan 的持久化） */
  sessions?: AppSessionContextChannel;
}

/**
 * workspace 组 · 工作区面。
 * 组键即平铺字段键 `workspace`，值域为既有 {@link AppWorkspaceContext} 原样承载
 * （物理沙箱目录与权限边界，`needsWorkspace` 契约位门控——非 permission 词汇）。
 */
export interface AppWorkspaceContextGroup {
  workspace?: AppWorkspaceContext;
}

/**
 * capabilities 组 · 能力面（平台装载/服务端验证后的能力与通道，O4「active」侧）。
 * 后续 `ctx.datasources`（F1.5，并行线接线）落地后归入本组。
 */
export interface AppCapabilitiesContext {
  /** 平台装载的源摘要清单（active=服务端验证后；当前为 MCP 源，含已装载工具名） */
  activeSources?: Array<{ id: string; name: string; kind?: string; tools?: string[] }>;
  /**
   * 应用私有存储通道（S2）：仅当 manifest.permissions 声明 "app.storage" 时注入
   * （default deny）。路径监狱 data/apps/<appId>/。
   */
  storage?: AppStorageChannel;
  /**
   * MCP 只读目录通道（S5）：仅当 manifest.permissions 声明 "mcp.access" 时注入。
   * 只提供工具元数据（listTools），不提供连接句柄。
   */
  mcp?: AppMcpChannel;
}

/**
 * observability 组 · 观测面（**预留组，当前零字段**）。
 *
 * 现状契约缺口（盘点记录）：唯一观测通道是 L1 `@ginkgolab/llm` 的
 * `AppResolutionContext.warn`（装配失败遥测出口），且宿主 analyzeRuntime 已在
 * getTools 通道**运行时**透传 warn——但 L0 AppServerContext 契约未声明该字段。
 * V2 拆组先行占位，warn/telemetry 的契约化经 platform semver 可选字段补入本组
 * （117/118 先例），届时分区哨兵（见 probeV2）会强制同步归组。
 * `Record<string, never>`：预留组在任何键上都不可挂载字段（比空接口多一层
 * 「未来误挂载即编译错」的防护）。
 */
export type AppObservabilityContext = Record<string, never>;

/**
 * legacy 组 · 争议待裁决字段。
 *
 * 两个字段在仓内**零生产零消费**（宿主 analyzeRuntime 装配已不产出；grep 全仓
 * 无任何读取点，仅 server.ts 声明与 capabilityCatalog 描述字符串提及）——疑似
 * analytics 领域残留的文本 blob 形态（与 typed activeSources 并存）。待裁决：
 * 退役删除，或收编进 capabilities 组的 typed 形态。裁决前保持透传保形。
 */
export interface AppLegacyContextGroup {
  /** 数据源信息摘要文本（可选）。⚠️ 待裁决：仓内零生产零消费。 */
  schemaDigestText?: string;
  /** 方法论清单文本（可选）。⚠️ 待裁决：仓内零生产零消费。 */
  methodologyText?: string;
}

/**
 * 应用运行时上下文 V2：typed sub-context 拆分（O4）。
 * 展开字段集与 AppServerContext 平铺字段集**严格相等**（无丢失无新增，
 * 由分区哨兵类型与归组完整性测试双向固化）；`legacy` 为争议兜底组。
 */
export interface AppRuntimeContextV2 {
  /** 请求面（逐轮输入与用户偏好） */
  request: AppRequestContext;
  /** 会话面（身份/历史/状态通道） */
  conversation: AppConversationContext;
  /** 工作区面（沙箱上下文原样承载；缺省与平铺语义一致 = 缺席） */
  workspace?: AppWorkspaceContextGroup["workspace"];
  /** 能力面（平台权威/服务端验证后的通道与数据面） */
  capabilities: AppCapabilitiesContext;
  /** 观测面（预留，当前零字段） */
  observability: AppObservabilityContext;
  /** 争议待裁决兜底组 */
  legacy: AppLegacyContextGroup;
}

/* ------------------------------------------------------------------ *
 * 分区键与编译期哨兵
 * ------------------------------------------------------------------ */

const REQUEST_KEYS = [
  "appId",
  "mode",
  "confirm",
  "actionPayload",
  "userQuery",
  "locale",
  "outputLocale",
  "enabledSources",
] as const;

const CONVERSATION_KEYS = ["sessionId", "messages", "sessions"] as const;

const CAPABILITIES_KEYS = ["activeSources", "storage", "mcp"] as const;

const LEGACY_KEYS = ["schemaDigestText", "methodologyText"] as const;

/** V2 各组键的并集（workspace 组键即字段键 "workspace"；observability 零键） */
export type AppContextV2GroupKeys =
  | (typeof REQUEST_KEYS)[number]
  | (typeof CONVERSATION_KEYS)[number]
  | "workspace"
  | (typeof CAPABILITIES_KEYS)[number]
  | (typeof LEGACY_KEYS)[number];

/**
 * 编译期分区哨兵：平铺字段集与 V2 分区键的漂移差集。
 * 非 `never` 即表示 server.ts 平铺契约与 context.ts 归组出现漂移（缺归组或
 * 多归组）——先同步本文件分区与 FIELD_META，再动消费方。
 */
export type AppContextPartitionDrift =
  | Exclude<AppContextV2GroupKeys, keyof AppServerContext>
  | Exclude<keyof AppServerContext, AppContextV2GroupKeys>;

/** 全字段元数据登记表形状：缺登记/多登记编译期即错（FieldMeta 必填面）。
 * 注意用非同态 Record——同态映射 `{ [K in keyof T]: X }` 会传播 T 的可选修饰符。 */
export type AppContextFieldMetaTable = Record<keyof AppServerContext, FieldMeta>;

/* ------------------------------------------------------------------ *
 * deprecated adapter：toV2 / fromV2 双向映射（保形：键的存在性精确透传）
 * ------------------------------------------------------------------ */

/** 按 `in` 存在性挑键（键序无关；显式 undefined 键保形透传，往返零形变） */
function pickKeys(
  ctx: AppServerContext,
  keys: readonly (keyof AppServerContext)[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (k in ctx) out[k] = ctx[k];
  }
  return out;
}

/**
 * 旧平铺 `AppServerContext` → 新子对象 `AppRuntimeContextV2`（deprecated adapter）。
 * 纯函数、保形映射：字段值按引用透传，键的存在性精确保持（显式 undefined 键
 * 不被吞并）。消费方零切换——应用自愿迁移读取路径。
 */
export function toV2(ctx: AppServerContext): AppRuntimeContextV2 {
  return {
    request: pickKeys(ctx, REQUEST_KEYS) as AppRequestContext,
    conversation: pickKeys(ctx, CONVERSATION_KEYS) as AppConversationContext,
    // 条件展开保形：键存在性精确透传（含显式 undefined 键），往返零形变
    ...("workspace" in ctx ? { workspace: ctx.workspace } : {}),
    capabilities: pickKeys(ctx, CAPABILITIES_KEYS) as AppCapabilitiesContext,
    observability: {},
    legacy: pickKeys(ctx, LEGACY_KEYS) as AppLegacyContextGroup,
  };
}

/** 新子对象 `AppRuntimeContextV2` → 旧平铺 `AppServerContext`（deprecated adapter）。 */
export function fromV2(v2: AppRuntimeContextV2): AppServerContext {
  const out: Record<string, unknown> = {};
  for (const g of [
    v2.request,
    v2.conversation,
    v2.capabilities,
    v2.legacy,
  ] as Record<string, unknown>[]) {
    for (const k of Object.keys(g)) out[k] = g[k];
  }
  // workspace 组键即字段键，存在性透传（含显式 undefined 形态）
  if ("workspace" in v2) out.workspace = v2.workspace;
  return out as AppServerContext;
}

/* ------------------------------------------------------------------ *
 * 装配点试点探针（TASK-122 试点消费证明）
 * ------------------------------------------------------------------ */

const ALL_GROUP_KEYS: ReadonlySet<string> = new Set([
  ...REQUEST_KEYS,
  ...CONVERSATION_KEYS,
  "workspace",
  ...CAPABILITIES_KEYS,
  ...LEGACY_KEYS,
]);

/**
 * 装配点试点探针：在宿主装配点对真实 ctx 跑一次 toV2 投影，并校验每个平铺键
 * 都能落进 V2 分区（任何未归组的新增平铺字段在此即抛——把静默漂移变成装配期
 * 失败，归组完整性测试之外的第二道哨兵）。
 * 返回**原 ctx 引用**：零行为变化，宿主消费面不切换（宿主暂仍产旧形态）。
 * 新旧字段值逐字段相等的无损性证明见 contracts/context.test.ts 与宿主
 * analyzeRuntime.contextv2.test.ts。
 */
export function probeV2(ctx: AppServerContext): AppServerContext {
  void toV2(ctx); // 真实装配形态上投影一次（映射永不抛 = 试点冒烟）
  for (const k of Object.keys(ctx)) {
    if (!ALL_GROUP_KEYS.has(k)) {
      throw new Error(
        `[app-sdk] AppServerContext 新增字段 "${k}" 未归入 V2 分区（contracts/context.ts 归组漂移）——` +
          "请同步 AppRequestContext/AppConversationContext/AppCapabilitiesContext/AppLegacyContextGroup 归组与 FIELD_META 登记后再上线"
      );
    }
  }
  return ctx;
}

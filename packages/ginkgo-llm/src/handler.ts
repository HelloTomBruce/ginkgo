import {
  streamText,
  generateText,
  createDataStreamResponse,
  InvalidToolArgumentsError,
  NoSuchToolError,
  type CoreMessage,
  type CoreTool,
  type LanguageModel,
} from "ai";
import { randomUUID } from "node:crypto";
import { sanitizeUiMessages } from "./toolHistorySanitize";
import { z } from "zod";
import {
  computeBudget,
  estimateTextTokens,
  projectMessages,
  resolveContextWindow,
  trimAfterSummaryCut,
  buildGenericSummaryPrompt,
  SUMMARY_MAX_TOKENS,
} from "./context";
import {
  withDeadlockGuard,
  createToolDeadlockState,
} from "./deadlockGuard";
import { withCacheBreakpointWrapper } from "./cacheBreakpoints";
import { inlineChatAttachments } from "./attachments";
import type { AppDeliverableContract, TurnMode } from "@ginkgolab/app-sdk";
import { readActionParams, toolFailure } from "@ginkgolab/app-sdk";
import {
  withPlatformGuardrails,
  getPlatformBasePrompt,
  runtimeEnvironmentSection,
  resolveHostTimeZone,
  resumedRunSection,
  humanInputPendingSection,
} from "./platformPrompt";
import {
  defaultModelCatalog,
  type ModelCatalog,
  DEFAULT_TENANT_ID,
  SessionStreamHub,
  defaultStreamHub,
  FileTaskStore,
  RedisTaskStore,
  type TaskStore,
  classifyProviderError,
  isRetriableErrorClass,
  resolveResiliencePolicy,
  type ResiliencePolicy,
  type ResolvedModelSpec,
  buildLanguageModel as createConfiguredModel,
  type TelemetrySink,
  normalizeHeaderEntries,
  resolveSessionHeaderPlaceholders,
  computeCostUsd,
  DEFAULT_QUOTA_WINDOW_MS,
  InMemoryCostLedger,
  ModelPricingTable,
  type CostLedger,
  type QuotaPolicy,
  createConsoleSink,
  newRunId,
  isReasoningModel,
  isVisionModel,
  getCoreToolsFromMcp,
  createTerminationTool,
  composeToolInterceptors,
  createTelemetryInterceptor,
  type ToolInterceptor,
  zodTool,
  type RunId,
  type MCPClientManager,
  type MCPServerConfig,
} from "@ginkgolab/harness-core";

/**
 * env → TaskStore（显式注入 opts.taskStore 时本函数不被调用——注入优先于 env，
 * 非法 env 值不影响注入方）。redis 模式为多副本后端，要求 REDIS_URL。
 */
function resolveTaskStoreFromEnv(): TaskStore | undefined {
  const storeKind = process.env.LLM_TASK_STORE ?? "memory";
  if (storeKind === "memory") return undefined;
  if (storeKind === "file") {
    return new FileTaskStore({ dir: process.env.LLM_TASK_STORE_DIR ?? "data/stream-tasks" });
  }
  if (storeKind === "redis") {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error(
        "LLM_TASK_STORE=redis 需要 REDIS_URL（如 redis://localhost:6379）；单进程部署请改用 memory 或 file。"
      );
    }
    return new RedisTaskStore({ url });
  }
  throw new Error(`不支持的 LLM_TASK_STORE=${storeKind}（可选 memory/file/redis）`);
}

/** 读正整数 env（缺省/非法返回 undefined，由选项缺省值接管） */
function envPositiveNumber(name: string): number | undefined {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** 工具上的模式能力标记（结构化字段，由能力包/MCP 适配器/应用声明） */
function readToolMutating(tool: unknown): boolean | undefined {
  const raw = (tool as { mutating?: unknown } | null)?.mutating;
  return typeof raw === "boolean" ? raw : undefined;
}

/** plan 档拦截的统一反馈（提示模型走提权路径，而不是硬试） */
function blockedInPlanMode(toolName: string) {
  return {
    isError: true as const,
    error: `【平台只读安全守卫拦截】当前处于 Plan 规划模式（只读），严禁执行修改或执行类工具 [${toolName}]。若任务需要写文件或执行命令，请调用 request_build_permission 工具向用户展示拟修改清单并申请切换至 Build 模式。`,
  };
}

/** 兼容期名字启发式（仅在工具未声明 mutating 时使用） */
function isWriteLikeToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return (
    name.startsWith("write_") ||
    name.startsWith("edit_") ||
    name.startsWith("delete_") ||
    name.startsWith("drop_") ||
    name.startsWith("init_") ||
    name.includes("_init") ||
    name === "bash" ||
    name === "run_command"
  );
}

/**
 * 平台内核模式守卫切面：Plan 档只拦截声明为 mutating 的工具。
 * 判定顺序：声明优先（`mutating === false` 直接放行，`true` 直接拦截）；
 * 未声明时回落名字启发式并上报 TOOL_MUTATING_UNDECLARED，推动能力声明补齐。
 */
function createReadonlyGuardInterceptor(
  mode?: string,
  onUndeclared?: (toolName: string) => void
): ToolInterceptor {
  return async (args, ctx, next) => {
    if (mode !== "plan") return next(args);
    const mutating = ctx.metadata?.mutating;
    if (mutating === true) {
      return blockedInPlanMode(ctx.toolName);
    }
    if (mutating === false) return next(args);
    if (isWriteLikeToolName(ctx.toolName)) {
      onUndeclared?.(ctx.toolName);
      return blockedInPlanMode(ctx.toolName);
    }
    return next(args);
  };
}

/** 工具执行遥测切面与只读守卫包装 */
function instrumentTools(
  tools: Record<string, CoreTool>,
  ctx: {
    runId: RunId;
    sessionId?: string;
    sourceId?: string;
    telemetry: TelemetrySink;
    mode?: string;
  }
): Record<string, CoreTool> {
  const telemetryAspect = createTelemetryInterceptor(ctx);
  const readonlyAspect = createReadonlyGuardInterceptor(ctx.mode, (toolName) => {
    ctx.telemetry.emit({
      type: "warn",
      runId: ctx.runId,
      sessionId: ctx.sessionId,
      code: "TOOL_MUTATING_UNDECLARED",
      detail: toolName,
    });
  });
  // 稳健异常捕获切面：避免未捕获的工具异常导致整个流式生成崩溃
  const safeExecutionAspect: ToolInterceptor = async (args, toolCtx, next) => {
    try {
      return await next(args);
    } catch (err) {
      // 取消语义不可吞：用户中止/超时中断必须继续向上传播，由流式管道按取消处理
      if (err instanceof Error && err.name === "AbortError") throw err;
      const message = err instanceof Error ? err.message : String(err);
      return toolFailure(toolCtx.toolName, `执行出错: ${message}`);
    }
  };
  return composeToolInterceptors(
    tools,
    [telemetryAspect, readonlyAspect, safeExecutionAspect],
    (toolName) => {
      const mutating = readToolMutating(tools[toolName]);
      return mutating === undefined ? {} : { metadata: { mutating } };
    }
  );
}

/**
 * WS-12 请求级 tokenizer 解析：注入优先；env LLM_TOKENIZER=tiktoken 时
 * 按 config/model-tokenizer.json 映射动态加载（每请求解析 encoding，
 * 实例在 @ginkgolab/harness-core 内按 encoding 缓存）。未安装/未启用回退启发式。
 */
async function resolveRequestTokenizer(
  injected: { encode(text: string): number } | undefined,
  model: string,
  configPath: string
): Promise<{ encode(text: string): number } | undefined> {
  if (injected) return injected;
  if (process.env.LLM_TOKENIZER !== "tiktoken") return undefined;
  const { createTiktokenEstimator, resolveEncodingForModel } = await import(
    "@ginkgolab/harness-core"
  );
  const encoding = resolveEncodingForModel(model, configPath);
  return createTiktokenEstimator(encoding);
}

/**
 * 从 step 结果的 providerMetadata 提取缓存命中的 prompt token 数。
 * - anthropic：cacheReadInputTokens（流式 message_start 即携带，可能为 null）
 * - openai：cachedPromptTokens（prompt_tokens_details.cached_tokens）
 * 两形态互斥按序取值，非 number 一律视为未暴露（返回 undefined）。
 */
function extractCachedPromptTokens(
  providerMetadata: unknown
): number | undefined {
  if (!providerMetadata || typeof providerMetadata !== "object") return undefined;
  const meta = providerMetadata as Record<string, Record<string, unknown> | undefined>;
  const anthropicCacheRead = meta.anthropic?.cacheReadInputTokens;
  if (typeof anthropicCacheRead === "number" && Number.isFinite(anthropicCacheRead)) {
    return anthropicCacheRead;
  }
  const openaiCached = meta.openai?.cachedPromptTokens;
  if (typeof openaiCached === "number" && Number.isFinite(openaiCached)) {
    return openaiCached;
  }
  return undefined;
}

/** 提取对话历史中最后一条用户提问文本（语义召回/口径匹配提示） */
function extractLatestUserQuery(messages: unknown[]): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | null;
    if (m && m.role === "user") {
      if (typeof m.content === "string") return m.content;
      if (Array.isArray(m.content)) {
        return m.content
          .map((p) =>
            typeof p === "object" && p && "text" in p ? String(p.text) : ""
          )
          .join(" ");
      }
    }
  }
  return undefined;
}

/** 合并工具集（同名冲突跳过并告警；语义与 datasources 包的 mergeToolSets 一致） */
function mergeToolSets(
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  sourceId: string
): void {
  for (const [name, t] of Object.entries(incoming)) {
    if (name in target) {
      console.warn(`[llm] 工具名冲突，跳过 ${name}（来自 ${sourceId}）`);
      continue;
    }
    target[name] = t;
  }
}

/**
 * 解析 data stream 错误分块（`3:"..."`）的正文；非法 JSON 回退 SDK 缺省文案
 * （真实管线中正文由 toDataStream 的 getErrorMessage 还原为原始错误消息）
 */
function parseErrorChunk(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line.slice(2));
    if (typeof parsed === "string" && parsed.length > 0) return parsed;
  } catch {
    // 非法 JSON（真实管线不会出现）：落到 SDK 缺省文案，交由 catch 按 unknown 分类
  }
  return "An error occurred.";
}

/** 坏工具调用兜底反馈工具名（经 activeTools 对模型隐藏，仅 repair 重定向可达） */
const TOOL_CALL_FEEDBACK_NAME = "__tool_call_feedback__";

/** 反馈中附带的工具 schema 序列化上限（防病态 schema 撑爆上下文） */
const FEEDBACK_SCHEMA_MAX_CHARS = 2048;

/** 坏工具调用兜底反馈工具：repairToolCall 的重定向目标（见 repairToolCallToFeedback） */
const toolCallFeedbackTool = zodTool({
  description:
    "系统内部兜底工具：承载上一次失败工具调用的错误详情。请勿主动调用；收到本工具的结果时，请按错误提示修正参数或改用真实存在的工具后重试。",
  parameters: z.object({
    toolName: z.string(),
    argsText: z.string(),
    reason: z.string(),
    schemaText: z.string().optional(),
  }),
  execute: async ({ toolName, argsText, reason, schemaText }) => ({
    error: `上一次对工具 "${toolName}" 的调用未执行：${reason}。原始参数：${argsText || "(空)"}。${
      schemaText ? `该工具的参数 JSON Schema：${schemaText}。` : ""
    }请按 schema 修正必填参数与类型后重新调用。`,
  }),
});

/**
 * 坏工具调用兜底重定向：模型输出空参数/类型错误参数（InvalidToolArgumentsError）
 * 或幻觉工具名（NoSuchToolError）时，错误会作为流内 error 终结整个会话——单次
 * 手误不应杀死整条流。这里把坏调用重定向到兜底反馈工具，错误详情（参数校验
 * 失败时附目标工具 JSON Schema，帮模型一次纠正成功）以 tool result 形式反馈
 * 给模型，由其在后续 step 按提示自我纠正。
 * 其他错误返回 null，维持 SDK 原生抛错路径。独立导出以便单测
 * （streamText 被上层 mock 时 experimental_repairToolCall 分支不可达）。
 */
export async function repairToolCallToFeedback(input: {
  toolCall: { toolCallId: string; toolName: string; args?: unknown };
  error: unknown;
  /** 目标工具 JSON Schema 提取（NoSuchTool 场景勿传：工具不存在，提取会崩） */
  parameterSchema?: (input: { toolName: string }) => unknown;
}): Promise<{
  toolCallType: "function";
  toolCallId: string;
  toolName: string;
  args: string;
} | null> {
  const { toolCall, error, parameterSchema } = input;
  const isInvalidArgs = InvalidToolArgumentsError.isInstance(error);
  const isNoSuch = NoSuchToolError.isInstance(error);
  if (!isInvalidArgs && !isNoSuch) return null;
  let reason: string;
  let schemaText: string | undefined;
  if (isNoSuch) {
    const available = (error as { availableTools?: unknown }).availableTools;
    const availableText = Array.isArray(available)
      ? (available as unknown[]).join(", ")
      : "";
    reason = `工具 "${toolCall.toolName}" 不存在${
      availableText ? `（可用工具：${availableText}）` : ""
    }`;
  } else {
    reason = error instanceof Error ? error.message : String(error);
    if (parameterSchema) {
      try {
        const serialized = JSON.stringify(
          parameterSchema({ toolName: toolCall.toolName })
        );
        if (typeof serialized === "string" && serialized.length > 0) {
          schemaText = serialized.slice(0, FEEDBACK_SCHEMA_MAX_CHARS);
        }
      } catch {
        // schema 提取失败不影响主反馈（错误详情已足够模型纠正）
      }
    }
  }
  const argsRaw = toolCall.args;
  const argsText =
    typeof argsRaw === "string" ? argsRaw : JSON.stringify(argsRaw ?? {});
  // LanguageModelV1FunctionToolCall 契约：args 为 JSON 文本（doParseToolCall 会
  // 重新按兜底工具 schema 校验），兜底工具必填字段在 JSON 内
  return {
    toolCallType: "function",
    toolCallId: toolCall.toolCallId,
    toolName: TOOL_CALL_FEEDBACK_NAME,
    args: JSON.stringify({
      toolName: toolCall.toolName,
      argsText,
      reason,
      ...(schemaText !== undefined ? { schemaText } : {}),
    }),
  };
}

/** 组合多个 abort signal:任一触发即触发(Node 原生 AbortSignal.any 的类型安全替代) */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const combined = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      combined.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => combined.abort(s.reason), { once: true });
  }
  return combined.signal;
}

/** 会话上下文元数据（投影式压缩的锚点与摘要缓存；与应用层会话存储同构） */
export interface SessionContextMeta {
  lastPromptTokens?: number;
  summary?: string;
  summaryUptoMessageId?: string;
  /**
   * 应用编排待执行状态（应用经 sessions 通道读写：如规划确认后待执行的
   * 方法/步骤标识；消费方负责消费后清空，防陈旧状态被复用）。
   */
  pendingPlan?: { methodIds: string[] } & Record<string, unknown>;
  /**
   * 断点续跑标记（宿主读写）：run 以非正常终态结束（预算熔断/步数截断/中止）时
   * 写入 { runId, reason, at }；正常终态（explicit/natural/completed）写 null 清除。
   * 客户端据此渲染「继续」入口；llm resume 请求消费后于正常终态清除。
   */
  resumable?: { runId: string; reason: string; at: string } | null;
  /**
   * HITL 挂起标记：模型发起 request_human_input 后写入（llm 读写）；用户回应后的
   * 下一 run 消费（注入系统段）并清除。卡片渲染数据经时间线注解并行下发。
   */
  pendingHumanInput?: {
    id: string;
    purpose: string;
    instruction: string;
    askedAt: string;
  } | null;
  [key: string]: unknown;
}

/**
 * 会话上下文存取（可选注入）：缺省时上下文治理退化为「仅当次启发式估算」
 * （无跨轮锚点、无摘要缓存；pruning 仍生效）。
 */
export interface SessionContextStore {
  getContext(sessionId: string): Promise<SessionContextMeta | undefined>;
  /** 增量合并语义（只更新 patch 中出现的字段） */
  updateContext(sessionId: string, patch: SessionContextMeta): Promise<void>;
}

/**
 * WS-10 鉴权上下文：authenticate 钩子的返回类型。
 * principal 必填（API key id / user id），tenantId 缺省以 principal 作为租户命名空间。
 */
export interface AuthContext {
  /** 调用方标识（API key id / user id），必填 */
  principal: string;
  /** 租户隔离命名空间；缺省 = principal。契约：不得含冒号（':' 是存储键分隔符）。 */
  tenantId?: string;
  /** 供配额/审计透传的自定义声明（如 allowEnvCredentials） */
  claims?: Record<string, unknown>;
}

export interface McpOptions {
  manager: MCPClientManager;
  getServers: () => Promise<MCPServerConfig[]> | MCPServerConfig[];
}

/** 平台装载的源摘要（结构兼容 datasources 包的 ActiveSourceSummary） */
export interface AppSourceSummary {
  id: string;
  name: string;
  kind?: string;
  dbType?: string;
  tools: string[];
}

// 轮次语义的第一性定义在协议层（@ginkgolab/app-sdk）：只有 plan / build 两个档位；
// `confirm` 不是模式，而是"本轮由用户确认动作发起"的来源标记。

export interface NormalizedTurn {
  mode: TurnMode;
  confirm: boolean;
}

/**
 * 请求体 → 轮次语义（纯函数，单点归一）：
 * - `plan` → plan
 * - `execute`（旧客户端的确认轮）→ build + confirm
 * - `build` / `direct`（旧值）/ 缺省 / 非法值 → build，confirm 取 body.confirm
 * - `plan` + `confirm:true` 互斥：confirm 蕴含 build，按 build+confirm 处理
 */
export function normalizeTurn(
  rawMode: unknown,
  rawConfirm: unknown
): NormalizedTurn {
  const confirm = rawConfirm === true;
  if (rawMode === "plan") {
    return confirm ? { mode: "build", confirm: true } : { mode: "plan", confirm: false };
  }
  if (rawMode === "execute") return { mode: "build", confirm: true };
  return { mode: "build", confirm };
}

/**
 * 应用解析上下文：注入 resolveAppPrompt / resolveAppTools / onTaskFinish 时
 * 平台向应用开放的请求级信息（结构与 app-sdk 的 AppServerContext 对齐，
 * 宿主组合根负责两者间的映射）。
 */
export interface AppResolutionContext {
  mode: TurnMode;
  /** 本轮由确认动作发起（承接已确认方案） */
  confirm: boolean;
  /** 渲染动作携带的结构化载荷（宿主已校验形状与体积） */
  actionPayload?: Record<string, unknown>;
  sessionId?: string;
  messages: unknown[];
  /** 最新用户提问文本 */
  userQuery?: string;
  /** 请求体透传的数据源选择 */
  enabledSources?: string[];
  /** 平台装载的源摘要（当前为 MCP 源，含工具名） */
  activeSources: AppSourceSummary[];
  /** 会话上下文通道（应用编排状态如 pendingPlan 的持久化） */
  sessions?: SessionContextStore;
  /** 平台遥测告警出口（应用侧装配失败等经此入遥测事件流） */
  warn?: (code: string, detail: string) => void;
}

export interface AnalyzeHandlerOptions {
  /** MCP 扩展客户端与服务清单（可选注入） */
  mcp?: McpOptions;
  /** 会话上下文存取（可选注入；应用层为 src/lib/sessionStore 的适配器） */
  sessions?: SessionContextStore;
  /** 会话流中继中枢（可选注入；缺省全局单例 defaultStreamHub） */
  streamHub?: SessionStreamHub;
  /** 共享任务存储（可选注入；仅在未注入 streamHub 时生效，优先于 env） */
  taskStore?: TaskStore;
  /** owner 实例标识（可选注入；缺省 hostname:pid） */
  instanceId?: string;
  /**
   * 鉴权钩子（WS-10，可选注入）：返回 null/undefined 即 401。
   * 不注入时保持现状（包不鉴权）——所有请求视为同一匿名租户 "anon"，
   * 行为与今天完全一致。
   */
  authenticate?: (req: Request) => Promise<AuthContext | null>;
  /**
   * 结构化遥测 sink（可选注入；缺省 NDJSON console）。
   * 注意：注入自建 SessionStreamHub 时需在 hub 构造函数传入同一 sink，
   * hub 内部事件（abort/reader error）才会汇入同一事件流。
   */
  telemetry?: TelemetrySink;
  /**
   * 成本台账（可选注入；缺省不启用——未注入且未配置配额时零行为变化）。
   * 多副本部署必须注入 RedisCostLedger：进程内实现等于每实例一份额度，语义错误。
   */
  costLedger?: CostLedger;
  /**
   * 租户配额策略（可选注入；缺省读 env LLM_TENANT_TOKEN_LIMIT，未配置则零拦截）。
   * 与 LLM_TASK_TOKEN_BUDGET 正交：一个管单次敞口、一个管租户累计。
   */
  quota?: QuotaPolicy;
  /** 模型计价表（可选注入；缺省读 config/model-pricing.json，缺表只记量不记钱） */
  pricing?: ModelPricingTable;
  /**
   * tokenizer 映射表路径（可选注入）：仅在 `LLM_TOKENIZER=tiktoken` 时生效。
   * 缺省 `${cwd}/config/model-tokenizer.json`；宿主应注入存储根下的真实路径，
   * 避免存储根外移后仍读 cwd 造成配置分裂。
   */
  tokenizerConfigPath?: string;
  /**
   * 真实 tokenizer（可选注入，WS-12）：只影响投影预判定；usage.promptTokens
   * 实测锚点仍是最高优先级。缺省 CJK 启发式，行为不变；env LLM_TOKENIZER=tiktoken
   * 时按 config/model-tokenizer.json 映射动态加载 js-tiktoken（未安装回退启发式）。
   */
  tokenizer?: { encode(text: string): number };
  /** 模型元数据注册表（可选注入；缺省全局单例 defaultModelCatalog） */
  modelCatalog?: ModelCatalog;
  /**
   * 缺省应用 ID（可选注入）：请求体未携带 appId 时的归一值。
   * 宿主应注入其默认应用（如 DEFAULT_APP_ID）。
   */
  defaultAppId?: string;
  /**
   * 应用级系统提示词解析器（应用自治 prompt 的唯一来源）：
   * 返回 undefined 时使用平台中立兜底提示词（getPlatformBasePrompt）。
   */
  resolveAppPrompt?: (
    appId: string,
    ctx: AppResolutionContext
  ) => Promise<string | undefined> | string | undefined;
  /**
   * 应用级自主工具解析器：应用自治装配专属工具集（数据源工具、文件/命令行工具等），
   * 解析出的工具会经遥测切面包装后合并挂载给模型。
   */
  resolveAppTools?: (
    appId: string,
    ctx: AppResolutionContext
  ) =>
    | Promise<Record<string, CoreTool> | undefined>
    | Record<string, CoreTool>
    | undefined;
  /**
   * 聊天附件供文接缝（可选注入）：按会话 + 沙箱相对路径读取用户上传的图片，
   * 返回 dataUri 供内联进消息（存储根与路径安全归宿主薄壳）。
   * 未注入时视为应用无工作区，图片附件被剥图并注记。
   */
  resolveWorkspaceAttachment?: (ref: {
    appId: string;
    sessionId: string;
    filePath: string;
  }) => Promise<import("./attachments").WorkspaceAttachmentBlob | null>;
  /**
   * 应用交付物契约（可选注入，见 app-sdk AppDeliverableContract）：
   * finish_task 终态语义文案与交付物证据标记；未注入使用中立缺省。
   */
  /**
   * 应用交付物契约（finish_task 终态语义与证据标记）。
   * 支持两种形态：
   * - 静态契约（单应用组合根，向后兼容）；
   * - 按 appId 解析的函数（多应用共享编排：组合根按应用分发各自领域文案，
   *   缺失字段回落中立缺省——机制零领域语义，文案全由应用供给）。
   */
  deliverable?:
    | AppDeliverableContract
    | ((appId: string) => AppDeliverableContract | undefined);
  /** 无 API Key 降级流的消息文案（可选注入；缺省中立引导文案） */
  noApiKeyMessage?: string;
  /**
   * 会话摘要提示词构造器（可选注入；缺省 harness-core 通用摘要提示词）。
   * 领域应用可注入保留领域要素（如指标/表名/已确认方案）的摘要指导。
   */
  summaryPromptBuilder?: (opts: {
    covered: CoreMessage[];
    previousSummary?: string;
  }) => string;
  /**
   * 任务收尾钩子（可选注入）：onFinish 后异步触发（fire-and-forget），
   * 应用用于登记编排状态（如 plan 阶段提取规划写入 pendingPlan）。
   */
  onTaskFinish?: (event: {
    appId: string;
    sessionId?: string;
    mode: TurnMode;
    confirm: boolean;
    finalText?: string;
    sessions?: SessionContextStore;
  }) => Promise<void> | void;
}

export interface AnalyzeRequestBody {
  action?: string;
  /** 所属应用 ID，缺省归一为 defaultAppId 选项值 */
  appId?: string;
  reconnect?: boolean;
  /**
   * 断点续跑：恢复被预算/中止/步数截断暂停的任务。历史中已落结果的工具调用
   * 不重做（系统段追加续跑说明）；执行预算重置；正常终态后清除 resumable 标记。
   */
  resume?: boolean;
  messages?: unknown[];
  apiKey?: string;
  baseURL?: string;
  model?: string;
  temperature?: number | string;
  reasoningEffort?: "low" | "medium" | "high";
  /** 显式声明该模型是否支持深度思考 / 推理（若不传则基于模型名智能推断） */
  supportsReasoning?: boolean;
  /** 显式声明该模型是否支持视觉输入（若不传则基于模型名保守推断；非视觉模型的图片附件会被剥图并注记） */
  supportsVision?: boolean;
  /**
   * 输出 token 上限（每个生成步）：
   * - Anthropic 协议端点强制要求 max_tokens，provider 缺省仅 4096，推理型模型思考阶段即烧尽，
   *   造成 finishReason=length 的静默截断（无文本、无后续工具调用）
   * - 可选，钳制 1024–65536；缺省 16384（可由环境变量 LLM_MAX_OUTPUT_TOKENS 覆盖默认值）
   */
  maxTokens?: number | string;
  sources?: string[];
  /** 接口协议：anthropic（如 Kimi Coding 的 /v1/messages）或缺省 openai 兼容（/chat/completions） */
  protocol?: "openai" | "anthropic";
  /**
   * Provider 级自定义请求头（键值对）。
   *
   * 用途：网关要求额外头才能路由的场景，例如 OpenCode Go 要求
   * `x-opencode-session`（每会话稳定 ID，用于路由与 prompt caching）与自有
   * `User-Agent`。服务端经 normalizeCustomHeaders 做敏感头护栏后才透传，
   * 禁止覆盖 Authorization/Content-Type/Cookie 等传输与鉴权相关头。
   */
  headers?: unknown;
  /**
   * 会话档位：
   * - plan：规划阶段——先探查与澄清，产出供用户确认的规划
   * - build（缺省）：直接产出最终交付物
   * 旧值 `direct`（= build）与 `execute`（= build + confirm）仍被接受一个版本。
   */
  mode?: "plan" | "build" | "direct" | "execute";
  /** 本轮由用户确认动作发起（承接已确认方案）；不持久化，仅当轮有效 */
  confirm?: boolean;
  /** 渲染动作的结构化载荷（如澄清答复、方法 id）；不持久化，仅当轮有效 */
  actionPayload?: Record<string, unknown>;
  /** 会话 id（上下文治理：读取/回写计量锚点与摘要缓存；缺省则治理降级） */
  sessionId?: string;
  /** 客户端提供的模型窗口 hint（provider catalog 值；缺省服务端查表） */
  contextWindow?: number | string;
  /** 步数上限（Agent 循环熔断兜底），缺省读 env 或 25 */
  maxSteps?: number | string;
  /**
   * 任务累计 token 预算（prompt+completion 总和）：
   * 超限时立即写入 budget_exhausted 终态并中止 provider 生成，防成本敞口失控。
   * 缺省不限制；读 env LLM_TASK_TOKEN_BUDGET，显式给 >0 值启用（钳制 10k–5M），≤0 视为不限制。
   */
  budgetTokens?: number | string;
  /**
   * WS-9 韧性策略（可选注入）：maxRetries/backoffBaseMs/requestTimeoutMs/fallbacks。
   * 请求体优先于环境变量（LLM_MAX_RETRIES / LLM_REQUEST_TIMEOUT_MS / LLM_FALLBACK_MODELS）；
   * 缺省 maxRetries=2、requestTimeoutMs=60s、无 fallback（不切换模型）。
   */
  resilience?: ResiliencePolicy;
  /** 历史透传字段（如 gitlabUrl/gitlabToken）被忽略的现状保持 */
  [key: string]: unknown;
}

/**
 * `createAnalyzeHandler` 的返回面：可调用的 POST 处理函数 + 运行时观测/控制出口。
 *
 * 显式声明（而非依赖推断）的两个理由：
 *   1. 发布 dts 可移植性——推断会把 `@types/node` 的 undici fetch 类型族带进产物（TS2742）；
 *   2. 契约可见性——宿主经这些字段做探针（isSessionRunning）、指标（streamHub）、
 *      账本读取（costLedger），属于公共 API 面。
 */
export interface AnalyzeHandler {
  (req: Request): Promise<Response>;
  /** 会话是否有运行中的任务（GET /api/analyze 探针） */
  isSessionRunning(sessionId: string, tenantId?: string): Promise<boolean>;
  /** 主动中止会话任务（用户停止） */
  abortSession(sessionId: string, tenantId?: string): Promise<unknown>;
  /** 会话流中继（指标聚合、探针） */
  streamHub: SessionStreamHub;
  /** 成本台账（未启用时为 undefined，GET /api/usage 经此读取） */
  costLedger?: CostLedger;
}

/**
 * 禁止客户端自定义的请求头（大小写不敏感）。
 *
 * 这些头决定「请求发到哪、以谁的身份、用什么编码」——由 SDK/运行时掌控。
 * 允许客户端覆盖会造成：
 *   - Authorization：绕过 apiKey 凭证护栏，把环境凭证改投到别处；
 *   - Content-Type/Content-Length/Transfer-Encoding：破坏请求体编码；
 *   - Host/Connection/Upgrade：请求走私与连接劫持面；
 *   - Cookie/Set-Cookie：把平台会话凭证带给第三方端点。
 * `user-agent` 刻意不在列表内——OpenCode Go 等网关要求客户端自报身份。
 */
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "content-type",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "host",
  "cookie",
  "set-cookie",
]);

/** RFC 7230 token 形式：1*tchar */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const MAX_CUSTOM_HEADERS = 20;
const MAX_HEADER_VALUE_LEN = 4096;

/**
 * 归一化并校验客户端自定义请求头。
 *
 * 接受两种形态：`Record<string, string>` 或 `{ name, value }[]`（设置页用数组编辑）。
 * 非法条目静默丢弃（不因个别坏行让整次对话失败），但敏感头一律拒绝。
 */
export function normalizeCustomHeaders(raw: unknown): Record<string, string> | undefined {
  // 基础形态归一化复用 models 包（与客户端同一份实现，避免两套规则漂移）；
  // 安全判定**只能在这里**做——客户端代码可被绕过
  const base = normalizeHeaderEntries(raw);
  if (!base) return undefined;

  const out: Record<string, string> = {};
  let count = 0;
  for (const [name, value] of Object.entries(base)) {
    if (count >= MAX_CUSTOM_HEADERS) break;
    if (!HEADER_NAME_RE.test(name)) continue;
    if (FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) continue;
    // 头值不得含换行（防 header 注入）
    if (/[\r\n]/.test(value) || value.length > MAX_HEADER_VALUE_LEN) continue;
    out[name] = value;
    count++;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 应用交付物契约解析（领域中立机制）：
 * - 静态契约：单应用组合根，行为与历史上完全一致（零回归）；
 * - 按 appId 解析器函数：多应用共享编排——组合根按应用分发各自领域文案；
 * - 缺失/未注入：回落中立缺省文案 + 平台 DSL 证据标记。
 */
export function resolveAppDeliverable(
  deliverable:
    | AppDeliverableContract
    | ((appId: string) => AppDeliverableContract | undefined)
    | undefined,
  appId: string
): {
  evidenceMarkers: string[];
  planModeMarkers: string[];
  toolDescription: string;
  rejectReason: string;
  wrapUpWithArtifact: string;
  wrapUpPlainText: string;
} {
  const d = typeof deliverable === "function" ? deliverable(appId) : deliverable;
  return {
    evidenceMarkers: d?.evidenceMarkers ?? ["```ginkgo"],
    planModeMarkers: d?.planModeMarkers ?? ["PlanReviewCard"],
    toolDescription:
      d?.toolDescription ??
      "显式宣告任务已达成终态并闭环。当所需信息获取完毕、交付物（结论/报告/产物）已就绪时调用。调用此工具表示本轮工作全部结束，无需再发起其他查询。",
    rejectReason:
      d?.rejectReason ??
      "尚未输出任何实质性内容，不能宣告 completed。请先完成正式输出；若确属信息缺失或遇到阻塞，请改用 status=insufficient_data 或 status=blocked。",
    wrapUpWithArtifact:
      d?.wrapUpWithArtifact ??
      "任务已确认闭环。若交付物已输出，严禁重复输出，直接输出一句简要闭环致辞即可自然结束；若尚未输出，请基于已获取的信息完成正式交付。",
    wrapUpPlainText:
      d?.wrapUpPlainText ?? "任务已确认闭环。请直接自然结束当前回复，无需重复输出。",
  };
}

/**
 * LLM 编排门面（领域中立）：注入平台设施与应用接缝，返回可直接作为 Next POST
 * 路由的处理函数。应用领域逻辑（prompt/工具装配/交付物语义）全部经
 * resolveAppPrompt / resolveAppTools / deliverable / onTaskFinish 注入。
 */
export function createAnalyzeHandler(
  opts: AnalyzeHandlerOptions
  // 显式返回类型：避免 dts 推断穿透到 undici-types（@types/node 的 fetch 类型族），
  // 导致发布产物类型声明不可移植（TS2742）。接口在下方 AnalyzeHandler 定义。
): AnalyzeHandler {
  const { sessions } = opts;
  // 注入替换缺省(需要 console+OTel 双写时由 app 侧传 compositeSink(consoleSink, otelSink))
  const telemetry = opts.telemetry ?? createConsoleSink();

  // env 解析集中在 handler 工厂；hub 只接收 TaskStore 接口，defaultStreamHub 永远保持内存缺省。
  // 显式注入 streamHub/taskStore 时跳过 env store 解析与校验（注入优先于 env）。
  const taskStore = opts.streamHub ? undefined : (opts.taskStore ?? resolveTaskStoreFromEnv());
  const streamHub =
    opts.streamHub ??
    (taskStore || opts.instanceId
      ? new SessionStreamHub({
          store: taskStore,
          instanceId: opts.instanceId,
          sink: telemetry,
          leaseTtlMs: envPositiveNumber("LLM_LEASE_TTL_MS"),
          sweepIntervalMs: envPositiveNumber("LLM_SWEEP_INTERVAL_MS"),
        })
      : defaultStreamHub);

  // WS-3 进程级并发准入上限:同时 running 的会话任务数超限即拒绝新任务(reconnect 不占名额)
  const envConcurrent = Number(process.env.LLM_MAX_CONCURRENT_TASKS);
  const maxConcurrentTasks = Math.min(
    Math.max(Number.isFinite(envConcurrent) && envConcurrent > 0 ? envConcurrent : 8, 1),
    64
  );

  // WS-11 成本台账与配额：env 兜底（注入优先）。未配置配额且未注入台账时不建台账，
  // 记账与准入零行为变化；配置了配额但未注入台账则缺省内存台账（多副本部署必须
  // 显式注入 RedisCostLedger，进程内额度跨实例不可见——见 docs/llm-harness-multi-instance.md）。
  const envTenantTokenLimit = Number(process.env.LLM_TENANT_TOKEN_LIMIT);
  const quota =
    opts.quota ??
    (Number.isFinite(envTenantTokenLimit) && envTenantTokenLimit > 0
      ? {
          tenantTokenLimit: envTenantTokenLimit,
          windowMs: envPositiveNumber("LLM_QUOTA_WINDOW_MS") ?? DEFAULT_QUOTA_WINDOW_MS,
        }
      : undefined);
  const costLedger = opts.costLedger ?? (quota ? new InMemoryCostLedger() : undefined);
  const pricingTable = opts.pricing ?? new ModelPricingTable();
  const modelCatalog = opts.modelCatalog ?? defaultModelCatalog;

  const noApiKeyMessage =
    opts.noApiKeyMessage ??
    "⚠️ 请先在右上角「设置」中配置您的 API Key 后再开始对话。";
  const buildSummaryPrompt = opts.summaryPromptBuilder ?? buildGenericSummaryPrompt;

  const POST = async function (req: Request) {
    const runId = newRunId();
    try {
      // WS-10 鉴权接缝：注入 authenticate 时先行鉴权（null/undefined → 401）；
      // 未注入时所有请求视为匿名租户 "anon"，行为与今天完全一致。
      // 租户解析唯一入口：下游所有 hub 调用只透传 tenantId，不各自拼 sessionKey。
      const auth = opts.authenticate ? await opts.authenticate(req) : null;
      if (opts.authenticate && !auth) {
        telemetry.emit({
          type: "warn",
          runId,
          code: "AUTH_REJECTED",
          detail: "authenticate 返回 null，拒绝请求",
        });
        return Response.json({ error: "未授权" }, { status: 401 });
      }
      const tenantId = auth ? (auth.tenantId ?? auth.principal) : DEFAULT_TENANT_ID;

      const rawBody = (await req.json()) as AnalyzeRequestBody;
      if (rawBody && typeof rawBody === "object" && rawBody.action === "stop") {
        const sid = rawBody.sessionId;
        if (sid) {
          // 跨租户防护：只命中同租户的任务，他人 sessionId 按无任务处理
          await streamHub.abortTask(sid, "user", tenantId);
        }
        return Response.json({ ok: true, stopped: true });
      }

      const {
        messages: rawMessages = [],
        apiKey: clientKey,
        baseURL: clientBaseURL,
        model: clientModel,
        temperature: clientTemperature,
        reasoningEffort: clientReasoningEffort,
        supportsReasoning: clientSupportsReasoning,
        supportsVision: clientSupportsVision,
        maxTokens: clientMaxTokens,
        sources: clientSources,
        protocol: clientProtocol,
        headers: rawClientHeaders,
        mode: clientMode,
        confirm: clientConfirm,
        actionPayload: clientActionPayload,
        sessionId: clientSessionId,
        contextWindow: clientContextWindow,
        maxSteps: clientMaxSteps,
        budgetTokens: clientBudgetTokens,
        appId: rawClientAppId,
        resume: clientResume,
      } = rawBody;

      // 韧性净化（provider 边界）：悬空工具调用（上轮任务中止遗留的 state:"call"）
      // 合成已中止结果——否则 AI SDK 拒绝历史转换，整条会话被永久锁死
      const sanitized = sanitizeUiMessages(rawMessages);

      const clientAppId =
        typeof rawClientAppId === "string" && rawClientAppId.trim()
          ? rawClientAppId.trim()
          : (opts.defaultAppId ?? "app");

      // 应用交付物契约：按请求的 appId 解析（静态契约与解析器函数两种形态），缺失字段回落中立缺省
      const deliverable = resolveAppDeliverable(opts.deliverable, clientAppId);

      // 遥测用的会话 id(缺省 undefined,贯穿全事件)
      const sessionIdForEvents =
        typeof clientSessionId === "string" && clientSessionId ? clientSessionId : undefined;

      // 检查是否为流重连请求（如页面刷新后客户端发起无缝续接）：
      // 若带有 reconnect 标记且服务端保留有该会话在途或刚完成的流任务，直接返回重连流
      const isReconnect = Boolean(rawBody && typeof rawBody === "object" && rawBody.reconnect);
      // 并发准入:仅约束「新任务」;重连是接入既有任务不占名额;无 sessionId 的请求不经 hub
      // 追踪,无法可靠计数(应用层如需全局限流在 Next middleware 侧做)
      if (
        !isReconnect &&
        clientSessionId &&
        (await streamHub.runningCount()) >= maxConcurrentTasks
      ) {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "CONCURRENCY_REJECTED",
          detail: `running 任务数已达上限 ${maxConcurrentTasks},拒绝新任务`,
        });
        return Response.json(
          { error: "服务端分析任务并发已达上限，请稍后重试" },
          { status: 429 }
        );
      }
      // WS-11 租户配额准入：仅约束新任务（重连是接入既有任务，不产生新的模型开销）。
      // 滚动窗累计 >= 上限即 429；与并发准入同位递（仅新任务计数）。
      if (quota?.tenantTokenLimit && !isReconnect) {
        const windowUsage = await costLedger!.sumUsage(
          tenantId,
          quota.windowMs ?? DEFAULT_QUOTA_WINDOW_MS
        );
        if (windowUsage.tokens >= quota.tenantTokenLimit) {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "QUOTA_EXCEEDED",
            detail: `租户 ${tenantId} 滚动窗累计 ${windowUsage.tokens} tokens 已达上限 ${quota.tenantTokenLimit},拒绝新任务`,
          });
          return Response.json(
            { error: "租户额度已用尽，请稍后重试" },
            { status: 429 }
          );
        }
      }
      if (
        clientSessionId &&
        isReconnect &&
        (await streamHub.hasTask(clientSessionId, tenantId))
      ) {
        const task = await streamHub.getTask(clientSessionId, tenantId);
        telemetry.emit({
          type: "reconnect",
          runId,
          sessionId: clientSessionId,
          replayedChunks: task?.chunks.length ?? 0,
        });
        // 跨租户防护：只接入同租户的任务
        const reconnResp = await streamHub.createResponse(clientSessionId, tenantId);
        if (reconnResp) return reconnResp;
      }

      // WS-10 多租户凭证隔离：claims.allowEnvCredentials === false 时跳过 env 凭证回退
      // （多租户 SaaS 形态下环境凭证属于平台，不被租户借用）
      const allowEnvCredentials = auth?.claims?.allowEnvCredentials !== false;
      const apiKey =
        clientKey ||
        (allowEnvCredentials ? process.env.OPENAI_API_KEY || process.env.LLM_API_KEY : undefined);
      const baseURL =
        clientBaseURL ||
        (allowEnvCredentials ? process.env.OPENAI_BASE_URL || process.env.LLM_BASE_URL : undefined) ||
        "https://api.openai.com/v1";
      const model = clientModel || process.env.OPENAI_MODEL || process.env.LLM_MODEL || "gpt-4o-mini";
      const isReasoning =
        typeof clientSupportsReasoning === "boolean"
          ? clientSupportsReasoning
          : isReasoningModel(model);
      // 视觉输入生效判定（同构 isReasoning）：显式声明优先，否则按模型名保守推断
      const isVision =
        typeof clientSupportsVision === "boolean"
          ? clientSupportsVision
          : isVisionModel(model);
      // 温度由客户端设置页透传，钳制在 0–2，默认 0.2；思考模型（o1, o3, R1）锁定温度
      const parsedTemp = Number(clientTemperature);
      const temperature = isReasoning
        ? undefined
        : Number.isFinite(parsedTemp) && clientTemperature !== undefined && clientTemperature !== ""
        ? Math.min(Math.max(parsedTemp, 0), 2)
        : 0.2;
      const reasoningEffort = isReasoning
        ? ["low", "medium", "high"].includes(String(clientReasoningEffort))
          ? (clientReasoningEffort as "low" | "medium" | "high")
          : "medium"
        : undefined;

      // 聊天附件内联（引用 URL → dataUri；非视觉/无接缝/超限剥图并注记）。
      // 必须在投影之前：投影/裁剪只认识文本语义，图片附件在此处定形后随消息进投影。
      const messages = await inlineChatAttachments(sanitized, {
        appId: clientAppId,
        sessionId: clientSessionId ?? "",
        resolveWorkspaceAttachment: opts.resolveWorkspaceAttachment,
        supportsVision: isVision,
      });

      // Anthropic Extended Thinking 思考预算：effort 三档 → budget_tokens 映射
      // （low=1024 / medium=4096 / high=16384，对齐 Anthropic 混合推理分档）。
      // 仅在模型链的 anthropic 协议分支经 providerOptions.anthropic.thinking 下发；
      // openai 协议仍走 reasoningEffort，语义不变。
      const ANTHROPIC_THINKING_BUDGET: Record<"low" | "medium" | "high", number> = {
        low: 1024,
        medium: 4096,
        high: 16384,
      };
      // 循环外按协议预构造推理参数（模型链循环内按当前 spec.protocol 选用，
      // fallback 跨协议切换时不丢参数）；reasoningEffort 收窄保证 budget 恒为 number
      const openaiProviderOptions = reasoningEffort
        ? { openai: { reasoningEffort } }
        : undefined;
      const anthropicProviderOptions = reasoningEffort
        ? {
            anthropic: {
              thinking: {
                type: "enabled" as const,
                budgetTokens: ANTHROPIC_THINKING_BUDGET[reasoningEffort],
              },
            },
          }
        : undefined;

      // 输出 token 上限：请求体 maxTokens 优先，其次 LLM_MAX_OUTPUT_TOKENS，缺省 16384；钳制 1024–65536
      const envMaxTokens = Number(process.env.LLM_MAX_OUTPUT_TOKENS);
      const parsedMaxTokens = Number(clientMaxTokens);
      const maxOutputTokensBase =
        Number.isFinite(parsedMaxTokens) && clientMaxTokens !== undefined && clientMaxTokens !== ""
          ? parsedMaxTokens
          : Number.isFinite(envMaxTokens) && process.env.LLM_MAX_OUTPUT_TOKENS !== undefined
            ? envMaxTokens
            : 16384;
      const maxOutputTokens = Math.min(Math.max(Math.round(maxOutputTokensBase), 1024), 65536);
      // Anthropic 协议要求 max_tokens 严格大于 thinking.budget_tokens，否则 400；
      // 需要时抬升输出上限（+2048 余量容纳思考后的正文），仍钳制在 65536 内。
      // 仅 anthropic 分支消费抬升值——openai 端点保持原 maxTokens 语义不变。
      const anthropicMaxTokens = reasoningEffort
        ? Math.min(
            Math.max(maxOutputTokens, ANTHROPIC_THINKING_BUDGET[reasoningEffort] + 2048),
            65536
          )
        : maxOutputTokens;

      // 轮次语义归一化（单点）：plan | build + confirm；旧值 direct/execute 在此收敛
      const { mode, confirm } = normalizeTurn(clientMode, clientConfirm);
      // 结构化动作载荷：只接受普通对象且 ≤32KB（校验在协议层，与客户端同源）
      const actionPayload = readActionParams(clientActionPayload);

      // 步数预算（maxSteps 熔断上限）：客户端透传优先，其次环境变量 LLM_PLAN_MAX_STEPS / LLM_BUILD_MAX_STEPS / LLM_MAX_STEPS，
      // 缺省时默认：build 为 50 步，plan 为 25 步（防死循环熔断上限；双重终态机制保证模型在目标达成时通过 finish_task 或自然 stop 主动提前结束）
      const parsedClientMaxSteps = Number(clientMaxSteps);
      const envMaxSteps = Number(process.env.LLM_MAX_STEPS);
      const envPlanMaxSteps = Number(process.env.LLM_PLAN_MAX_STEPS);
      const envBuildMaxSteps = Number(
        process.env.LLM_BUILD_MAX_STEPS ?? process.env.LLM_EXECUTE_MAX_STEPS
      );

      const defaultMaxSteps =
        mode === "plan"
          ? Number.isFinite(envPlanMaxSteps) && envPlanMaxSteps > 0
            ? envPlanMaxSteps
            : Number.isFinite(envMaxSteps) && envMaxSteps > 0
              ? envMaxSteps
              : 25
          : Number.isFinite(envBuildMaxSteps) && envBuildMaxSteps > 0
            ? envBuildMaxSteps
            : Number.isFinite(envMaxSteps) && envMaxSteps > 0
              ? envMaxSteps
              : 50;

      const rawMaxSteps =
        Number.isFinite(parsedClientMaxSteps) && parsedClientMaxSteps > 0
          ? parsedClientMaxSteps
          : defaultMaxSteps;
      const maxSteps = Math.min(Math.max(Math.round(rawMaxSteps), 1), 150);

      // WS-3 任务累计 token 预算(prompt+completion 总和):缺省不限制(null)。
      // 客户端 budgetTokens 或 env LLM_TASK_TOKEN_BUDGET 显式给出 >0 值才启用限额
      // (钳制 10k–5M),超限即终态+中止;显式给 ≤0 视为不限制(显式逃逸口)。
      const envTokenBudgetRaw = process.env.LLM_TASK_TOKEN_BUDGET;
      const envTokenBudget = Number(envTokenBudgetRaw);
      const parsedTokenBudget = Number(clientBudgetTokens);
      const rawTokenBudget =
        Number.isFinite(parsedTokenBudget) && clientBudgetTokens !== undefined && clientBudgetTokens !== ""
          ? parsedTokenBudget
          : envTokenBudgetRaw !== undefined && Number.isFinite(envTokenBudget)
            ? envTokenBudget
            : null;
      const taskTokenBudget =
        rawTokenBudget !== null && rawTokenBudget > 0
          ? Math.min(Math.max(Math.round(rawTokenBudget), 10_000), 5_000_000)
          : null;

      // 安全约束：客户端自带 baseURL 时必须同时自带 apiKey。
      // 否则服务端会拿着 env 中的真实 Key 去请求客户端指定的任意 URL —— 凭证外泄通道。
      if (clientBaseURL && !clientKey) {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "CRED_GUARD_REJECTED",
          detail: "自定义 baseURL 时未提供 apiKey，拒绝以环境凭证请求任意 URL",
        });
        return Response.json(
          { error: "自定义 baseURL 时必须同时提供 apiKey（不允许与服务端环境凭证混用）" },
          { status: 400 }
        );
      }

      // 当未配置 Key 时，返回合规的 Data Stream 协议响应
      if (!apiKey) {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "NO_API_KEY",
          detail: "请求缺apiKey且服务端无环境凭证，返回设置引导降级流",
        });
        const msg = noApiKeyMessage;
        const dataStreamChunk = `0:${JSON.stringify(msg)}\nd:{"finishReason":"stop","usage":{"promptTokens":0,"completionTokens":0}}\n`;

        return new Response(dataStreamChunk, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "x-vercel-ai-data-stream": "v1",
          },
        });
      }

      // WS-9 韧性策略解析：请求体 resilience ＞ 环境变量（LLM_MAX_RETRIES /
      // LLM_REQUEST_TIMEOUT_MS / LLM_FALLBACK_MODELS）＞ 缺省
      const resiliencePolicy = resolveResiliencePolicy(rawBody.resilience);

      // 凭证护栏（沿用 CRED_GUARD 原则）：fallback 指向新 baseURL 时必须自带 apiKey，
      // 不允许把主请求（可能是环境）凭证带到请求体未授权的 URL
      const normalizedPrimaryBase = baseURL.replace(/\/+$/, "");
      for (const fb of resiliencePolicy.fallbacks) {
        const effectiveBase = (fb.baseURL ?? baseURL).replace(/\/+$/, "");
        if (effectiveBase !== normalizedPrimaryBase && !fb.apiKey) {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "CRED_GUARD_REJECTED",
            detail: `fallback 模型 ${fb.model} 指向新 baseURL 但未提供 apiKey，拒绝以主请求凭证请求`,
          });
          return Response.json(
            { error: "fallback 模型指向新 baseURL 时必须自带 apiKey（不允许与服务端环境凭证混用）" },
            { status: 400 }
          );
        }
      }

      // WS-9 模型链：主模型在前，fallback ModelSpec 按序随后
      // （缺省无 fallback 时单元素链，语义与现状一致）
      const primaryProtocol = clientProtocol === "anthropic" ? "anthropic" : "openai";
      // Provider 级自定义头只作用于主请求：fallback 可能指向另一个端点，
      // 把 A 的头带过去既无意义也可能泄露会话标识
      const customHeaders = normalizeCustomHeaders(rawClientHeaders);
      // {{sessionId}} 占位符替换（真实实现在 @ginkgolab/models，测试直接测它）
      const resolvedCustomHeaders = customHeaders
        ? resolveSessionHeaderPlaceholders(customHeaders, sessionIdForEvents)
        : undefined;
      const modelChain: ResolvedModelSpec[] = [
        {
          model,
          apiKey,
          baseURL,
          protocol: primaryProtocol,
          // 会话 id 供身份层注入（如 opencode 的 x-opencode-session）
          ...(sessionIdForEvents ? { sessionId: sessionIdForEvents } : {}),
          ...(resolvedCustomHeaders ? { headers: resolvedCustomHeaders } : {}),
        },
        ...resiliencePolicy.fallbacks.map((fb) => ({
          model: fb.model,
          apiKey: fb.apiKey ?? apiKey,
          baseURL: fb.baseURL ?? baseURL,
          protocol: fb.protocol ?? primaryProtocol,
        })),
      ];

      // run_start:守卫(凭证/Key)全部通过,分析真正开始
      telemetry.emit({
        type: "run_start",
        runId,
        sessionId: sessionIdForEvents,
        mode,
        model,
        maxSteps,
        // 注入 authenticate 时透传鉴权上下文（未注入时字段缺省，行为与现状一致）
        ...(auth ? { principal: auth.principal, tenantId } : {}),
      });

      /**
       * 按模型链上的某个 ModelSpec 装配 languageModel（委托 providers/factory 装配）。
       * anthropic 协议叠加 Prompt Caching 滑动断点中间件（openai 走自动前缀缓存不包装）
       */
      const buildLanguageModel = (spec: ResolvedModelSpec): LanguageModel => {
        const base = createConfiguredModel(spec, {
          resiliencePolicy,
          telemetryHooks: {
            onRetry: (info) => {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "PROVIDER_RETRY",
                detail: `第 ${info.attempt} 次重试(${info.errorClass})，等待 ${info.delayMs}ms：${info.reason}`,
              });
            },
            onCircuitBreak: (info) => {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "REPETITION_CIRCUIT",
                detail: `输出重复循环已熔断:连续 ${info.repeats} 行相同,已产出 ${info.totalChars} 字符`,
              });
            },
          },
        });
        // anthropic 协议叠加缓存断点中间件（transformParams 每次调用前改写
        // 最终 prompt——覆盖多步循环中 SDK 流内追加的 responseMessages）
        return withCacheBreakpointWrapper(spec, base);
      };

      const languageModel = buildLanguageModel(modelChain[0]);

      const loadedTools: Record<string, CoreTool> = {};
      /** 平台装载的源摘要（MCP 源；应用自有数据源摘要由应用自行装配） */
      const mcpSummaries: AppSourceSummary[] = [];

      // 装配已启用的 MCP 扩展工具集（平台级数据面，应用无关）
      if (opts.mcp) {
        try {
          const mcpConfigs = await opts.mcp.getServers();
          const allEnabled = (
            Array.isArray(mcpConfigs) ? mcpConfigs : []
          ).filter((s) => s.enabled !== false);
          // 若客户端明确限定了 sources，则按 sources 过滤，否则全量装载已启用的 MCP
          const targetServers = clientSources
            ? allEnabled.filter((s) => (clientSources as string[]).includes(s.id))
            : allEnabled;

          if (targetServers.length > 0) {
            opts.mcp.manager.registerServers(targetServers);

            for (const server of targetServers) {
              try {
                const serverTools = await getCoreToolsFromMcp(
                  opts.mcp.manager,
                  [server]
                );
                const toolNames = Object.keys(serverTools);
                if (toolNames.length > 0) {
                  mergeToolSets(
                    loadedTools,
                    instrumentTools(serverTools, {
                      runId,
                      sessionId: sessionIdForEvents,
                      sourceId: server.id,
                      telemetry,
                      mode,
                    }),
                    server.id
                  );
                  mcpSummaries.push({
                    id: server.id,
                    name: server.name || server.id,
                    kind: "mcp",
                    tools: toolNames,
                  });
                } else {
                  telemetry.emit({
                    type: "warn",
                    runId,
                    sessionId: sessionIdForEvents,
                    code: "MCP_SERVER_LOAD_FAILED",
                    detail: `MCP 服务 [${server.id}] 未发现可用工具或连接失败，降级跳过`,
                  });
                }
              } catch (serverErr) {
                telemetry.emit({
                  type: "warn",
                  runId,
                  sessionId: sessionIdForEvents,
                  code: "MCP_SERVER_LOAD_FAILED",
                  detail: `MCP 服务 [${server.id}] 工具装配失败，降级跳过: ${
                    serverErr instanceof Error
                      ? serverErr.message
                      : String(serverErr)
                  }`,
                });
              }
            }
          }
        } catch (mcpErr) {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "MCP_CONFIG_LOAD_FAILED",
            detail: `MCP 配置加载失败: ${
              mcpErr instanceof Error ? mcpErr.message : String(mcpErr)
            }`,
          });
        }
      }

      // 应用解析上下文（平台向应用开放的请求级信息）
      const appCtx: AppResolutionContext = {
        mode,
        confirm,
        ...(actionPayload ? { actionPayload } : {}),
        sessionId: typeof clientSessionId === "string" && clientSessionId ? clientSessionId : undefined,
        messages,
        userQuery: extractLatestUserQuery(messages),
        enabledSources: Array.isArray(clientSources) ? (clientSources as string[]) : undefined,
        activeSources: mcpSummaries,
        sessions,
        warn: (code, detail) => {
          telemetry.emit({ type: "warn", runId, sessionId: sessionIdForEvents, code, detail });
        },
      };

      // 装配应用自治工具集（数据源工具 / 文件与命令行工具等，全部由应用声明）
      if (opts.resolveAppTools) {
        try {
          const appTools = await opts.resolveAppTools(clientAppId, appCtx);
          if (appTools && Object.keys(appTools).length > 0) {
            mergeToolSets(
              loadedTools,
              instrumentTools(appTools, {
                runId,
                sessionId: sessionIdForEvents,
                sourceId: `app:${clientAppId}`,
                telemetry,
                mode,
              }),
              `app:${clientAppId}`
            );
          }
        } catch (appToolErr) {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "APP_TOOLS_LOAD_FAILED",
            detail: `应用 [${clientAppId}] 自治工具装配失败，降级跳过: ${
              appToolErr instanceof Error ? appToolErr.message : String(appToolErr)
            }`,
          });
        }
      }

      // 会话上下文元数据提前读取:投影锚点（token 锚点/摘要缓存）用;
      // 读取失败静默降级（仅当次启发式，不阻塞分析）
      const sessionCtx =
        sessions && typeof clientSessionId === "string" && clientSessionId
          ? await sessions.getContext(clientSessionId).catch(() => undefined)
          : undefined;

      // 应用自治提示词优先：应用未提供时回退平台中立兜底；
      // 平台注入防御纪律段对所有 prompt 强制生效（已包含时不重复追加）
      const appCustomPrompt = opts.resolveAppPrompt
        ? await opts.resolveAppPrompt(clientAppId, appCtx)
        : undefined;
      const baseSystem = withPlatformGuardrails(
        appCustomPrompt && appCustomPrompt.trim() ? appCustomPrompt : getPlatformBasePrompt()
      );

      // 平台运行环境段（应用无关）：当前时间/时区、宿主 OS、文件工作区相对路径约定。
      // 内容随请求变化（时间），不进 withPlatformGuardrails 幂等 marker 体系；追加在
      // 应用 prompt 之后不破坏应用段确定性。工作区行的信号 = read_file 是否装配
      // （sandbox 能力包恒装配键，纯结构判定、零应用语义）。
      const systemWithEnv = `${baseSystem}${runtimeEnvironmentSection({
        now: new Date(),
        timeZone: resolveHostTimeZone(),
        platform: process.platform,
        hasFileWorkspace: loadedTools.read_file !== undefined,
      })}${clientResume ? resumedRunSection() : ""}`;

      // HITL 挂起消费：上一轮 request_human_input 的待回应请求 → 系统段注入 +
      // 清除会话标记（用户回应已在消息流里；此刻清除防陈旧复用，同 pendingPlan 纪律）
      const pendingHuman = sessionCtx?.pendingHumanInput;
      if (pendingHuman) {
        if (sessions && typeof clientSessionId === "string" && clientSessionId) {
          void sessions
            .updateContext(clientSessionId, { pendingHumanInput: null })
            .catch(() => {});
        }
      }
      const systemFinal = `${systemWithEnv}${
        pendingHuman
          ? humanInputPendingSection({
              purpose: pendingHuman.purpose,
              instruction: pendingHuman.instruction,
              askedAt: pendingHuman.askedAt,
            })
          : ""
      }`;

      // 断点续跑标记（宿主读写）：非正常终态（预算熔断/步数截断/中止/流失败）
      // 写入 resumable；正常终态写 null 清除——与会话 lastPromptTokens 同一守卫。
      const RESUMABLE_TERMINATIONS = new Set([
        "budget_exhausted",
        "step_limit_reached",
        "aborted",
        "mid_stream_failure",
      ]);
      const persistResumable = (termination: string, status: string): void => {
        if (!sessions || typeof clientSessionId !== "string" || !clientSessionId) return;
        const resumable =
          RESUMABLE_TERMINATIONS.has(termination) && status !== "completed"
            ? { runId, reason: termination, at: new Date().toISOString() }
            : null;
        void sessions.updateContext(clientSessionId, { resumable }).catch(() => {});
      };

      // ========== 上下文治理（投影式压缩，设计见 context.ts） ==========
      // sessionCtx 已在上方提前读取(投影锚点)
      /**
       * 按当前模型解析上下文窗口并重算投影预算。WS-9 控制者裁决：客户端 contextWindow
       * hint 仅对主模型生效；fallback 模型只用查表值（hint 传 undefined），
       * 切换时在模型链循环内对本模型重解析并重算投影。
       */
      const projectForModel = async (
        modelName: string,
        hint: unknown,
        summaryModel: LanguageModel
      ): Promise<{ system: string; messages: CoreMessage[] }> => {
        const contextWindow = resolveContextWindow(modelName, hint, modelCatalog);
        const budget = computeBudget(contextWindow, maxOutputTokens);
        const projection = projectMessages({
          messages: messages as CoreMessage[],
          budget,
          anchorTokens: sessionCtx?.lastPromptTokens,
          systemTokens: estimateTextTokens(systemFinal),
          tokenizer: await resolveRequestTokenizer(
            opts.tokenizer,
            model,
            opts.tokenizerConfigPath ??
              `${process.cwd()}/config/model-tokenizer.json`
          ),
        });

        let systemOut = systemFinal;
        let messagesOut = projection.messages;
        if (projection.summarizeUpToIndex >= 0) {
          const covered = projection.messages.slice(
            0,
            projection.summarizeUpToIndex + 1
          );
          const lastCovered = covered[covered.length - 1] as
            | { id?: unknown }
            | undefined;
          // 游标优先用消息 id；CoreMessage 无 id 时退化为下标标记（单调递增语义）
          const marker =
            typeof lastCovered?.id === "string"
              ? (lastCovered.id as string)
              : `index:${projection.summarizeUpToIndex}`;
          let summary =
            sessionCtx?.summaryUptoMessageId === marker
              ? sessionCtx.summary
              : undefined;
          if (!summary) {
            try {
              const generated = await generateText({
                model: summaryModel,
                maxTokens: SUMMARY_MAX_TOKENS,
                temperature: 0,
                messages: [
                  {
                    role: "user",
                    content: buildSummaryPrompt({
                      covered,
                      previousSummary: sessionCtx?.summary,
                    }),
                  },
                ],
              });
              summary = generated.text.trim();
              if (summary && sessions && typeof clientSessionId === "string") {
                await sessions
                  .updateContext(clientSessionId, {
                    summary,
                    summaryUptoMessageId: marker,
                  })
                  .catch(() => {});
              }
            } catch (err) {
              // 摘要失败不阻塞分析：退化为 pruning 投影（模型端溢出由压缩恢复语义兜底）
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "SUMMARY_FAILED",
                detail: err instanceof Error ? err.message : String(err),
              });
            }
          }
          if (summary) {
            systemOut = `${systemFinal}\n\n## 此前会话摘要\n${summary}`;
            messagesOut = trimAfterSummaryCut(
              projection.messages.slice(projection.summarizeUpToIndex + 1)
            );
          }
        }
        if (projection.pruned || projection.summarizeUpToIndex >= 0) {
          telemetry.emit({
            type: "context_projection",
            runId,
            sessionId: sessionIdForEvents,
            estimated: projection.estimatedPromptTokens,
            triggerAt: budget.triggerAt,
            pruned: projection.prunedCount,
            summarized: projection.summarizeUpToIndex >= 0,
          });
        }
        return { system: systemOut, messages: messagesOut };
      };

      const primaryProjection = await projectForModel(
        model,
        clientContextWindow,
        languageModel
      );
      const system = primaryProjection.system;
      const projectedMessages = primaryProjection.messages;

      // 使用现代 createDataStreamResponse 管理流生命周期，避免旧 StreamData 15秒悬挂超时警告与异常中止泄漏
      const runStartTs = Date.now();
      let stepIndex = 0;
      let prevStepTs = runStartTs;
      let lastStepPromptTokens: number | undefined;
      let lastStepFinishReason: string | undefined;
      let explicitFinishDetails: { status: string; summary?: string } | undefined;
      /** 最后一步的模型文本(onTaskFinish 钩子据此提取编排状态) */
      let lastStepText: string | undefined;
      // 交付物证据:跨步骤累计（证据标记命中或实质性文本产出）
      let hasArtifactEvidence = false;
      // plan 档允许的产物标记是否出现（用于模式—产物一致性遥测）
      let hasPlanModeMarker = false;
      let totalTextChars = 0;
      // 任务级中止控制器:abortTask(用户停止/看门狗超时)经 hub 触发后传导进
      // streamText 并以 error 语义终止订阅;预算熔断走独立 controller——只取消
      // provider 生成,流自然收尾(客户端已收到 task_finish,订阅不得 error)
      const taskAbortController = new AbortController();
      const budgetAbortController = new AbortController();
      // WS-3 累计 token 计量(prompt+completion 总和):启用预算时超限立即终态+中止;
      // 未配置预算(缺省)只计量不熔断
      let totalTokens = 0;
      let budgetExceeded = false;
      // 参数死锁熔断的签名失败计数（per-task 生命周期，跨模型链 fallback 重试存活）
      const deadlockState = createToolDeadlockState();
      // 缓存命中 token 累计（anthropic cacheRead / openai cached，per-task 生命周期）
      let totalCachedPromptTokens = 0;

      const rawResponse = createDataStreamResponse({
        execute: async (dataStream) => {
          // 平台通用流式心跳保活（Keep-Alive SSE）：每 15 秒向流中下发一条心跳分块，
          // 确保模型长思考或工具长耗时执行期间 TCP 管道与 HTTP 代理始终活跃，彻底防御 Socket 空闲断开
          const keepAliveTimer = setInterval(() => {
            try {
              dataStream.writeData({ type: "keep_alive", ts: Date.now() });
            } catch {
              // 流若已关闭，忽略写入异常
            }
          }, 15000);

          try {
          // 双重终态机制：显式终态工具 finish_task（基于 @ginkgolab/harness-core 终态契约）
          const finishTaskTool = createTerminationTool({
            toolName: "finish_task",
            description: deliverable.toolDescription,
            assertion: () => {
              // 服务端不变量: 校验任务是否有实质性产出证据
              // 产出形式包含：交付物证据标记命中（应用契约声明）、或实质性文本内容。
              // 唯有两者皆无（模型未输出任何实质内容却宣告完成）时，才予以拒绝，避免空跑兜底。
              const hasOutputEvidence = hasArtifactEvidence || totalTextChars > 0;
              return {
                passed: hasOutputEvidence,
                rejectReason: deliverable.rejectReason,
              };
            },
            onSignalRejected: () => {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "FINV_GATE_REJECTED",
                detail: `finish_task(completed) 被拒:无任何实质性产出证据`,
              });
            },
            onSignalAccepted: (sig) => {
              explicitFinishDetails = {
                status: sig.status,
                summary: sig.deliverableSummary,
              };
              dataStream.writeData({
                type: "task_finish",
                termination: "explicit",
                status: sig.status,
                summary: sig.deliverableSummary ?? "",
                resumable: false,
              });
            },
            resolveMessage: () => {
              return hasArtifactEvidence
                ? deliverable.wrapUpWithArtifact
                : deliverable.wrapUpPlainText;
            },
          });

          // HITL 任务中挂起（平台级，full 档装配；plan 档模型本就以文本提问）：
          // 模型发起 request_human_input → 挂起态持久化到会话通道（循 pendingPlan
          // 先例）+ 时间线注解并行下发（宿主卡片渲染数据）；用户回应后的下一 run
          // 注入 Pending Human Input 系统段并清除标记——从对话流自然恢复。
          const requestHumanInputTool = zodTool({
            description:
              "任务执行中需要用户补充信息/凭证/二次确认时，发起人工输入请求。发起后本轮任务暂停：" +
              "请求以卡片形式呈现在时间线，用户在对话中直接回应即可继续。用户表示取消或无法提供时，" +
              "下一轮调用 finish_task(status: insufficient_data) 如实收尾，不要虚构缺失信息。" +
              "非必要不滥用——能自行推进的部分先推进完再问。",
            parameters: z.object({
              purpose: z
                .enum(["question", "credentials", "confirmation", "external_action"])
                .describe("请求类别：提问 / 凭证 / 二次确认 / 需用户线下操作"),
              instruction: z.string().min(1).describe("给用户的具体指引（需要什么、如何提供）"),
            }),
            execute: async ({ purpose, instruction }) => {
              const id = randomUUID();
              const askedAt = new Date().toISOString();
              // 持久化通道优先（流可能已随客户端断开而关闭——会话标记是可靠面）
              if (sessions && typeof clientSessionId === "string" && clientSessionId) {
                await sessions.updateContext(clientSessionId, {
                  pendingHumanInput: { id, purpose, instruction, askedAt },
                });
              }
              const payload = { type: "human_input_requested", id, purpose, instruction, askedAt };
              try {
                dataStream.writeData(payload);
                dataStream.writeMessageAnnotation(payload);
              } catch {
                // 流已关闭：跳过时间线下发，持久化标记仍保证下一 run 消费
              }
              telemetry.emit({
                type: "hitl_request",
                runId,
                sessionId: sessionIdForEvents,
                purpose,
              });
              return {
                success: true,
                pending: true,
                id,
                message:
                  "已向用户发起人工输入请求，本轮任务暂停。用户回应后将自动继续；" +
                  "若用户取消或无法提供，下一轮请调用 finish_task(status: insufficient_data) 如实收尾。",
              };
            },
          });

          // WS-9 模型链循环：主模型 fetch 层重试用尽后按序切换 fallback ModelSpec 重发整个
          // streamText。诚实重试边界——仅当未产出任何 content 分块才允许切换（客户端已见
          // 部分内容，重跑会重复输出）；此类失败发 MID_STREAM_FAILURE 遥测后按 onError 报错。
          let chainIndex = 0;
          let attemptSystem = system;
          let attemptMessages = projectedMessages;

          for (;;) {
            const spec = modelChain[chainIndex];
            let emittedContent = false;
            try {
              const result = streamText({
                // 主模型复用上方为摘要生成装配的 languageModel(同一 ModelSpec),
                // fallback 模型才现场装配
                model:
                  chainIndex === 0
                    ? languageModel
                    : buildLanguageModel(spec),
                system: attemptSystem,
                // 投影后的消息（存储层历史不动；无治理需求时与入参一致）
                messages: attemptMessages,
                ...(temperature !== undefined ? { temperature } : {}),
                // 推理参数按当前链路协议选用（fallback 可能切换协议，须随 spec 走）：
                // - openai 兼容端点：reasoningEffort（o1/o3/R1 等的思考力度）
                // - anthropic 端点：Extended Thinking 物理级思考预算（budget_tokens）
                providerOptions:
                  spec.protocol === "anthropic"
                    ? anthropicProviderOptions
                    : openaiProviderOptions,
                // AI SDK v1 参数名为 maxTokens（透传 max_tokens；Anthropic 端点必填，
                // 且开启 thinking 时必须严格大于 budget_tokens，anthropic 分支已按需抬升）
                maxTokens: spec.protocol === "anthropic" ? anthropicMaxTokens : maxOutputTokens,
                // 任务中止信号:任一来源(硬停止/预算熔断)取消 provider 生成
                abortSignal: anySignal([
                  taskAbortController.signal,
                  budgetAbortController.signal,
                ]),
                tools: {
                  // 参数死锁熔断守卫：同参连续失败的工具调用第 3 次起不再真实执行
                  // （finish_task/兜底反馈工具不包——终态工具有自己的拒绝语义）
                  ...withDeadlockGuard(loadedTools, deadlockState, {
                    onFuse: ({ toolName, failureCount }) => {
                      telemetry.emit({
                        type: "warn",
                        runId,
                        sessionId: sessionIdForEvents,
                        code: "TOOL_DEADLOCK_FUSED",
                        detail: `工具 ${toolName} 同参失败 ${failureCount} 次，已熔断拦截重复调用`,
                      });
                    },
                  }),
                  finish_task: finishTaskTool,
                  // HITL 任务中挂起（plan 档不装配：规划期模型本就以文本提问）
                  ...(mode !== "plan"
                    ? { request_human_input: requestHumanInputTool }
                    : {}),
                  // 坏工具调用兜底：experimental_repairToolCall 的重定向目标
                  [TOOL_CALL_FEEDBACK_NAME]: toolCallFeedbackTool,
                } as Record<string, CoreTool>,
                // 兜底工具对模型隐藏（activeTools 只过滤模型可见列表，repair
                // 重定向后的执行走完整 tools 表不受影响）——防止模型主动调用
                // 或模仿其命名
                experimental_activeTools: [
                  ...Object.keys(loadedTools),
                  "finish_task",
                  ...(mode !== "plan" ? ["request_human_input"] : []),
                ],
                maxSteps,
                // 坏工具调用（参数校验失败/工具名不存在）不终结流：重定向到兜底
                // 反馈工具，错误+目标工具 schema 以 tool result 反馈给模型自我纠正
                experimental_repairToolCall: async (options) => {
                  const repaired = await repairToolCallToFeedback({
                    toolCall: options.toolCall,
                    error: options.error,
                    parameterSchema: options.parameterSchema,
                  });
                  if (repaired) {
                    // 坏调用根因可诊断：模型原始输出与校验失败原因全量落遥测
                    let detail = "";
                    try {
                      const parsed = JSON.parse(repaired.args) as {
                        reason?: string;
                        argsText?: string;
                      };
                      detail = `${parsed.reason ?? ""} | 原始args=${parsed.argsText ?? ""}`;
                    } catch {
                      detail = repaired.args;
                    }
                    telemetry.emit({
                      type: "warn",
                      runId,
                      sessionId: sessionIdForEvents,
                      code: "TOOL_CALL_REPAIRED",
                      detail,
                    });
                  }
                  return repaired;
                },
                // 韧性边界标记：text/reasoning/tool-call 任一分块落地即置位——
                // 这些分块都会写进客户端流（客户端可见即视为已产出）；tool-call 不置位
                // 的话，工具已执行后重发 streamText 会重复执行数据源查询（副作用）
                onChunk: ({ chunk }) => {
                  if (
                    chunk.type === "text-delta" ||
                    chunk.type === "reasoning" ||
                    chunk.type === "tool-call" ||
                    chunk.type === "tool-call-streaming-start" ||
                    chunk.type === "tool-call-delta" ||
                    (chunk.type as string) === "tool-result"
                  ) {
                    emittedContent = true;
                  }
                },
                onStepFinish({ text, toolCalls, finishReason, usage, providerMetadata }) {
                  stepIndex++;
                  if (typeof text === "string" && text.length > 0) {
                    lastStepText = text;
                    totalTextChars += text.trim().length;
                    // 交付物证据跨步骤累计(报告与交付物可能分步输出)
                    if (deliverable.evidenceMarkers.some((m) => text.includes(m))) {
                      hasArtifactEvidence = true;
                    }
                    if (deliverable.planModeMarkers.some((m) => text.includes(m))) {
                      hasPlanModeMarker = true;
                    }
                  }
                  lastStepFinishReason = finishReason;
                  const stepDurationMs = Date.now() - prevStepTs;
                  prevStepTs = Date.now();
                  // 缓存用量提取（anthropic: cacheReadInputTokens / openai: cachedPromptTokens，
                  // 均经 providerMetadata 透传；字段可能为 null，按 number 防御）
                  const stepCachedPromptTokens = extractCachedPromptTokens(providerMetadata);
                  if (stepCachedPromptTokens !== undefined) {
                    totalCachedPromptTokens += stepCachedPromptTokens;
                  }
                  telemetry.emit({
                    type: "step_finish",
                    runId,
                    sessionId: sessionIdForEvents,
                    step: stepIndex,
                    finishReason: finishReason ?? "unknown",
                    toolCalls: (toolCalls ?? []).map((c) => c.toolName),
                    promptTokens:
                      typeof usage?.promptTokens === "number" ? usage.promptTokens : undefined,
                    cachedPromptTokens: stepCachedPromptTokens,
                    durationMs: stepDurationMs,
                  });
                  if (usage && typeof usage.promptTokens === "number" && Number.isFinite(usage.promptTokens)) {
                    lastStepPromptTokens = usage.promptTokens;
                    // 单步完成后即时向下发送最新单步 token 用量（实时平滑刷新）
                    dataStream.writeData({
                      type: "context_usage",
                      promptTokens: usage.promptTokens,
                      ...(stepCachedPromptTokens !== undefined
                        ? { cachedPromptTokens: stepCachedPromptTokens }
                        : {}),
                    });
                  }
                  // 累计预算熔断(仅在显式配置预算时启用):超限写终态并中止 provider
                  // (客户端按既有 status=truncated 渲染)
                  if (usage) {
                    const p =
                      typeof usage.promptTokens === "number" && Number.isFinite(usage.promptTokens)
                        ? usage.promptTokens
                        : 0;
                    const c =
                      typeof usage.completionTokens === "number" && Number.isFinite(usage.completionTokens)
                        ? usage.completionTokens
                        : 0;
                    totalTokens += p + c;
                    if (taskTokenBudget !== null && !budgetExceeded && totalTokens > taskTokenBudget) {
                      budgetExceeded = true;
                      dataStream.writeData({
                        type: "task_finish",
                        termination: "budget_exhausted",
                        status: "truncated",
                        resumable: true,
                      });
                      // 仅取消 provider(独立 controller),不触发 hub 的 error 语义——
                      // 流随后自然关闭,订阅者正常收到已写入的终态分块
                      budgetAbortController.abort();
                      telemetry.emit({
                        type: "warn",
                        runId,
                        sessionId: sessionIdForEvents,
                        code: "BUDGET_EXHAUSTED",
                        detail: `累计 ${totalTokens} tokens 超预算 ${taskTokenBudget},已中止任务`,
                      });
                    }
                  }
                },
                // token 锚点回写与流式用量下发：
                // 关键修复：必须使用最后一步实际发往 LLM 的单步 promptTokens，不能使用 AI SDK 多步工具调用的累加值
                onFinish({ usage }) {
                  const actualPromptTokens = lastStepPromptTokens ?? usage?.promptTokens;
                  if (typeof actualPromptTokens === "number" && Number.isFinite(actualPromptTokens)) {
                    dataStream.writeData({
                      type: "context_usage",
                      promptTokens: actualPromptTokens,
                      ...(totalCachedPromptTokens > 0
                        ? { cachedPromptTokens: totalCachedPromptTokens }
                        : {}),
                    });
                  }

                  // 双重终态判定：若未被显式 finish_task 捕获，则评估预算熔断/自然停止/截断兜底
                  let termination: string;
                  let status: string;
                  if (!explicitFinishDetails) {
                    if (budgetExceeded) {
                      // 预算终态已在 onStepFinish 写入,此处仅对齐遥测口径,不重复下发
                      termination = "budget_exhausted";
                      status = "truncated";
                    } else if (lastStepFinishReason === "stop" || lastStepFinishReason === undefined) {
                      termination = "natural";
                      status = "completed";
                    } else if (lastStepFinishReason === "length") {
                      termination = "step_limit_reached";
                      status = "truncated";
                    } else if (lastStepFinishReason === "tool-calls") {
                      // 关键修复：模型在最后一步声明调用工具，但流已终结（说明达到 maxSteps 步数上限或工具未能执行）
                      // 属于异常截断，诚实对齐为 step_limit_reached / truncated，绝不粉饰为 completed
                      termination = "step_limit_reached";
                      status = "truncated";
                      telemetry.emit({
                        type: "warn",
                        runId,
                        sessionId: sessionIdForEvents,
                        code: "EMPTY_OR_UNEXECUTED_TOOL_CALLS",
                        detail: `最后一步 finishReason 为 tool-calls 但流已终结，判定为步数上限到达或未执行工具截断`,
                      });
                    } else {
                      termination = lastStepFinishReason ?? "unknown";
                      status = "completed";
                    }
                    if (!budgetExceeded) {
                      dataStream.writeData({
                        type: "task_finish",
                        termination,
                        status,
                        resumable: RESUMABLE_TERMINATIONS.has(termination),
                      });
                    }
                  } else {
                    termination = "explicit";
                    status = explicitFinishDetails.status;
                  }
                  persistResumable(termination, status);
                  const runDurationMs = Date.now() - runStartTs;
                  telemetry.emit({
                    type: "task_finish",
                    runId,
                    sessionId: sessionIdForEvents,
                    termination,
                    status,
                    totalPromptTokens:
                      typeof usage?.promptTokens === "number" ? usage.promptTokens : undefined,
                    totalCompletionTokens:
                      typeof usage?.completionTokens === "number" ? usage.completionTokens : undefined,
                    durationMs: runDurationMs,
                  });

                  // WS-11 成本计算与显式化下发（AI SDK 消息注解 + 流式数据双写）：
                  // 客户端可在消息底部显示耗时、tokens 以及精确美元消耗
                  const recordedPrompt =
                    typeof usage?.promptTokens === "number" ? usage.promptTokens : 0;
                  const recordedCompletion =
                    typeof usage?.completionTokens === "number" ? usage.completionTokens : 0;
                  const totalRecordedTokens = recordedPrompt + recordedCompletion;
                  const pricing = pricingTable?.priceFor(model);
                  const costUsd = pricing
                    ? computeCostUsd(pricing, recordedPrompt, recordedCompletion, {
                        // 缓存命中按 cacheRead 折价计费（缺 pricing 表时仍只记量）
                        cachedPromptTokens:
                          totalCachedPromptTokens > 0 ? totalCachedPromptTokens : undefined,
                      })
                    : undefined;

                  const finopsPayload = {
                    type: "finops_cost",
                    model,
                    promptTokens: recordedPrompt,
                    completionTokens: recordedCompletion,
                    totalTokens: totalRecordedTokens,
                    durationMs: runDurationMs,
                    ...(typeof costUsd === "number" ? { costUsd } : {}),
                  };
                  dataStream.writeData(finopsPayload);
                  dataStream.writeMessageAnnotation(finopsPayload);

                  // fire-and-forget，台账失败不阻塞主链路。
                  if (costLedger) {
                    void costLedger
                      .record({
                        runId,
                        tenantId,
                        sessionId: sessionIdForEvents,
                        model,
                        promptTokens: recordedPrompt,
                        completionTokens: recordedCompletion,
                        ...(totalCachedPromptTokens > 0
                          ? { cachedPromptTokens: totalCachedPromptTokens }
                          : {}),
                        ...(costUsd !== undefined ? { costUsd } : {}),
                        finishedAt: Date.now(),
                      })
                      .catch(() => {});
                  }

                  // 模式—产物一致性：plan 轮产出了交付物却没有 plan 档允许的标记
                  // （典型：规划轮直接吐完整看板）。不裁剪输出，只留痕。
                  if (mode === "plan" && hasArtifactEvidence && !hasPlanModeMarker) {
                    telemetry.emit({
                      type: "warn",
                      runId,
                      sessionId: sessionIdForEvents,
                      code: "PLAN_MODE_DELIVERABLE_VIOLATION",
                      detail: `app=${clientAppId} markers=${deliverable.evidenceMarkers.join(",")}`,
                    });
                  }

                  // 应用收尾钩子（fire-and-forget）：登记编排状态（如 plan 阶段提取规划）
                  if (opts.onTaskFinish) {
                    void Promise.resolve(
                      opts.onTaskFinish({
                        appId: clientAppId,
                        sessionId:
                          typeof clientSessionId === "string" && clientSessionId
                            ? clientSessionId
                            : undefined,
                        mode,
                        confirm,
                        finalText: lastStepText,
                        sessions,
                      })
                    ).catch(() => {});
                  }

                  if (
                    sessions &&
                    typeof clientSessionId === "string" &&
                    clientSessionId &&
                    actualPromptTokens
                  ) {
                    void sessions
                      .updateContext(clientSessionId, {
                        lastPromptTokens: actualPromptTokens,
                      })
                      .catch(() => {});
                  }
                },
              });

              // 消费「会抛错」的流：mergeIntoDataStream 在真实 SDK 下永不 reject——
              // 其内部 merge() 把 provider 失败吞成 data stream error part，fallback
              // 决策必须建立在真实抛错的迭代上。字节输出与 mergeIntoDataStream 等价
              // （同一 toDataStreamInternal 管线），错误则抛给下方 catch 做分类。
              const reader = result
                .toDataStream({
                  sendReasoning: true,
                  // ai@4 缺省把流内 provider 失败脱敏为 "An error occurred."
                  // （toDataStreamInternal 的 getErrorMessage 缺省值）——真实原因既
                  // 不落遥测也无法向用户解释，这里还原原始错误消息
                  getErrorMessage: (err: unknown) =>
                    err instanceof Error ? err.message : String(err),
                })
                .getReader();
              const decoder = new TextDecoder();
              // toDataStream 产出的是规范化 data stream 分块串（0:/2:/3:/d: 前缀）
              type DataStreamChunk = Parameters<typeof dataStream.write>[0];
              try {
                // provider 失败在本管线有两副面孔，都要变成真实抛错才能进入下方
                // catch 的分类/fallback/遥测：
                // 1. reader.read() 直接 reject（传输层中断等少数路径）；
                // 2. toDataStreamInternal 把 fullStream 的 error chunk 吞成 3: 错误
                //    分块继续下发（真实 SDK 的常态，含用户停止的 AbortError）——
                //    下行按行检测 3: 前缀并抛出。
                // 分块以 \n 结尾，但 read 的字节边界未必对齐分块边界：先拼行缓冲，
                // 完整行才判定前缀，残段滚入下一轮（流尾 flush）。
                let fragment = "";
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  fragment += decoder.decode(value, { stream: true });
                  const lines = fragment.split("\n");
                  fragment = lines.pop() ?? "";
                  for (const line of lines) {
                    if (line.startsWith("3:")) {
                      throw new Error(parseErrorChunk(line));
                    }
                    if (line) {
                      dataStream.write(`${line}\n` as DataStreamChunk);
                    }
                  }
                }
                const tail = fragment + decoder.decode();
                if (tail) dataStream.write(tail as DataStreamChunk);
              } finally {
                reader.releaseLock();
              }
              return;
            } catch (err) {
              // 用户停止/预算熔断触发的流错误走白名单：保持既有「流自然收尾 + onError
              // 路径」语义（错误分块 + STREAM_ERROR 遥测），不得 fallback 或误报
              // MID_STREAM_FAILURE
              if (
                taskAbortController.signal.aborted ||
                budgetAbortController.signal.aborted
              ) {
                throw err;
              }
              const errorClass = classifyProviderError(err);
              // 切换前提:未产出任何 content 分块,且链上还有 fallback,且错误类别允许
              // (context_overflow 不重试但可换更大窗模型;rate_limit/server/network 用尽重试后切换)
              const canSwitch =
                !emittedContent &&
                chainIndex < modelChain.length - 1 &&
                (errorClass === "context_overflow" ||
                  isRetriableErrorClass(errorClass));
              if (!canSwitch) {
                if (emittedContent) {
                  telemetry.emit({
                    type: "warn",
                    runId,
                    sessionId: sessionIdForEvents,
                    code: "MID_STREAM_FAILURE",
                    detail: `首分块后失败(${errorClass}),不做透明重跑: ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  });
                  throw err;
                }
                const rawErrMsg = err instanceof Error ? err.message : String(err);
                telemetry.emit({
                  type: "error",
                  runId,
                  sessionId: sessionIdForEvents,
                  code: "PROVIDER_CALL_FAILED",
                  detail: `模型 [${spec.model}] 调用失败: ${rawErrMsg}`,
                });
                const friendlyMsg = `⚠️ **大模型服务响应异常**\n\n- **所用模型**：\`${spec.model}\`\n- **异常详情**：\`${rawErrMsg}\`\n\n> **排查建议**：\n> 1. 请点击右上角「设置」进入「模型配置」，检查所填写的 **模型名称**（如 \`${spec.model}\` 是否支持）、**API Key** 和 **Base URL**；\n> 2. 若使用 DeepSeek 官方服务，常用模型名为 \`deepseek-chat\` 或 \`deepseek-reasoner\`；\n> 3. 检查网络、代理或中转平台额度是否充足。修改配置后，您可以直接在下方继续提问。`;
                dataStream.write(`0:${JSON.stringify(friendlyMsg)}\n`);
                dataStream.write(`d:{"finishReason":"stop","usage":{"promptTokens":0,"completionTokens":0}}\n`);
                return;
              }
              const next = modelChain[chainIndex + 1];
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "MODEL_FALLBACK",
                detail: `${spec.model} 失败(${errorClass}),切换 fallback 模型 ${next.model}`,
              });
              // 向客户端声明切换:客户端可据此解释后续输出的模型来源变化（流式下发 + 注解持久化）
              const fallbackPayload = {
                type: "model_fallback",
                from: spec.model,
                to: next.model,
                reason: errorClass,
              };
              dataStream.writeData(fallbackPayload);
              dataStream.writeMessageAnnotation(fallbackPayload);
              chainIndex++;
              // 控制者裁决:fallback 模型重解析上下文窗口(客户端 hint 仅主模型生效,
              // 这里传 undefined 只用查表值),并用重解析结果重算投影预算
              const nextProjection = await projectForModel(
                next.model,
                undefined,
                buildLanguageModel(next)
              );
              attemptSystem = nextProjection.system;
              attemptMessages = nextProjection.messages;
            }
          }
          } finally {
            clearInterval(keepAliveTimer);
          }
        },
        onError: (err: unknown) => {
          // 用户停止/中止类流错误：onFinish 不再触发，resumable 标记在此持久化
          // （预算/步数类终态已由 onFinish persistResumable 覆盖，此处去重无害——
          // 同值增量合并）
          if (
            taskAbortController.signal.aborted ||
            budgetAbortController.signal.aborted
          ) {
            persistResumable("aborted", "truncated");
          }
          telemetry.emit({
            type: "error",
            runId,
            sessionId: sessionIdForEvents,
            code: "STREAM_ERROR",
            detail: err instanceof Error ? err.message : String(err),
          });
          return err instanceof Error ? err.message : String(err);
        },
      });

      if (clientSessionId) {
        return await streamHub.registerAndConsume(clientSessionId, rawResponse, {
          runId,
          abortController: taskAbortController,
          tenantId,
        });
      }
      return rawResponse;
    } catch (err: unknown) {
      telemetry.emit({
        type: "error",
        runId,
        code: "HANDLER_ERROR",
        detail: err instanceof Error ? err.message : String(err),
      });
      const errorMessage = err instanceof Error ? err.message : "Unknown error";
      return new Response(
        `3:${JSON.stringify(errorMessage)}\n`,
        {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "x-vercel-ai-data-stream": "v1",
          },
        }
      );
    }
  };

  POST.isSessionRunning = (sessionId: string, tenantId?: string) =>
    streamHub.hasRunningTask(sessionId, tenantId);
  POST.abortSession = (sessionId: string, tenantId?: string) =>
    streamHub.abortTask(sessionId, "user", tenantId);
  POST.streamHub = streamHub;
  // WS-11 应用层出口：GET /api/usage 经此读取台账（未启用时为 undefined）
  POST.costLedger = costLedger;

  return POST;
}

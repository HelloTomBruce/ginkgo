import type { LlmMessage, LlmTool } from "./ai";
import type {
  AppDeliverableContract,
  AppSessionContextUpdateResult,
  AppTaskFinishEvent,
  AppToolApprovalRule,
  InteractionReply,
  TurnMode,
} from "@ginkgolab/app-sdk";

/** 交互卡回复类型再导出（turnAssembly/handler 消费面，单一来源 app-sdk） */
export type { InteractionReply };
import {
  type CostLedger,
  type MCPClientManager,
  type MCPServerConfig,
  type ModelCatalog,
  type ModelPricingTable,
  type QuotaPolicy,
  type ResiliencePolicy,
  SessionStreamHub,
  type TaskStore,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import type { NormalizedTurn } from "./turnMode";

/** 会话上下文元数据（投影式压缩的锚点与摘要缓存；与应用层会话存储同构） */
export interface SessionContextMeta {
  lastPromptTokens?: number;
  summary?: string;
  summaryUptoMessageId?: string;
  /**
   * 应用编排待执行状态（应用经 sessions 通道读写：如规划确认后待执行的
   * 方法/步骤标识；消费方负责消费后清空，防陈旧状态被复用）。
   */
  pendingPlan?: { methodIds: string[] } & Record<string, unknown> | null;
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
  /**
   * 交互卡挂起标记（InteractionSpec，docs/interaction-spec-plan.md）：
   * request_human_input（controls 形态）写入；用户经交互卡回复（interactionReply
   * 按 id 配对，TASK-170）或自由文本兜底后的下一 run 消费并清除。
   * 旧 pendingHumanInput 保留只读兼容（归一化为单 collect 控件消费）。
   */
  pendingInteraction?: {
    id: string;
    title: string;
    kind: "collect" | "confirm";
    controls: unknown[];
    askedAt: string;
  } | null;
  /**
   * 工具审批挂起标记（A1，llm 读写；详设 security-track-a-plan.md §1.4④）：
   * 工具命中审批规则后写入（挂起不执行）；用户在审批卡显式裁决后的下一 run
   * 消费并清除。与 pendingHumanInput 的语义差异：必须有显式裁决（toolApprovalDecision）
   * 才消费——用户直接打字回复时保留 pending 并注入等待段。
   * 持久化只存**签名与截断预览**（评审 C2：全量 args 会顶爆会话 context 64KB
   * 预算且 413 verdict 曾被吞 → 批准死循环；签名在挂起时对全量 args 计算）。
   */
  pendingToolApproval?: {
    id: string;
    toolName: string;
    /** 挂起时对全量 args 计算的同参签名（批准重发白名单的比对基准） */
    argsSignature: string;
    /** 截断的 args 预览（stableStringify 串，卡片展示用；≤2KB） */
    argsPreview?: string;
    ruleId?: string;
    riskLevel?: string;
    askedAt: string;
  } | null;
  [key: string]: unknown;
}

/**
 * updateContext 结果 verdict（TASK-124 C0-B 失败语义）：唯一声明在 app-sdk
 * （AppSessionContextUpdateResult，L0 契约唯一事实来源），本层只做别名导出。
 * 此前适配器吞掉宿主校验 verdict（400/413/404 被当成功）——「静默丢键」的机制
 * 入口（T0.4 F7）。宿主适配器现返回本结构，观测在组合根单点收口（组合根检查
 * verdict 落结构化遥测）；fire-and-forget 调用方不消费返回值即零破坏。
 */
export type SessionContextUpdateResult = AppSessionContextUpdateResult;

/**
 * 会话上下文存取（可选注入）：缺省时上下文治理退化为「仅当次启发式估算」
 * （无跨轮锚点、无摘要缓存；pruning 仍生效）。
 */
export interface SessionContextStore {
  getContext(sessionId: string): Promise<SessionContextMeta | undefined>;
  /**
   * 增量合并语义（只更新 patch 中出现的字段）。
   * 返回 verdict：实现方应回报写入是否真正落盘（C0-B）；调用方可安全忽略
   * 返回值（Promise<Result | void> 对既有 void 实现双向兼容）。
   */
  updateContext(
    sessionId: string,
    patch: SessionContextMeta
  ): Promise<SessionContextUpdateResult | void>;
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
  /**
   * 服务清单取数（A3 起携带 appId：宿主在闭包内做工具面门控——
   * 未声明/未授权 `mcp.tools` 的应用返回 []，llm 层零感知保持领域中立）。
   */
  getServers: (appId: string) => Promise<MCPServerConfig[]> | MCPServerConfig[];
}

/** 平台装载的源摘要（结构兼容 datasources 包的 ActiveSourceSummary） */
export interface AppSourceSummary {
  id: string;
  name: string;
  kind?: string;
  dbType?: string;
  tools: string[];
  /**
   * MCP 服务端 initialize 握手返回的使用说明（协议 instructions 字段，有则注入
   * 系统提示的「MCP 服务使用说明」段；服务端作者面向模型写的使用约定，
   * 注入时按字数上限截断）。非 MCP 源无此字段。
   */
  instructions?: string;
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
  /** 界面语言（BCP-47，可选透传，docs/i18n-plan.md §5） */
  locale?: string;
  /** AI 输出语言覆盖（可选；携带时优先于 locale） */
  outputLocale?: string;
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
  /**
   * 来源 C（会话态合议，F6.7 预留位，可选注入）：宿主权威轮次档位解析器。
   * 输入 = 请求归一后的轮次 + 会话 id；返回会话侧权威档位（无会话记录 / 字段
   * 缺省 / 读取失败 → undefined，即无意见）。合议方向在 llm 层收口
   * （mergeAuthoritativeTurn，elevate-only）：返回值至多把 plan 请求提升为
   * build，永不降档。未注入时行为与未引入本接缝前逐位一致。
   * 领域中立：签名只见中性「权威档位」，具体存储字段（会话档位）的解释权
   * 在宿主实现，llm 不感知任何字段名。
   */
  resolveAuthoritativeTurn?: (input: {
    sessionId: string;
    request: NormalizedTurn;
  }) => Promise<NormalizedTurn | undefined>;
  /**
   * 工具面审批规则取数（可选注入；A1 工具审批门数据源，详设
   * docs/security-track-a-plan.md §1.4①）。宿主装配须与 action/HTTP 面同一
   * 取数表达式（appRegistry.getEnabled(appId)?.client?.approvalRules）——审批
   * 规则单一事实来源，本包不感知规则存储形态。未注入 = 工具审批门不装
   * （该面是「应用声明的危险操作确认」，规则缺席 = 门缺席，非权限边界）。
   */
  resolveApprovalRules?: (appId: string) =>
    | AppToolApprovalRule[]
    | undefined
    | Promise<AppToolApprovalRule[] | undefined>;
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
    | Promise<Record<string, LlmTool> | undefined>
    | Record<string, LlmTool>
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
  /**
   * 无 API Key 降级流的消息文案（可选注入；缺省中立引导文案）。
   * 两种形态：静态字符串（全应用共用）或按请求的活跃应用解析的函数
   * （应用经 server 契约声明各自的领域降级文案；解析 undefined 回落中立缺省）。
   */
  noApiKeyMessage?: string | ((appId: string) => string | undefined);
  /**
   * 会话摘要提示词构造器（可选注入；缺省 harness-core 通用摘要提示词）。
   * 领域应用可注入保留领域要素（如指标/表名/已确认方案）的摘要指导。
   */
  summaryPromptBuilder?: (opts: {
    covered: LlmMessage[];
    previousSummary?: string;
    /** 本轮会话归属应用 id（宿主按活跃应用解析领域摘要构造器） */
    appId?: string;
  }) => string;
  /**
   * 任务收尾钩子（可选注入）：onFinish 后异步触发（fire-and-forget），
   * 应用用于登记编排状态（如 plan 阶段提取规划写入 pendingPlan）。
   *
   * 事件形状的唯一事实来源是 app-sdk 的 `AppTaskFinishEvent`（与
   * AppServerContract.onTaskFinish 同一声明）；本层只把 `sessions` 收窄为
   * llm 自己的 `SessionContextStore`（结构上是其超集），不重复声明字段。
   */
  onTaskFinish?: (
    event: Omit<AppTaskFinishEvent, "sessions"> & {
      sessions?: SessionContextStore;
    }
  ) => Promise<void> | void;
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
  /**
   * 工具审批裁决（A1，可选；详设 security-track-a-plan.md §1.4⑤）。审批卡
   * 点击后随下一轮请求上行，与 pendingToolApproval 按 id 配对消费；仅当轮有效、
   * 不持久化（actionPayload 同族纪律）。旧客户端不带此字段 = 行为与现状一致。
   */
  toolApprovalDecision?: {
    id: string;
    decision: "approved" | "rejected";
    feedback?: string;
  };
  /**
   * 交互卡回复（InteractionSpec，docs/interaction-spec-plan.md §2.2）。用户在
   * 交互卡上提交后随下一轮请求上行，与 pendingInteraction 按 id 配对消费；
   * 仅当轮有效、不持久化（toolApprovalDecision 同族纪律）。不带此字段的自由
   * 文本回复走兜底消费语义（本轮存在用户轮次仍消费，回执段标注「自由回复」）。
   */
  interactionReply?: InteractionReply;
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
   * - 可选，钳制 1024–1000000；缺省 16384（可由环境变量 LLM_MAX_OUTPUT_TOKENS 覆盖默认值）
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
   * 工具执行统一超时兜底（毫秒，可选）：未声明 `hasOwnTimeout` 的工具单次调用超过该值
   * 即判 `ToolTimeoutError`（收成 toolFailure 交模型自纠）。
   * 优先级：本字段 > env LLM_TOOL_TIMEOUT_MS > 缺省 90000；钳 5000–600000。
   * 自带超时的工具（run_command/browser/web/diagram/MCP）跳过本兜底（T2）。
   */
  toolTimeoutMs?: number | string;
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


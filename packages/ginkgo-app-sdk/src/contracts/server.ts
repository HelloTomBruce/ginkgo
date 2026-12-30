/**
 * @ginkgolab/app-sdk · 服务端域
 * AppServerContract / AppServerContext / 交付物契约（AppDeliverableContract）/
 * 动作上下文（AppActionContext）/ HTTP 路由声明（AppHttpHandler 等）。
 */
import type {
  AppArtifactItem,
  AppArtifactRefreshVerdict,
} from "./artifacts";
import type {
  AppHealthCheckContext,
  AppHealthCheckResult,
  AppPermission,
  EnvCheckReport,
} from "./manifest";
import type {
  AppSessionContextChannel,
  AppWorkspaceContext,
} from "./workspace";
import type { AppStorageChannel } from "./storage";
import type { AppMcpChannel } from "./mcp";
import type { AppTaskFinishEvent, TurnMode } from "./turn";
import type {
  AppActionExecutionPolicies,
  ExecutionDecision,
  ExecutionPolicy,
  LegacyHttpScope,
} from "./execution";

export interface AppServerContext {
  /** 当前应用 ID */
  appId?: string;
  /** 会话 ID */
  sessionId?: string;
  /** 工作区运行时上下文（物理沙箱目录与权限边界） */
  workspace?: AppWorkspaceContext;
  /**
   * 会话档位：`plan` 规划（只读探查 + 方案确认）/ `build` 直接构建交付。
   * 应用侧三分支：plan；build；build + confirm。
   */
  mode?: TurnMode;
  /**
   * 本轮由用户确认动作发起（确认方案 / 批准提权）。
   * 不是"第三个模式"：它只在 build 档内区分"直接交付"与"承接已确认方案"。
   */
  confirm?: boolean;
  /**
   * 渲染动作携带的结构化载荷（如澄清答复、方法 id）。
   * 仅当轮有效、不持久化。**形状可信（宿主已做体积/普通对象归一），内容不可信**：
   * 它可能源自模型生成的 DSL，应用按不可信数据处理，不得当作指令注入系统提示词。
   */
  actionPayload?: Record<string, unknown>;
  /** 数据源信息摘要文本（可选） */
  schemaDigestText?: string;
  /** 平台装载的源摘要清单（可选；当前为 MCP 源，含已装载工具名，供应用 prompt 渲染数据访问段） */
  activeSources?: Array<{ id: string; name: string; kind?: string; tools?: string[] }>;
  /** 方法论清单文本（可选） */
  methodologyText?: string;
  /** 用户前序消息上下文 */
  messages?: unknown[];
  /** 最新用户提问文本（可选；语义召回/认证口径匹配等用途） */
  userQuery?: string;
  /**
   * 界面语言（可选，BCP-47，如 "zh-CN" / "en-US"）：随请求透传（docs/i18n-plan.md §5）。
   * 应用据此在 buildSystemPrompt 内追加输出语言指令；缺省视为跟随应用默认（中文）。
   * **界面语言 ≠ AI 输出语言**：宿主可在请求体单独携带 outputLocale 覆盖。
   */
  locale?: string;
  /**
   * AI 输出语言覆盖（可选，BCP-47）：设置中心独立开关（ginkgo_output_locale）。
   * 未携带时应用按 locale 处理；携带时优先于 locale。
   */
  outputLocale?: string;
  /** 当前会话启用的数据源 id 列表（可选；requiresDataTools 类应用装配工具用） */
  enabledSources?: string[];
  /** 会话上下文读写通道（可选；应用编排状态如 pendingPlan 的持久化） */
  sessions?: AppSessionContextChannel;
  /**
   * 应用私有存储通道（可选，S2）：仅当 manifest.permissions 声明 "app.storage" 时
   * 由宿主注入（default deny——未声明 = 通道缺席）。路径监狱 data/apps/<appId>/。
   */
  storage?: AppStorageChannel;
  /**
   * MCP 只读目录通道（可选，S5）：仅当 manifest.permissions 声明 "mcp.access" 时注入。
   * 只提供已配置源的**工具元数据**（listTools），不提供连接句柄（连接池归 harness-core，
   * 句柄级合并不在契约内）。错误向上传播，由应用处置。
   */
  mcp?: AppMcpChannel;
}

/**
 * getTools 接缝的运行时上下文（AppServerContext + 观测扩展，semver 兼容增量）。
 *
 * TASK-125（DEC-1798185079292④ 前序裁决挂钩）：宿主此前在 getTools 通道
 * 运行时注入 `warn` 遥测回调，但 L0 契约未声明——注入面靠 TS 展开逃逸多余
 * 属性检查存续，应用侧类型不可见。本接口把该注入面收编进契约：
 *
 * - **不进 AppServerContext 平铺字段集**：平铺新增字段会打穿
 *   contracts/context.ts 的 V2 分区哨兵（AppContextPartitionDrift / probeV2 /
 *   FieldMeta 登记表，TASK-122 冻结面）——warn 若未来迁入平铺（observability
 *   组），须经 122 冻结文件协同改组，不属接缝级增量；
 * - **方差兼容**：AppToolsContext 是 AppServerContext 的子类型，既有按
 *   AppServerContext 收参的 getTools 实现仍然可赋值，存量应用零迁移；
 * - **通道分离**：仅 getTools 接缝注入（宿主 analyzeRuntime resolveAppTools
 *   字面量），buildSystemPrompt 通道不注入——与宿主运行时行为 1:1 对齐。
 */
export interface AppToolsContext extends AppServerContext {
  /**
   * 平台遥测告警出口（可选）：llm 装配期创建（turnAssembly warn 工厂，遥测
   * 事件 type: "warn"），宿主经 getTools 通道注入。应用在工具装配期发现
   * 配置/依赖异常时经此入平台遥测事件流，不抛断、不阻塞装配。
   * 宿主创建的回调（非请求数据，platform-authority）；逐轮有效不持久化。
   */
  warn?: (code: string, detail: string) => void;
}

/**
 * 应用交付物契约：宿主编排层（如 finish_task 终态不变量）据此适配
 * 应用领域的交付物语义。全部可选——未提供的字段由宿主使用中立缺省。
 */
export interface AppDeliverableContract {
  /** finish_task 终态工具描述（应用领域语境） */
  toolDescription?: string;
  /** 无任何产出证据时拒绝 completed 的文案 */
  rejectReason?: string;
  /** 存在可视化交付物时的收尾指令 */
  wrapUpWithArtifact?: string;
  /** 仅有文本产出时的收尾指令 */
  wrapUpPlainText?: string;
  /** 交付物证据标记：任一出现即视为「有可视化交付物」（如 ["```ginkgo", "PlanReviewCard"]） */
  evidenceMarkers?: string[];
  /**
   * plan 档允许出现的产物标记（缺省 ["PlanReviewCard"]）。
   * plan 轮结束若命中 evidenceMarkers 却未命中本列表，编排层打
   * PLAN_MODE_DELIVERABLE_VIOLATION 遥测（不裁剪输出）。
   */
  planModeMarkers?: string[];
}

export interface AppActionContext {
  /** 当前应用 ID */
  appId: string;
  /** 会话 ID */
  sessionId: string;
  /** 经平台安全归一化后的工作区根目录（绝对路径） */
  workspaceDir: string;
  /** 调用方身份（可选，多租户/网关鉴权模式） */
  principal?: string;
  /** 租户 ID（可选） */
  tenantId?: string;
  /** 应用私有存储通道（可选，S2；注入语义同 AppServerContext.storage） */
  storage?: AppStorageChannel;
  /** MCP 只读目录通道（可选，S5；注入语义同 AppServerContext.mcp） */
  mcp?: AppMcpChannel;
  /**
   * 服务端解析的轮次档位（RFC-2 F6.7 双来源规则；F4.6 服务端权威）：
   * 来源 A（轮次内）= normalizeTurn 产出的轮次档位，忽略请求携带的任何 mode；
   * 来源 B（UI 直调 RPC）= 请求 mode/confirm 经宿主单一归一点 normalizeTurn
   * 收敛后的 plan|build 二值——**请求原文（direct/execute 等旧值）永不透传**。
   * 缺省/非法 → build。
   */
  mode?: TurnMode;
  /**
   * 宿主 evaluator 解析结果（RFC-2 F4.6：应用侧唯一透出口；审计 + 应用自收敛
   * 输入）。allowed=false 时应用不会收到本 ctx——分发前置 gate 已拒绝。
   */
  execution?: ExecutionDecision;
}

export interface AppServerContract {
  /**
   * 应用自治的 System Prompt 生成器。
   * 每个应用包全权负责编写自己的角色设定、业务指令、Few-shot 示例或格式约束。
   * 可选：需要运行时依赖注入的应用（如 analytics 的数据源单例）不在静态包导出上
   * 提供，而由宿主组合根经工厂（createXxxServer(deps)）装配运行时实例。
   */
  buildSystemPrompt?: (ctx: AppServerContext) => Promise<string> | string;


  /**
   * 无 API Key 降级流文案（可选，应用领域语境；缺省由编排层供给中立引导文案）。
   * 声明方惯例：默认应用供给（宿主 analyze 入口读默认应用 server 契约）。
   */
  noApiKeyMessage?: string;

  /**
   * 会话摘要提示词构造器（可选；缺省由编排层供给通用摘要提示词）。
   * 领域应用可声明保留领域要素（如指标/表名/已确认方案）的摘要指导。
   * 结构子集类型：零 ai 依赖，与编排层消息类型结构兼容。
   */
  summaryPromptBuilder?: (opts: {
    covered: Array<{ role: string; content: unknown }>;
    previousSummary?: string;
    /** 本轮会话归属应用 id（宿主按活跃应用解析领域摘要构造器） */
    appId?: string;
  }) => string;

  /**
   * 应用自治声明并装配的工具集（Tools）。
   * 属于应用的底层能力（如数据库探查 SQL、文件提取等）在此自理，不泄漏给宿主。
   *
   * 入参 ctx 为 {@link AppToolsContext}（AppServerContext + 观测扩展）——
   * 宿主在本接缝运行时注入可选 `warn` 遥测出口（TASK-125 /
   * DEC-1798185079292④ 契约化；`buildSystemPrompt` 通道不注入）。
   */
  getTools?: (ctx: AppToolsContext) => Promise<Record<string, unknown>> | Record<string, unknown>;

  /**
   * 工具 → 所需权限的显式声明（权限模型 v1）。
   *
   * 仅当 `manifest.permissions` 已声明时生效：宿主按此映射过滤工具集，
   * **未声明的工具一律丢弃**（default deny）。宿主不猜测工具语义，
   * 归属判断完全由应用自己声明。
   */
  toolPermissions?: Record<string, AppPermission>;

  /**
   * actionName → ExecutionPolicy 显式声明（RFC-2 F4.9；词汇镜像 server.toolPermissions）。
   *
   * 未登记 action：Plan 档按 policy-missing 拒（fail-closed）；Build 档按
   * grants/approval 判定（strict 翻转归 TASK-116 统一切换）。
   * 非法声明（policyVersion 失配/非法枚举/未知字段）运行期 fail-closed 按
   * policy-invalid 拒；安装期拒绝归 F4.3（与 HTTP 面同一 evaluator）。
   */
  actionPolicies?: AppActionExecutionPolicies;

  /**
   * 运行前健康检查（可选，服务端专用）：返回依赖满足情况与修复指引。
   *
   * 归属原则：外部 CLI/服务类依赖由**应用**探测，宿主只负责调用与展示。
   * 需要 node 内置模块的探测实现必须放在应用的服务端入口（`./server`），
   * 不能进 manifest——manifest 会被客户端组件链引用。
   *
   * 第三方应用若在 `manifest.lifecycle.onHealthCheck` 里实现，注册时会被
   * 适配到本字段（单一调用路径）。
   */
  healthCheck?: (
    ctx: AppHealthCheckContext
  ) => Promise<AppHealthCheckResult>;

  /**
   * 安装期环境校验（可选，服务端专用）：应用侧写探测逻辑，底座负责执行
   * 时机与守卫。宿主安装器在**权限握手之前**、onInstall 前执行——409 权限
   * 确认弹窗可同屏展示校验矩阵（约定为无副作用浅探测，违反约定由 30s
   * 超时守卫兜底；协议层不可强制应用自律）；
   * 30s 超时守卫、**非阻断**（探测异常降级为 degraded 单项报告，安装不因
   * 校验自身失败而中断），报告随安装响应返回 + 快照写入 config/apps.json
   * 审计留痕。required+missing 红色强提示（保留用户「仍然安装」决策权）；
   * 重装/升级路径（installPackage 同入口替换）自然重跑。
   *
   * 约定：只做无副作用浅探测（秒级、不发起网络请求），慢探测/深探测由
   * healthCheck 在运行期补齐——同一探测逻辑两处消费。未实现时底座跳过
   * （旧应用零回归）。
   */
  checkEnvironment?: (
    ctx: AppHealthCheckContext
  ) => Promise<EnvCheckReport>;

  /**
   * 应用交付物契约（finish_task 终态语义与证据标记）。
   * 声明后宿主编排层按 appId 经本字段声明式消费（多应用共享编排无需组合根
   * 逐应用注入）；未声明回落编排层的中立缺省文案 + 平台 DSL 证据标记。
   */
  deliverable?: AppDeliverableContract;

  /** 是否需要挂载数据库探查工具（标志位） */
  requiresDataTools?: boolean;

  /**
   * 声明应用需要会话工作区（标志位）：宿主据此解析沙箱并注入
   * AppServerContext.workspace（sandboxDir / customRootDir），供
   * buildSystemPrompt / getTools 消费。未声明则不解析（无沙箱语义的应用
   * 不产生无谓的目录创建）。
   */
  needsWorkspace?: boolean;

  /**
   * 应用自治动作分发网关（RPC 通道，可选）：
   * 承接右侧工作台、自定义设置分区、插件扩展等发起的前后端专用交互指令
   * （如画板服务启停、Token 审查、复杂数据重算等）。
   * 宿主通过通用网关 /api/apps/[appId]/action 自动校验并转发到此，
   * 彻底杜绝在宿主基座为每个应用手写业务 API 路由。
   */
  dispatchAction?(
    action: string,
    payload: Record<string, unknown>,
    ctx: AppActionContext
  ): Promise<unknown>;

  /**
   * 会话终止钩子（可选）：宿主删除会话时经组合根运行时触发，应用据此释放
   * 会话级资源（如浏览器实例缓存、长驻服务）。清理失败由宿主吞错，不阻塞删除。
   */
  onSessionEnd?(sessionId: string): Promise<void>;

  /**
   * 产物列表（可选）：应用自治枚举其产物（看板/文档/文件等）为统一的
   * AppArtifactItem 投影，供宿主产物面板/徽章计数等平台级消费。
   */
  listArtifacts?(
    ctx: AppWorkspaceContext
  ): Promise<AppArtifactItem[]> | AppArtifactItem[];

  /**
   * 活产物刷新（可选）：按应用语义重算产物数据（零 LLM），compute-only 不落盘。
   * 未提供 = 该应用产物不支持数据刷新。
   */
  refreshArtifact?(input: {
    artifactId: string;
  }): Promise<AppArtifactRefreshVerdict>;

  /**
   * 应用自治 HTTP 路由面（可选，单一应用模型迁移 Phase 5 新增接缝，§3.3）：
   * 应用声明 method + pattern + handler，宿主单文件 catch-all
   * （/api/apps/[appId]/[...path]）做门禁（已注册/已启用）与路由匹配后分发。
   * 领域 REST 面由此随包交付，宿主不再为每个应用手写业务 API 路由。
   */
  httpHandlers?: AppHttpHandler[];

  /**
   * 任务收尾钩子（可选，平台接缝）：一轮任务收尾时由宿主编排层回调
   * （fire-and-forget）。应用据此登记自身编排状态（如 plan 阶段从最终文本
   * 提取的方法 id 写入 `pendingPlan`），下一轮由应用自行消费。
   *
   * 本钩子是**契约唯一事实来源**：宿主与 `@ginkgolab/llm` 均引用本声明，
   * 不得各自手抄事件形状（历史教训：三份手抄形状静默漂移）。
   */
  onTaskFinish?(event: AppTaskFinishEvent): Promise<void> | void;

  /** 声明依赖的平台底层能力 */
  requiredCapabilities?: string[];
}
/** HTTP 方法词汇（AppHttpHandler.method） */
export type AppHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * AppHttpHandler 的请求载荷：原始 Request（query/body 由 handler 自行消费）
 * + 宿主按 pattern 匹配后注入的路径参数（`:id` 段，已 decode）。
 */
export interface AppHttpRequest {
  raw: Request;
  params: Record<string, string>;
}

/**
 * 应用 HTTP 路由声明。handler 返回标准 Response（状态码/响应体由应用自治——
 * 厚路由编排实现可直接复用，零适配成本）。
 *
 * 执行策略声明（RFC-2 F4.8/F6.4，Phase 3 宿主活化）：
 * - `policy`：单一声明点，每路由一份 ExecutionPolicy——plan 档按 F6.4 四条件
 *   派生 plan-safe 判定（P1 单点声明 / P2 modeScopes∋plan / P3 sideEffect=
 *   read-only / P4 词汇层验证），Build 档按 F4.1 阶梯第 4 级判定；
 * - `scope`（deprecated）：旧词汇预留位经 LEGACY_HTTP_SCOPE_SUGAR 糖映射进入
 *   同一派生判定；policy 存在时糖映射整体失效（policy 优先，两者并存非错误）；
 *   `"direct"` 无糖映射——plan 档等同未声明（拒绝，不构成 Plan 旁路）。
 */
export interface AppHttpHandler {
  method: AppHttpMethod;
  /** 相对于挂载命名空间 /api/apps/<appId>/ 的路径（含 :param 段，如 "dashboards/:id"） */
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<Response> | Response;
  /**
   * @deprecated 旧词汇：死字段→活字段过渡，保留一个发布周期类型兼容。
   * 宿主活化后仅作 policy 缺省时的糖映射输入（F4.8）；新声明一律写 `policy`。
   */
  scope?: LegacyHttpScope;
  /** 单一声明点：每路由 ExecutionPolicy（F6.4 plan-safe 判定输入） */
  policy?: ExecutionPolicy;
}

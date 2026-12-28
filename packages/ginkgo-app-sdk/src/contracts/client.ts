/**
 * @ginkgolab/app-sdk · 客户端域
 * 插槽声明与交互契约（AppClientContract）、画布/渲染器/审批规则/多语言/
 * 交互模式（InteractionMode）/推荐问题（AppPresetQuery）等客户端插槽类型。
 */
import type { ComponentType } from "react";
import type {
  AppInputAccessoryProps,
  AppSidebarQuickActionSpec,
  AppSidebarTabSpec,
  AppSettingsSectionSpec,
  AppWorkspaceProps,
} from "./workspace";

export interface AppPresetQuery {
  /** 推荐问题或指令文本 */
  text: string;
  /** 所属类别 */
  category?: string;
  /** 关联的方法卡 id 或快捷标记 */
  id?: string;
}

/**
 * 平台内置的通用展示渲染器类型
 * - "diff": 代码/文本差异比对视图（支持 unified / split 切换、折叠、高亮）
 * - "terminal": 终端命令执行与输出卡片（仿终端样式、命令回显、退出码、输出折叠）
 * - "approval": 权限与高危操作人机审批卡
 * - "json": 格式化 JSON 树形折叠预览
 */
export type BuiltinToolRendererType = "diff" | "terminal" | "approval" | "json";

/** 模式提权拟变更项目 */
export interface ModeEscalationChangeItem {
  type: "file_create" | "file_modify" | "dependency_install" | "command" | "database";
  target: string;
  description?: string;
}

/** 模式提权申请载荷 */
export interface ModeEscalationPayload {
  targetMode: "build";
  summary: string;
  changes?: ModeEscalationChangeItem[];
  riskLevel?: "low" | "medium" | "high";
  actionPrompt?: string;
}

/** 工具调用展示渲染器声明 */
export interface AppToolRendererSpec {
  /** 匹配的工具名称（如 "edit_file", "run_command"） */
  toolName: string;
  /**
   * 使用平台内置的渲染器或自定义组件。
   * 自定义组件统一接收 `{ tool }`（工具调用状态），由宿主 ToolInvocationCard 注入。
   */
  renderer: BuiltinToolRendererType | ComponentType<{ tool: unknown }>;
  /** 是否默认展开内容体 */
  defaultOpen?: boolean;
  /** 自定义卡片标题 */
  title?: string;
  /** 风险级别（仅 renderer 为 "approval" 时生效，缺省 "info"） */
  riskLevel?: "info" | "warning" | "danger";
}

/** 人机协同审批规则声明（Human-in-the-Loop） */
export interface AppToolApprovalRule {
  /**
   * 规则稳定 id（**Q6.1 定案词汇**，RFC-2 §9）：
   * `ExecutionPolicy.approvalRuleId` 引用位的同一性词汇就是本字段——
   * 同一字符串双向可解析（policy.approvalRuleId ↔ approvalRules[].id）。
   * id 由应用作者在声明处显式给出（声明式常量；宿主从不生成/改写，
   * 升级不改 id）；同一应用内重复 id = 安装期拒绝。三形态（dev/install/seed）
   * schema 一致；被 policy 引用的规则必须带 id（解析原语见 `findApprovalRuleById`）。
   */
  id?: string;
  /** 需要拦截审批的工具名称（如 "run_command", "write_file", "execute_sql"） */
  toolName: string;
  /** 风险级别：决定卡片视觉警告程度 */
  riskLevel: "info" | "warning" | "danger";
  /** 审批动作标题，如「终端命令执行确认」或「核心文件覆写确认」 */
  title: string;
  /**
   * 触发审批的条件谓词（可选）：
   * 不配置时全量拦截；配置时仅在特定参数下拦截（如匹配到某些高危命令或路径）。
   *
   * **仅 workspace 源码形态可用（deprecated，approval DSL 已收敛纯 JSON）**：
   * 函数不可 JSON 序列化，经 `GET /api/apps` 投影或随 npm 安装定义交付时会丢失。
   * 投影面丢弃仅携带本形态的规则（不再静默退化为「全量拦截」，升级指引见
   * `clientProjection`）；安装校验面对其结构化拒绝（F4.3 不降级）。
   * 跨形态（安装/种子）必须改用 `argsMatch` 声明同一判定；两者并存时
   * workspace 运行仍以 `condition` 优先（兼容保留），数据面权威是 `argsMatch`。
   */
  condition?: (args: Record<string, unknown>) => boolean;
  /**
    * 触发审批的**可序列化**条件（可选）：对工具参数 `args[field]` 的字符串值
    * 做正则匹配，命中才拦截。等价于声明式的 `condition`，能在安装形态与
    * 客户端投影中完整存活（§3.1 契约先行 / 语义声明化的具体落地）。
    *
    * 约定：`pattern` 必须是无状态、线性风险的简单正则（逐次以 `new RegExp` 编译，
    * 不使用 `g`/`y` 标志）。**无效 pattern 不再「不拦截」降级**（Q6.1 定案纪律）：
    * 安装/升级校验面结构化拒绝（F4.3 安装期拒绝不降级）；dev/投影面显式告警 +
    * 该规则失效（不是静默放行）；服务端 evaluator（`evaluateApprovalRule`）
    * fail-closed 拦截并带 reason（G6 升格执法口径，T0.3）。
    */
  argsMatch?: {
    /** 参与匹配的参数键（如 "command" / "path"） */
    field: string;
    /** 正则源（无分隔符，如 "\\brm\\s+-[rf]{1,2}\\b"） */
    pattern: string;
    /** 正则标志（仅允许 i / m / s；g / y 被忽略以免状态泄漏） */
    flags?: string;
  };
  /** 拒绝时的默认反馈提示词 */
  defaultRejectFeedback?: string;
}

/**
 * 消息区扩展声明：宿主消息时间线按声明渲染应用语义的兜底卡与提示，
 * 宿主零应用语义（禁止话术正则与 appId 特判）。
 */
export interface AppMessageExtensions {
  /**
   * 规划确认兜底：最后一条 assistant 消息无看板代码且文本包含任一
   * pattern（子串匹配）时渲染确认按钮，点击发送 actionPrompt。
   */
  planConfirm?: {
    /**
     * 触发短语（子串匹配，来自应用 prompt 对模型输出话术的硬性要求）。
     * **语言轴 = AI 输出语言**（resolveOutputLocale，非界面语言）：patterns
     * 匹配的是模型输出文本。多语言输出覆盖用 `patternsByOutputLocale`，
     * 由宿主在**匹配点**按当前输出语言实时解析（非渲染期 localize）。
     */
    patterns: string[];
    /**
     * 按输出语言的 patterns 覆盖（i18n 双轴拆分，评审 D1）：键为 BCP-47
     * 输出语言；匹配点解析顺序 `patternsByOutputLocale[输出语言] ?? patterns`；**空数组 = 显式关闭该语言匹配**（nullish 语义，不回落默认 patterns）。
     */
    patternsByOutputLocale?: Record<string, string[]>;
    /** 确认按钮文案（界面语言轴，可经 client.messages 覆盖） */
    label: string;
    /** 点击后作为用户消息发送的执行指令（界面语言轴，可经 client.messages 覆盖） */
    actionPrompt: string;
  };
  /**
   * 终态闭环兜底：finish_task 已执行且消息无看板代码时渲染总结卡，
   * 展示 finish_task 的 summary 并提供一键生成按钮。
   */
  completion?: {
    /** 卡片标题（如「数据取数与分析计算已全部完成」） */
    title: string;
    /** 一键生成按钮文案 */
    buttonLabel: string;
    /** 点击后作为用户消息发送的生成指令 */
    actionPrompt: string;
  };
  /** 流式中工具完成后的过渡文案；缺省「工具执行完成，正在组织回复...」 */
  toolSettledHint?: string;
}

/**
 * 通用交互模式：
 * - "plan": 方案规划模式（先探查/思考/拆解方案，经用户审阅确认后再执行）
 * - "build": 直接构建模式（跳过前期规划，直接执行并交付最终产物）
 */
export type InteractionMode = "plan" | "build";

/**
 * 应用界面文案的多语言覆盖层（docs/i18n-plan.md §4）。
 *
 * **覆盖层不是替换**：既有扁平字段（welcomeMessage 等）语义不变，宿主解析顺序
 * 固定为 `messages[locale]?.[field] ?? 扁平字段`。不声明即维持现状（第三方
 * 已发布包零迁移）。键为 BCP-47 语言标签（如 "zh-CN" / "en-US"），宿主按当前
 * 界面语言取一份。
 *
 * 只覆盖「宿主替应用渲染」的纯数据字段；插件自绘组件的文案留在应用包内
 * （经 `window.__GINKGO_RUNTIME__.locale` 读当前语言自选字典），不进此契约。
 */
export interface AppMessages {
  welcomeMessage?: string;
  /** 应用显示名覆盖（宿主活跃应用展示位优先取用——切换器当前按钮/header/欢迎屏/工作台槽/设置中心；未声明回落 manifest.name） */
  appName?: string;
  /** 应用描述覆盖（切换器当前应用按钮描述行；列表行与应用商店全量本地化待服务端投影） */
  appDescription?: string;
  /** 应用分类覆盖（切换器当前应用按钮分类徽标） */
  appCategory?: string;
  defaultSessionTitle?: string;
  workspaceTitle?: string;
  streamingHint?: string;
  /** 按 presetQuery id 覆盖推荐卡标题（仅对声明了 id 的条目生效） */
  presetQueries?: Record<string, string>;
  /** 按 tab key 覆盖 tab 标签 */
  sidebarTabs?: Record<string, string>;
  /**
   * 以下均为**界面语言轴**覆盖（宿主替应用渲染的字符串）。插件自绘组件的
   * 文案不经此处——用 `__GINKGO_RUNTIME__.useLocale()` + 自持字典
   * （i18n-plan §4.3）。planConfirm.patterns 属**输出语言轴**，
   * 见 `AppMessageExtensions.planConfirm.patternsByOutputLocale`。
   */
  /** 按 sidebarQuickActions key 覆盖 label */
  sidebarQuickActions?: Record<string, string>;
  /** 按 toolName 覆盖工具卡自定义标题 */
  toolRenderers?: Record<string, string>;
  /** 按 toolName 覆盖审批卡标题与拒绝反馈文案（可为原无 title 的规则物化字段——与 toolRenderers「仅已声明 title 才覆盖」的语义刻意不同） */
  approvalRules?: Record<string, { title?: string; defaultRejectFeedback?: string }>;
  /** 消息区扩展文案（label/按钮/过渡提示；patterns 属输出语言轴不在此覆盖） */
  messageExtensions?: {
    planConfirm?: { label?: string; actionPrompt?: string };
    completion?: { title?: string; buttonLabel?: string; actionPrompt?: string };
    toolSettledHint?: string;
  };
}

/** 多语言覆盖表：语言标签 → 覆盖层 */
export type AppMessagesByLocale = Partial<Record<string, AppMessages>>;

/**
 * 客户端契约的**数据面**（D1 投影建模，docs/architecture-debt-remediation-plan.md §2）：
 * 可 JSON 序列化的声明字段——`GET /api/apps` 投影、npm 安装形态、seeds 清单都能
 * 完整承载的面。新增字段必须同时登记 `APP_CLIENT_DATA_KEYS`（编译期强制：
 * satisfies Record<keyof AppClientData, true>），漏登记 = 投影静默丢失。
 *
 * 历史背景：协议此前未区分数据面/运行时面，各应用被迫手写 `Pick<AppClientContract>`
 * 切片（general 的 clientContract、analytics 的 manifestMeta 双文件模式），手工切片
 * 已产生过一次静默缺口（toolRenderers 导出丢失）。本类型把「面」一等公民化。
 */
export interface AppClientData {
  /** 新会话默认欢迎语 */
  welcomeMessage: string;
  /** 应用显示名（i18n 覆盖：宿主按 messages[locale] 解析；缺省读 manifest.name） */
  appName?: string;
  /** 应用描述（i18n 覆盖：宿主按 messages[locale] 解析；缺省读 manifest.description） */
  appDescription?: string;
  /** 应用分类（i18n 覆盖：宿主按 messages[locale] 解析；缺省读 manifest.category） */
  appCategory?: string;
  /** 新会话默认标题（未声明时宿主兜底为「新建会话」） */
  defaultSessionTitle?: string;
  /** 推荐场景问题列表 */
  presetQueries: AppPresetQuery[];
  /** 界面文案多语言覆盖层（可选；解析顺序 messages[locale]?.[field] ?? 扁平字段） */
  messages?: AppMessagesByLocale;
  /** 默认交互模式（未指定时默认为 "plan"） */
  defaultInteractionMode?: InteractionMode;
  /**
   * 围栏块流式渲染提示文案（可选）：ginkgo 围栏流式生成期间渲染器顶部的
   * 状态条文字。缺省由渲染器回落领域中性文案；应用按自己的围栏内容声明
   * （如 video=方案卡、analytics=看板），禁止宿主按 appId 猜。
   */
  streamingHint?: string;
  /** 是否开启工作区支持（标志位，方便快速判定） */
  hasWorkspace?: boolean;
  /** 工作台标题 */
  workspaceTitle?: string;
  /** 是否开启输入栏辅助挂件支持（标志位，如数据源选择器） */
  hasInputAccessory?: boolean;
  /** 会话支持挂载本地文件夹为工作区（侧栏「选择文件夹」按钮的渲染开关） */
  workspaceMount?: boolean;
  /** 消息区扩展声明（兜底卡/确认按钮/过渡文案），宿主零应用语义渲染 */
  messageExtensions?: AppMessageExtensions;
  /**
   * 人机协同审批规则：声明需要人工确认的高危操作（如高危终端命令、核心文件覆写）。
   * **权威面在数据面**（argsMatch 可序列化形态跨安装/种子/投影完整存活）；
   * `condition` 函数形态仅 workspace 源码形态可用（见类型注释）。
   */
  approvalRules?: AppToolApprovalRule[];
}

/**
 * 消息内容块扩展槽位（领域中立，2026-12-21）：
 * 宿主在 ```ginkgo 代码围栏旁渲染应用自绘的挂载组件——应用按 kind/language
 * 自行决定显示什么（如围栏块的操作条），宿主零业务语义。
 *
 * **P1 触发边界（契约即事实来源，与宿主行为一致）**：
 * - 仅提取显式 ```ginkgo 围栏（普通 ```sql / ```json 等代码块与纯文本块不进槽位）；
 * - 需与 `client.uiSpecLibrary` 联合声明——宿主只在应用声明了组件库时才提取围栏，
 *   只声明本槽不声明组件库的应用收不到任何回调；
 * - `kind: "text"` 为向前预留的枚举值（P1 无触发路径），应用侧不得依赖收到该值。
 */
export interface MessageBlockExtensionProps {
  /** 内容块类型：fenced=带语言标注的代码围栏（P1 唯一触发形态）；text=普通文本块（预留，未触发） */
  kind: "fenced" | "text";
  /** 围栏语言（kind=fenced 时存在；P1 恒为 `ginkgo`） */
  language?: string;
  /** 块源码全文 */
  raw: string;
  /** 所在消息 id */
  messageId: string;
  /** 当前会话 id */
  sessionId?: string;
  /** 所在消息是否仍在流式输出（禁用半成品操作） */
  isStreaming: boolean;
  /**
   * 宿主签发的带鉴权请求函数（语义同 AppSettingsSectionProps.request）：
   * 应用自有 REST（经它自己的 httpHandlers）一律经此发起。
   */
  request: (path: string, init?: RequestInit) => Promise<Response>;
  /** 交互反馈（宿主 toast） */
  notify?: (message: string, tone?: "success" | "error" | "info") => void;
  /** 打印/导出当前块的宿主机制回调（浏览器打印链路） */
  onPrint?: () => void;
  /** 该消息之前最近一条用户提问（通用对话上下文） */
  precedingPrompt?: string;
  /** 当前会话启用的数据源列表（通用会话上下文） */
  activeSources?: Array<{ id: string; name: string }>;
  /** 该消息自身的工具调用记录（AI SDK ToolInvocation 结构子集） */
  toolCalls?: Array<{
    toolName: string;
    args?: Record<string, unknown>;
    result?: unknown;
  }>;
  /** 其它扩展 props */
  [key: string]: unknown;
}

/**
 * 客户端契约的**运行时面**：组件与函数引用，无法 JSON 序列化——
 * dev 源码形态随 index 定义直接引用；npm 安装形态经 `manifest.clientEntry`
 * IIFE（`AppClientRuntimeExports`）下发后由宿主合并层按 key 补齐。
 *
 * 形状与 IIFE 导出合同一一对应：**改形状 = 破坏 ABI，必须 bump
 * CLIENT_RUNTIME_ABI_VERSION**（只增不减）；只增可选字段 = 兼容演进不 bump。
 */
export interface AppClientRuntime {
  /**
   * 应用专属工作台插槽组件（Workspace Slot Component）。
   * 数据分析包提供其内部的 AnalysisCanvas；
   * 文档写作包提供其内部的 DocumentEditor；
   * 通用助手包为 undefined（宿主自然不渲染右侧栏，纯对话居中）。
   */
  WorkspaceComponent?: ComponentType<AppWorkspaceProps>;
  /**
   * 输入框辅助挂件插槽组件（Input Accessory Slot Component）。
   * 数据分析包提供其内部的 SourcePicker；
   * 通用助手包为 undefined（输入框保持极简纯净）。
   */
  InputAccessoryComponent?: ComponentType<AppInputAccessoryProps>;
  /** 侧边栏扩展 Tab 列表（spec 可携带自治 Component） */
  sidebarTabs?: AppSidebarTabSpec[];
  /** 侧边栏底部操作列表（spec 可携带 onClick/Component） */
  sidebarQuickActions?: AppSidebarQuickActionSpec[];
  /**
   * 设置中心应用分区插槽：宿主在平台 tab（模型/数据源/…）之后按声明追加，
   * 仅渲染当前应用声明的分区。平台级、跨应用共享的配置（模型、数据源、MCP）
   * 归宿主与能力包，不在此声明；应用领域自有配置（如跨源映射）经此提供界面。
   */
  settingsSections?: AppSettingsSectionSpec[];
  /**
   * 应用自治的 UiSpec 组件库声明（应用渲染能力扩展点）：
   * 声明后宿主才启用 ```ginkgo 围栏的流式渲染；组件库实例类型兼容
   * @openuidev/react-lang 的 Library。
   * - analytics / ppt / video：各自声明自己的 UiSpec 组件库
   * - 未声明（如 general）：宿主关闭围栏渲染，内容按 Markdown 正文显示
   */
  uiSpecLibrary?: unknown;
  /**
   * 工具调用展示渲染器映射：声明特定工具调用使用高级通用组件渲染
   * （如 edit_file 走 diff，run_command 走 terminal）；未声明则回退轻量徽标。
   * 内置渲染器（builtin 字面量）条目可下沉数据面随投影下发（app-general 先例）；
   * 含组件 renderer 的条目必须走本面。
   */
  toolRenderers?: AppToolRendererSpec[];
  /** abi 兼容保留键：权威面在 AppClientData.approvalRules（合并层 base ?? runtime 语义不变） */
  approvalRules?: AppToolApprovalRule[];
  /**
   * 推荐列表运行时解析插槽（如方法卡内置 + /api 合并卡集）。
   * 提供时宿主以其 resolved 结果为推荐列表唯一来源；缺省用静态 presetQueries。
   * 设计为异步 resolver 而非 hook：宿主在 effect 中按应用条件调用，
   * 避免「应用是否声明」造成的条件 hook 调用违规。
   */
  resolvePresetQueries?: () => Promise<AppPresetQuery[]>;
  /**
   * 消息内容块扩展组件（领域中立通用槽位）：声明后宿主在每个可扩展内容块旁
   * 渲染该组件（props 见 MessageBlockExtensionProps）；未声明 = 不渲染。
   * 应用按 kind/language 自行决定挂载什么（如代码围栏的操作条）。
   */
  MessageBlockExtension?: ComponentType<MessageBlockExtensionProps>;
}

/**
 * 客户端扩展插槽（Slots）与交互契约 = 数据面 & 运行时面。
 * 外层宿主只负责暴露 Slot，业务特有组件由应用包自己提供并挂载。
 * 类型名与字段集合不变——所有既有 import 零改动（D1 步骤 1 纯类型重排）。
 */
export type AppClientContract = AppClientData & AppClientRuntime;

/**
 * 数据面键清单（pickClientData 的白名单实现表）：`AppClientData` 新增字段漏登记
 * → 本表 satisfies 编译期报错（替代「加字段忘了投影」的手工漏项）。
 */
export const APP_CLIENT_DATA_KEYS = {
  welcomeMessage: true,
  appName: true,
  appDescription: true,
  appCategory: true,
  presetQueries: true,
  defaultSessionTitle: true,
  messages: true,
  defaultInteractionMode: true,
  streamingHint: true,
  hasWorkspace: true,
  workspaceTitle: true,
  hasInputAccessory: true,
  workspaceMount: true,
  messageExtensions: true,
  approvalRules: true,
} as const satisfies Record<keyof AppClientData, true>;

/**
 * 唯一数据面切片出口（替代各应用手写 `Pick<AppClientContract, ...>`）：
 * 白名单遍历——AppClientData 新字段未登记 APP_CLIENT_DATA_KEYS 时编译期红。
 */
export function pickClientData(contract: AppClientContract): AppClientData {
  const out = {} as Record<keyof AppClientData, unknown>;
  const source = contract as unknown as Record<string, unknown>;
  for (const key of Object.keys(APP_CLIENT_DATA_KEYS) as Array<keyof AppClientData>) {
    const value = source[key];
    if (value !== undefined) out[key] = value;
  }
  return out as AppClientData;
}

/**
 * 第三方应用客户端入口（`manifest.clientEntry` IIFE 包）可导出的运行期插槽集合。
 * 宿主加载后与 `GET /api/apps` 的纯数据投影（`clientProjection`）合并，使第三方包
 * 具备与内置应用同等的客户端插槽渲染能力。
 */
export type AppClientRuntimeExports = AppClientRuntime;

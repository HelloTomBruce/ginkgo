import type { ComponentType } from "react";
import type { RendererAction } from "./action";

/**
 * @ginkgolab/app-sdk
 *
 * UiSpec 平台应用规范协议底座。
 * 遵循「外层暴露插槽 (Slots)，应用声明扩展点；能力归属于应用」的设计哲学。
 */

export type AppPermission =
  | "datasources.read"
  | "workspace.read"
  | "workspace.write"
  | "shell.execute"
  | "network.outbound"
  | "mcp.access";

export interface AppInstallContext {
  workspaceDir: string;
  configDir: string;
  pluginsDir: string;
}

export interface AppHealthCheckContext {
  configDir: string;
  env?: Record<string, string | undefined>;
}

export interface AppHealthCheckResult {
  healthy: boolean;
  status: "ready" | "degraded" | "missing_deps";
  missingCapabilities?: string[];
  remediationGuide?: string;
  message?: string;
}

/**
 * 环境校验单项（安装期/升级期环境探测的最小报告单元）。
 *
 * 职责边界：**应用侧写探测逻辑与文案，底座负责执行时机与守卫**——
 * checkEnvironment 由应用实现（探测什么、怎么探、是否 required），
 * 宿主安装器负责何时执行、超时、结果聚合与 UI 提示渲染。
 */
export interface EnvCheckItem {
  /**
   * 稳定标识，如 "node-version"。**单次报告内必须唯一**——UI 键控
   * （React key）与审计留痕（config/apps.json 快照）均依赖唯一性，
   * 重复 id 会导致键冲突与审计歧义；底座不做去重，由应用自律保证。
   */
  id: string;
  /** 展示标题，如 "Node.js 版本" */
  title: string;
  /** ready 满足 / degraded 可用但有降级（可继续） / missing 缺失 */
  status: "ready" | "degraded" | "missing";
  /**
   * missing 时是否建议阻断：true → 安装面板红色强提示（仍保留用户
   * 「仍然安装」决策权）；false → 黄色提示。degraded 项忽略本字段。
   */
  required: boolean;
  /** 实测明细，如 "v25.0.0（要求 ≥ 22.19.0）" */
  detail?: string;
  /** 修复指引，如 "brew upgrade node" */
  remediationGuide?: string;
}

/**
 * 环境校验报告（AppServerContract.checkEnvironment 的返回形状）。
 *
 * 一次实现、两处消费：安装/升级期由底座安装器执行（浅探测、非阻断、
 * 结果随安装响应返回并快照留痕）；运行期由 healthCheck 复用同一探测
 * （深探测、30s 缓存）驱动应用健康徽章。
 */
export interface EnvCheckReport {
  /** 聚合态：任一 required+missing → missing_deps；任一 degraded → degraded */
  status: "ready" | "degraded" | "missing_deps";
  items: EnvCheckItem[];
  /**
   * 执行元信息：应用可预填探测自耗时（如自测 durationMs），底座安装器
   * 执行时以墙钟耗时覆盖。
   */
  meta?: { durationMs?: number };
}

export interface AppLifecycleContract {
  /** 应用安装时触发：准备目录、预置文件等 */
  onInstall?: (ctx: AppInstallContext) => Promise<{ success: boolean; message?: string }>;
  /** 应用卸载时触发：清理缓存、断开外部连接等 */
  onUninstall?: (ctx: AppInstallContext) => Promise<void>;
  /** 应用更新时触发：执行数据或状态迁移 */
  onUpdate?: (ctx: AppInstallContext, fromVersion: string, toVersion: string) => Promise<void>;
  /** 运行前健康检查探针：返回能力满足情况及修复指引 */
  onHealthCheck?: (ctx: AppHealthCheckContext) => Promise<AppHealthCheckResult>;
}

export interface AppManifest {
  /** 唯一标识，如 "analytics", "general", "devops" */
  id: string;
  /** 应用展示名，如 "智能数据分析师", "通用智能助手" */
  name: string;
  /** 简要描述 */
  description: string;
  /** 图标标识（支持 Lucide 图标名） */
  icon: string;
  /** 版本号 */
  version?: string;
  /**
   * 应用要求的平台版本范围（semver 子集：`>=a.b.c` / `^a.b.c` / 空格组合，详见
   * compatibility.ts）。声明后宿主装载时强校验：不满足 → 不注册，错误直接可见。
   * **未声明视为未知旧包：0.3.x 放行 + 告警"未验证"，0.4 收紧为拒绝。**
   */
  engines?: { platform?: string };
  /**
   * 客户端运行期 ABI：应用编译时针对的 `window.__GINKGO_RUNTIME__` 形状版本
   * （整数，只增不减）。应用 ABI 高于宿主 → 拒绝装载；低于 → 允许（宿主向后兼容）。
   */
  clientAbi?: number;
  /** 关联 npm 包名称，如 "@ginkgolab/app-design" */
  package?: string;
  /** 业务分类，如 "数据智能", "通用助理", "研发效能" */
  category?: string;
  /** 标签 */
  tags?: string[];
  /** 作者或团队 */
  author?: string;
  /**
   * 客户端组件入口（npm 安装形态专用，领域中立机制）。
   *
   * 第三方应用经 npm 安装后，其客户端插槽组件与运行期函数无法随
   * `clientProjection` 纯数据投影送达浏览器。声明本字段后，宿主经
   * `GET /api/apps/[appId]/client-entry` 下发该入口（包内相对路径，如
   * `dist/client-runtime.global.js`），浏览器以 IIFE 加载并由宿主从全局注册表取回
   * `AppClientRuntimeExports`（含 `WorkspaceComponent`、`InputAccessoryComponent`、
   * `dashboardLibrary`、`sidebarTabs`、`sidebarQuickActions`、`settingsSections`、
   * `toolRenderers`、`approvalRules`、`resolvePresetQueries`）。
   *
   * 约定（构建侧）：入口须打包为 **IIFE + globalName `__GINKGO_PLUGIN__`**，
   * `react` / `react/jsx-runtime` 走 `window.__GINKGO_RUNTIME__`（宿主注入的
   * 同一 React 实例），其余依赖内联。
   *
   * 未声明时宿主不尝试加载客户端组件，工作台回落宿主通用文件产物视图。
   */
  clientEntry?: string;
  /**
   * 产物自包含的依赖清单（安装态供给契约，见
   * docs/plugin-dependency-isolation-design.md §3.2 分支 2 / §6.1）。
   *
   * 枚举 server/install 产物已内联的 npm 包名；`@ginkgolab/app-build` 在构建期
   * 断言：`bundledDeps` 必须与产物实际内联面（dist 外部 import 扫描）逐项相等，
   * 不一致即构建失败。安装器消费本字段做「产物已供给 → 零安装」判定——不反向
   * 解析 bundle 内容（契约先行）。
   *
   * 未声明 = 旧包：所有依赖按 §3.2 分支 1/3/4 供给（向后兼容）。
   */
  bundledDeps?: string[];
  /** 最小权限申请声明清单 */
  permissions?: AppPermission[];
  /** 应用生命周期钩子 */
  lifecycle?: AppLifecycleContract;
}

export interface AppPresetQuery {
  /** 推荐问题或指令文本 */
  text: string;
  /** 所属类别 */
  category?: string;
  /** 关联的方法卡 id 或快捷标记 */
  id?: string;
}

/** 工作区上下文详细信息（由宿主注入给插槽组件） */
export interface AppWorkspaceContextInfo {
  /** 工作区 ID */
  id?: string;
  /** 工作区显示名称 */
  name?: string;
  /** 本地绑定工程物理路径（若绑定外部目录） */
  path?: string;
  /** 实际沙箱物理根目录（绝对路径） */
  sandboxDir: string;
  /** 是否为 Git 仓库 */
  isGitRepo?: boolean;
}

/** 宿主消息流中一次工具调用的最小只读投影（应用包消费侧契约） */
export interface AppWorkspaceToolInvocation {
  /** 工具调用唯一 ID（AI SDK toolCallId） */
  toolCallId?: string;
  /** 工具名（如 browser_open） */
  toolName?: string;
  /** 调用入参 */
  args?: Record<string, unknown>;
  /** 返回结果（call 阶段缺省） */
  result?: unknown;
  /** 调用状态 */
  state?: "call" | "partial-call" | "result";
}

/** 宿主注入工作台的消息最小只读投影（UIMessage 的协议化子集） */
export interface AppWorkspaceMessage {
  /** 消息 ID */
  id?: string;
  /** 角色（user / assistant / system ...） */
  role?: string;
  /** 创建时间（AI SDK 通常为 Date，持久化后可能序列化为字符串/时间戳） */
  createdAt?: number | string | Date;
  /** AI SDK parts 结构（tool-invocation 部件内嵌工具调用） */
  parts?: Array<{
    type?: string;
    toolInvocation?: AppWorkspaceToolInvocation;
  }>;
  /** 顶层工具调用列表（与 parts 同源，AI SDK 双挂载） */
  toolInvocations?: AppWorkspaceToolInvocation[];
}

/** 宿主会话详情 API 的最小投影（GET /api/sessions/:id 响应形状的应用消费侧契约） */
export interface AppSessionDetailProjection {
  session?: {
    id?: string;
    messages?: AppWorkspaceMessage[];
  };
}

/** 宿主注入给右侧工作台插槽的 Props */
export interface AppWorkspaceProps {
  /** 当前工作区的数据产物（如看板 DSL、文档内容、沙箱代码等） */
  data: unknown;
  /** 当前会话 ID */
  sessionId?: string;
  /** 当前应用 ID */
  appId?: string;
  /** 宿主统一注入的工作区上下文 */
  workspace?: AppWorkspaceContextInfo;
  /** 对话历史消息（包含正在流式生成的最新消息与工具调用） */
  messages?: AppWorkspaceMessage[];
  /** 当前是否正在流式生成回复 */
  isStreaming?: boolean;
  /** 关闭工作台回到纯对话流 */
  onClose: () => void;
  /**
   * 交互动作回调（如点击操作建议按钮反馈给模型）。
   * 动作是结构化对象：`prompt` 为要发送的文本，`type` 为动作类型
   * （仅 `ginkgo.confirm-plan` / `ginkgo.approve-build` 具备模式语义，见 `./action`）。
   */
  onAction?: (action: RendererAction) => void;
  /** 刷新画布/产物回调 */
  onRefresh?: (id?: string) => void | Promise<void>;
  /** 打印/导出回调（可携带目标产物 ID，宿主可忽略参数） */
  onPrint?: (id?: string) => void;
  /** 是否全屏最大化展示 */
  isExpanded?: boolean;
  /** 切换全屏/还原 */
  onToggleExpand?: () => void;
  /**
   * 宿主签发的带鉴权请求函数（语义同 AppSettingsSectionProps.request）：
   * 网关开启访问令牌模式时，工作台调用 `/api/*` 须经此请求或自动附加鉴权头。
   */
  request?: (path: string, init?: RequestInit) => Promise<Response>;
  /** 其它扩展 Props */
  [key: string]: unknown;
}

/** 宿主注入给输入栏辅助插槽的 Props */
export interface AppInputAccessoryProps {
  /** 当前会话 ID */
  sessionId?: string;
  /** 当前选中的数据源或配置项 */
  selected?: string[];
  /** 状态改变回调 */
  onChange?: (values: string[]) => void;
  /** 是否只读锁定 */
  disabled?: boolean;
  /** 其它扩展 Props */
  [key: string]: unknown;
}

/** 宿主注入给侧边栏扩展 Tab 面板组件的 Props */
export interface AppSidebarTabProps {
  /** 当前应用 ID */
  appId: string;
  /** 点击推荐项/快捷指令填入输入框回调 */
  onSelectPrompt?: (prompt: string) => void;
  /** 其它扩展 Props */
  [key: string]: unknown;
}

/** 侧边栏扩展 Tab 声明 */
export interface AppSidebarTabSpec {
  key: string;
  label: string;
  icon?: string;
  /** 描述文案或副标题（如用于预设面板顶部） */
  description?: string;
  /** Tab 内容组件（可选，提供时完全由应用自治接管渲染） */
  Component?: ComponentType<AppSidebarTabProps>;
}

/** 宿主注入给侧边栏快捷动作自治弹层组件的 Props */
export interface AppQuickActionModalProps {
  open: boolean;
  onClose: () => void;
  /**
   * 向对话输入框填入文本（默认覆盖；append=true 时保留已有输入并追加，
   * 指定 replacePrefix 时可就地替换同前缀段落而保留其余输入）。
   */
  onSelectPrompt?: (
    prompt: string,
    options?: { append?: boolean; replacePrefix?: string }
  ) => void;
  /** 宿主签发的带鉴权请求函数 */
  request?: (path: string, init?: RequestInit) => Promise<Response>;
}

/** 宿主侧边栏快捷动作内置映射的 Lucide 图标名（其余自定义字符串运行期回落 Compass） */
export type AppSidebarQuickActionIcon =
  | "BookOpen"
  | "LayoutGrid"
  | "Sparkles"
  | "Palette"
  | "Compass";

/** 侧边栏底部快捷操作声明 */
export interface AppSidebarQuickActionSpec {
  key: string;
  label: string;
  icon?: AppSidebarQuickActionIcon | (string & {});
  /** 触发快捷操作的回调（与 Component 二选一：宿主内置能力 key 或应用自治弹层） */
  onClick?: () => void;
  /**
   * 应用自治弹层组件（可选）：提供时由宿主统一管理 open 状态并渲染，
   * 应用完全自治弹层内容（如方法论查看器）。
   */
  Component?: ComponentType<AppQuickActionModalProps>;
}

/** 宿主注入给设置中心应用分区的 Props */
export interface AppSettingsSectionProps {
  /** 当前应用 ID */
  appId: string;
  /**
   * 宿主签发的请求函数：语义同全局 fetch，并自动附加部署鉴权头
   * （网关鉴权模式下 /api/* 须携带访问令牌，令牌存储归宿主，应用包不感知）。
   * 分区的读写请求一律经此发起，勿直接调用 fetch。
   */
  request: (path: string, init?: RequestInit) => Promise<Response>;
  /** 其它扩展 Props */
  [key: string]: unknown;
}

/**
 * 设置中心应用分区声明：宿主设置弹窗在平台 tab 之后按声明追加，仅渲染当前应用的分区。
 * 分区内容与持久化由应用完全自治（即时保存语义，不经宿主底部「保存配置」）。
 */
export interface AppSettingsSectionSpec {
  key: string;
  label: string;
  icon?: string;
  /** 分区内容组件 */
  Component: ComponentType<AppSettingsSectionProps>;
}

/**
 * 画布钉选载荷（平台渲染基建概念）：宿主把消息内看板区块钉选到右侧
 * 工作台时传递的数据，由应用的工作台插槽组件消费。
 */
export interface AppCanvasData {
  /** 来源消息 id（钉选唯一键） */
  id: string;
  title?: string;
  /** 看板 DSL 全文 */
  dsl: string;
  /** 是否为活看板（携带可重放查询，支持零 LLM 刷新） */
  isLive?: boolean;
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
   * **仅 workspace 源码形态可用**：函数不可 JSON 序列化，经 `GET /api/apps`
   * 投影或随 npm 安装定义交付时会丢失。跨形态（安装/种子）必须改用
   * `argsMatch` 声明同一判定；两者并存时宿主以 `condition` 优先。
   */
  condition?: (args: Record<string, unknown>) => boolean;
  /**
   * 触发审批的**可序列化**条件（可选）：对工具参数 `args[field]` 的字符串值
   * 做正则匹配，命中才拦截。等价于声明式的 `condition`，能在安装形态与
   * 客户端投影中完整存活（§3.1 契约先行 / 语义声明化的具体落地）。
   *
   * 约定：`pattern` 必须是无状态、线性风险的简单正则（逐次以 `new RegExp` 编译，
   * 不使用 `g`/`y` 标志）；非法正则按"不拦截"降级并留遥测告警。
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
    /** 触发短语（子串匹配，来自应用 prompt 对模型输出话术的硬性要求） */
    patterns: string[];
    /** 确认按钮文案 */
    label: string;
    /** 点击后作为用户消息发送的执行指令 */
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
 * 轮次语义：这一轮怎么跑。
 * - plan：规划（只读探查 + 方案确认）
 * - build：构建交付（`confirm` 为真时表示"承接已确认方案"）
 * 与 InteractionMode 同集合，但一个是会话状态、一个是单轮语义。
 */
export type TurnMode = "plan" | "build";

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
  defaultSessionTitle?: string;
  workspaceTitle?: string;
  streamingHint?: string;
  /** 按 presetQuery id 覆盖推荐卡标题（仅对声明了 id 的条目生效） */
  presetQueries?: Record<string, string>;
  /** 按 sidebarTab key 覆盖 tab 标签 */
  sidebarTabs?: Record<string, string>;
}

/** 多语言覆盖表：语言标签 → 覆盖层 */
export type AppMessagesByLocale = Partial<Record<string, AppMessages>>;

/**
 * 客户端扩展插槽（Slots）与交互契约
 * 外层宿主只负责暴露 Slot，业务特有组件由应用包自己提供并挂载
 */
export interface AppClientContract {
  /** 新会话默认欢迎语 */
  welcomeMessage: string;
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

  // ===== 核心组件插槽 (Component Slots) =====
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

  /** 是否开启工作区支持（标志位，方便快速判定） */
  hasWorkspace?: boolean;
  /** 工作台标题 */
  workspaceTitle?: string;
  /** 是否开启输入栏辅助挂件支持（标志位，如数据源选择器） */
  hasInputAccessory?: boolean;

  /** 侧边栏扩展 Tab 列表 */
  sidebarTabs?: AppSidebarTabSpec[];

  /** 侧边栏底部操作列表 */
  sidebarQuickActions?: AppSidebarQuickActionSpec[];

  /**
   * 设置中心应用分区插槽：宿主在平台 tab（模型/数据源/…）之后按声明追加，
   * 仅渲染当前应用声明的分区。平台级、跨应用共享的配置（模型、数据源、MCP）
   * 归宿主与能力包，不在此声明；应用领域自有配置（如跨源映射）经此提供界面。
   */
  settingsSections?: AppSettingsSectionSpec[];

  /**
   * 应用自治的 UiSpec 看板组件库声明（应用看板能力扩展点）：
   * 只有声明了此项的应用才具备看板能力。
   * - analytics: 声明其 24 个数据分析图表/布局/指标组件库（analyticsLibrary）
   * - 未声明（如 general 通用助手）：宿主完全关闭看板提取与渲染，所有代码块按 Markdown 正文显示
   * - 其他应用：可自持并声明专属组件库（类型兼容 @openuidev/react-lang 的 Library 实例）
   */
  dashboardLibrary?: unknown;

  /**
   * 消息内看板区块的工具条能力声明（能力注入）：
   * 未声明的应用不渲染任何操作按钮（钉选/收藏/导出 PDF 均按需开启），
   * 工具条标题也可由应用定制。
   */
  dashboardToolbar?: {
    /** 工具条标题文案，缺省「动态看板」 */
    title?: string;
    /** 钉选到右侧画布协同查看 */
    pin?: boolean;
    /** 收藏到看板收藏库（需配合 sidebarTabs 的 dashboards tab 完整体验） */
    favorite?: boolean;
    /** 浏览器打印 / 另存为 PDF */
    exportPdf?: boolean;
  };

  /**
   * 工作区视图语义：canvas=分析画布（canvas-only 模式需先有钉选看板，
   * 文案为「画布」）；files=文件产物工作台（缺省，文案为「全屏」）。
   */
  workspaceView?: "canvas" | "files";

  /** 会话支持挂载本地文件夹为工作区（侧栏「选择文件夹」按钮的渲染开关） */
  workspaceMount?: boolean;

  /** 消息区扩展声明（兜底卡/确认按钮/过渡文案），宿主零应用语义渲染 */
  messageExtensions?: AppMessageExtensions;

  /**
   * 工具调用展示渲染器映射：声明特定工具调用使用高级通用组件渲染
   * （如 edit_file 走 diff，run_command 走 terminal）；未声明则回退轻量徽标
   */
  toolRenderers?: AppToolRendererSpec[];

  /**
   * 人机协同审批规则：声明需要人工确认的高危操作（如高危终端命令、核心文件覆写）
   */
  approvalRules?: AppToolApprovalRule[];

  /**
   * 推荐列表运行时解析插槽（如方法卡内置 + /api 合并卡集）。
   * 提供时宿主以其 resolved 结果为推荐列表唯一来源；缺省用静态 presetQueries。
   * 设计为异步 resolver 而非 hook：宿主在 effect 中按应用条件调用，
   * 避免「应用是否声明」造成的条件 hook 调用违规。
   */
  resolvePresetQueries?: () => Promise<AppPresetQuery[]>;
}

/**
 * 第三方应用客户端入口（`manifest.clientEntry` IIFE 包）可导出的运行期插槽集合。
 * 宿主加载后与 `GET /api/apps` 的纯数据投影（`clientProjection`）合并，使第三方包
 * 具备与内置应用同等的客户端插槽渲染能力。
 */
export type AppClientRuntimeExports = Pick<
  AppClientContract,
  | "WorkspaceComponent"
  | "InputAccessoryComponent"
  | "dashboardLibrary"
  | "sidebarTabs"
  | "sidebarQuickActions"
  | "settingsSections"
  | "toolRenderers"
  | "approvalRules"
  | "resolvePresetQueries"
>;

/**
 * 通用工作区运行时上下文，宿主为每次会话/操作注入
 */
export interface AppWorkspaceContext {
  /** 当前应用 ID */
  appId: string;
  /** 会话 ID */
  sessionId?: string;
  /** 物理沙箱绝对路径（如 data/workspaces/{appId}/{sessionId}） */
  sandboxDir: string;
  /** 用户绑定的外部工程路径（可选） */
  customRootDir?: string;
}

/**
 * 产物元数据抽象（不限格式，由应用自治解释与展示）
 */
export interface AppArtifactItem {
  id: string;
  name: string;
  /** 产物类型：平台约定值 "dashboard" | "file" | "document" | "script"，应用可自定义 */
  type: string;
  path?: string;
  sizeBytes?: number;
  updatedAt: number;
}

/**
 * 产物刷新裁决（活产物协议）：应用按自身语义重算产物数据（如重放取数查询），
 * 平台路由负责持久化。compute-only——不落盘。
 */
export type AppArtifactRefreshVerdict =
  | {
      ok: true;
      /** 刷新后的产物载荷（如回填后的新 DSL 全文） */
      payload: string;
      /** 部分成功的组件/区块 id（保留旧数据） */
      stale?: string[];
      /** 新数据时间戳（全部成功时由应用给出） */
      dataUpdatedAt?: number;
    }
  | {
      ok: false;
      /** 归一失败原因：readonly | not-found | unsupported | source-unavailable | replay-failed | dsl-invalid | 应用自定义 */
      reason: string;
      error?: string;
    };

/**
 * 会话上下文元数据（宿主会话存储中的治理锚点与应用编排状态）。
 * 字段由宿主（token 锚点/摘要缓存）与应用（如规划待执行状态）共同扩展，
 * 此处声明分析类应用常用的最小集合，其余字段经索引签名透传。
 */
export interface AppSessionContextMeta {
  /** 最近一次实测 prompt token 锚点（宿主写入，应用只读） */
  lastPromptTokens?: number;
  /** 摘要缓存标记：摘要已覆盖到该消息（宿主读写） */
  summaryUptoMessageId?: string;
  /** 缓存的会话摘要文本（宿主读写） */
  summary?: string;
  /** 规划待执行状态：plan 阶段产出、execute 阶段消费（应用读写，如方法卡 id 列表） */
  pendingPlan?: { methodIds?: string[] } & Record<string, unknown>;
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
 * 会话上下文读写通道（宿主注入）：应用编排状态（如 pendingPlan）的
 * 持久化经此通道落盘，update 为增量合并语义。
 */
export interface AppSessionContextChannel {
  getContext(sessionId: string): Promise<AppSessionContextMeta | undefined>;
  updateContext(sessionId: string, patch: Partial<AppSessionContextMeta>): Promise<void>;
}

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
   */
  getTools?: (ctx: AppServerContext) => Promise<Record<string, unknown>> | Record<string, unknown>;

  /**
   * 工具 → 所需权限的显式声明（权限模型 v1）。
   *
   * 仅当 `manifest.permissions` 已声明时生效：宿主按此映射过滤工具集，
   * **未声明的工具一律丢弃**（default deny）。宿主不猜测工具语义，
   * 归属判断完全由应用自己声明。
   */
  toolPermissions?: Record<string, AppPermission>;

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

/**
 * 任务收尾事件（AppServerContract.onTaskFinish 的载荷）。
 * `sessions` 与会话上下文通道同构（应用侧只读写自身编排状态字段）。
 */
export interface AppTaskFinishEvent {
  /** 本轮所属应用 id */
  appId: string;
  /** 宿主会话 id（可能缺省：客户端未建立会话时） */
  sessionId?: string;
  /** 本轮档位（plan 规划 / build 构建） */
  mode: TurnMode;
  /** 本轮由用户确认动作发起（与 AppServerContext.confirm 同义） */
  confirm: boolean;
  /** 本轮最终模型文本（应用据此提取结构化编排状态） */
  finalText?: string;
  /** 会话上下文通道（宿主注入；应用编排状态的持久化出口） */
  sessions?: AppSessionContextChannel;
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
 * scope：可用模式预留位（缺省全部模式）。plan 档的只读收敛语义由 handler
 * 自担（与工具装配的 permissionForMode 同一哲学）；宿主 v1 不做模式过滤。
 */
export interface AppHttpHandler {
  method: AppHttpMethod;
  /** 相对于挂载命名空间 /api/apps/<appId>/ 的路径（含 :param 段，如 "dashboards/:id"） */
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<Response> | Response;
  scope?: "direct" | "plan" | "execute";
}

/**
 * 完整应用包定义（App Package Definition）
 */
export interface AppPackageDefinition {
  manifest: AppManifest;
  client: AppClientContract;
  server: AppServerContract;
}

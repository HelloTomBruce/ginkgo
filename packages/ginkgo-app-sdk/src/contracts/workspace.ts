/**
 * @ginkgolab/app-sdk · 工作区与会话上下文域
 * 工作台/输入栏/侧边栏/设置分区插槽 Props 与声明（AppWorkspaceProps 等）、
 * AppWorkspaceContext、会话上下文元数据与读写通道
 * （AppSessionContextMeta / AppSessionContextChannel）。
 */
import type { ComponentType } from "react";
import type { RendererAction } from "../action";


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
  /** 当前会话 ID */
  sessionId?: string;
  /** 当前应用 ID */
  appId?: string;
  /**
   * 当前界面语言（BCP-47，i18n 双轴的界面轴）：宿主随语言切换更新本 prop，
   * 供非 hook 上下文的插件 UI 选字典；hook 上下文优先用
   * `__GINKGO_RUNTIME__.useLocale()`（切换即重渲染）。
   */
  locale?: string;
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
  /**
   * 宿主签发的带鉴权请求函数（语义同 AppSettingsSectionProps.request）：
   * 面板组件访问应用自有 REST（经其 httpHandlers）一律经此发起。
   */
  request?: (path: string, init?: RequestInit) => Promise<Response>;
  /** 交互反馈（宿主 toast；旧宿主未暴露时为 undefined，应用侧需容错降级） */
  notify?: (message: string, tone?: "success" | "error" | "info") => void;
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

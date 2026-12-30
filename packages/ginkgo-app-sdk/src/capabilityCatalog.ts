/**
 * @ginkgolab/app-sdk · 能力目录（CAPABILITY_CATALOG）
 *
 * 可发现性唯一事实来源（docs/cli-create-app-plan.md §4.2）：
 * 把「类型 + JSDoc」里隐含的扩展点知识显式化为结构化数据，三个投影消费它：
 *   1. `ginkgo capabilities`（CLI 自省命令，读捆绑的 app-sdk）；
 *   2. 脚手架模板自文档（CONTRACT.md 生成 + 注释 catalog id 引用）；
 *   3. 接入指南速查矩阵（由本目录生成，守卫测试防漂移）。
 *
 * **键集合相等性守卫（type-level）**：client-slot / server-seam / lifecycle /
 * manifest-field 的 name 集合与对应契约 keyof 逐项相等——契约新增接缝而
 * 目录未登记时 typecheck 直接失败（根 tsconfig 覆盖本包 src）。
 *
 * **FieldMeta 元数据层（TASK-125，O4/T4.4 consumer conformance）**：每条目携带
 * 机器可读运行时数据面语义（复用 contracts/context.ts 的 FieldMeta 词表）与
 * 审计状态。逐条目消费面 grep 审计 + 消费点存在性探针（缺失即红）常驻于
 * capabilityCatalog.conformance.test.ts。
 */
import type { AppClientContract } from "./contracts/client";
import type { FieldMeta } from "./contracts/context";
import type {
  AppLifecycleContract,
  AppManifest,
  AppPermission,
} from "./contracts/manifest";
import type { AppServerContract } from "./contracts/server";
import {
  KNOWN_APP_CAPABILITIES,
  PLATFORM_PROVIDED_CAPABILITIES,
  type KnownAppCapability,
} from "./capabilities";

export type CapabilityKind =
  | "client-slot"
  | "server-seam"
  | "lifecycle"
  | "manifest-field"
  | "platform-capability"
  | "permission"
  | "runtime-injection";

export interface CapabilityCatalogEntry {
  /** 稳定 id，如 "server.getTools" / "client.WorkspaceComponent" / "perm.shell.execute" */
  id: string;
  kind: CapabilityKind;
  /** 扩展点名（client/server/lifecycle/manifest 类条目 = 契约键名） */
  name: string;
  /** 一句话：这是什么 */
  summary: string;
  /** 类型签名速览（可选） */
  signature?: string;
  /** 最小示例（可选） */
  example?: string;
  /** 接入指南锚点（如 "指南 §4.9"） */
  guideRef: string;
  /** 引入版本（可选，仅在有明确文档/代码依据时填写） */
  since?: string;
  stability: "stable" | "experimental";
  /** 仅 platform-capability：宿主内置判定（其余由应用 healthCheck 探测） */
  platformProvided?: boolean;
  /**
   * 机器可读运行时数据面元数据（TASK-125/O4 词表对齐）。缺省由 kind 基准
   * （KIND_FIELD_META）补齐；条目真实消费面与基准不符时逐条覆写。
   * provenance 语义见文件头与 {@link KIND_FIELD_META} 注释。
   */
  fieldMeta?: FieldMeta;
  /**
   * 元数据审计状态：`audited` = 消费面（consumer）经 TASK-125 全量 grep 审计
   * 核对（探针在 conformance 测试中机器常驻复核）；`unaudited` = 按约定映射
   * 填写、未经核对——新增条目缺省 unaudited，补审计后改 audited。
   */
  provenance?: "audited" | "unaudited";
}

// ---------- type-level 键集合相等性守卫 ----------

type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B
  ? 1
  : 2
  ? true
  : false;
type AssertTrue<T extends true> = T;

// ---------- client 插槽（name 锚定 keyof AppClientContract） ----------

type ClientSlotEntry = CapabilityCatalogEntry & {
  kind: "client-slot";
  name: keyof AppClientContract;
};

const CLIENT_SLOT_ENTRIES = [
  {
    id: "client.welcomeMessage",
    kind: "client-slot",
    name: "welcomeMessage",
    summary: "新会话默认欢迎语（必填，宿主兜底欢迎语仅防 registry 异常形态）",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.defaultSessionTitle",
    kind: "client-slot",
    name: "defaultSessionTitle",
    summary: "新会话默认标题（未声明时宿主兜底「新建会话」）",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.appName",
    kind: "client-slot",
    name: "appName",
    summary: "应用显示名（i18n 覆盖：宿主按 messages[locale] 解析）",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.appDescription",
    kind: "client-slot",
    name: "appDescription",
    summary: "应用描述（i18n 覆盖）",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.appCategory",
    kind: "client-slot",
    name: "appCategory",
    summary: "应用分类（i18n 覆盖）",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.presetQueries",
    kind: "client-slot",
    name: "presetQueries",
    summary: "推荐场景问题列表（静态；运行时合并见 resolvePresetQueries）",
    signature: "AppPresetQuery[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.messages",
    kind: "client-slot",
    name: "messages",
    summary: "界面文案多语言覆盖层（宿主渲染字段；解析序 messages[locale] ?? 扁平字段）",
    signature: "AppMessagesByLocale",
    guideRef: "指南 §3（i18n-plan §4）",
    stability: "stable",
  },
  {
    id: "client.defaultInteractionMode",
    kind: "client-slot",
    name: "defaultInteractionMode",
    summary: "默认交互模式（plan 规划 / build 直构；缺省 plan）",
    signature: "\"plan\" | \"build\"",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.streamingHint",
    kind: "client-slot",
    name: "streamingHint",
    summary: "围栏块流式生成期间渲染器顶部状态条文案",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.WorkspaceComponent",
    kind: "client-slot",
    name: "WorkspaceComponent",
    summary: "右侧工作台插槽组件（未声明 = 纯对话居中，无右侧栏）",
    signature: "ComponentType<AppWorkspaceProps>",
    guideRef: "指南 §3 / §3.0（IIFE 通道）",
    stability: "stable",
  },
  {
    id: "client.InputAccessoryComponent",
    kind: "client-slot",
    name: "InputAccessoryComponent",
    summary: "输入框辅助挂件插槽组件（如数据源选择器）",
    signature: "ComponentType<AppInputAccessoryProps>",
    guideRef: "指南 §3 / §3.0（IIFE 通道）",
    stability: "stable",
  },
  {
    id: "client.hasWorkspace",
    kind: "client-slot",
    name: "hasWorkspace",
    summary: "工作区支持标志位（快速判定）",
    signature: "boolean",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.workspaceTitle",
    kind: "client-slot",
    name: "workspaceTitle",
    summary: "工作台标题",
    signature: "string",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.hasInputAccessory",
    kind: "client-slot",
    name: "hasInputAccessory",
    summary: "输入栏辅助挂件支持标志位",
    signature: "boolean",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.sidebarTabs",
    kind: "client-slot",
    name: "sidebarTabs",
    summary: "侧边栏扩展 Tab 列表",
    signature: "AppSidebarTabSpec[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.sidebarQuickActions",
    kind: "client-slot",
    name: "sidebarQuickActions",
    summary: "侧边栏底部操作列表",
    signature: "AppSidebarQuickActionSpec[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.settingsSections",
    kind: "client-slot",
    name: "settingsSections",
    summary: "设置中心应用分区（领域自有配置界面；平台级配置不在此声明）",
    signature: "AppSettingsSectionSpec[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.uiSpecLibrary",
    kind: "client-slot",
    name: "uiSpecLibrary",
    summary: "UiSpec 组件库声明（声明才启用围栏块渲染；未声明则代码块按 Markdown 正文渲染）",
    signature: "unknown（@openuidev/react-lang Library 实例）",
    guideRef: "指南 §3 / §3.1（UiSpec 围栏）",
    stability: "stable",
  },
  {
    id: "client.workspaceMount",
    kind: "client-slot",
    name: "workspaceMount",
    summary: "会话挂载本地文件夹为工作区（侧栏「选择文件夹」渲染开关）",
    signature: "boolean",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.messageExtensions",
    kind: "client-slot",
    name: "messageExtensions",
    summary: "消息区扩展（规划确认兜底/终态闭环卡/过渡文案），宿主零应用语义渲染",
    signature: "AppMessageExtensions",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.toolRenderers",
    kind: "client-slot",
    name: "toolRenderers",
    summary: "工具调用展示渲染器映射（diff/terminal/approval/json 内置或自定义组件）",
    signature: "AppToolRendererSpec[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.approvalRules",
    kind: "client-slot",
    name: "approvalRules",
    summary: "人机协同审批规则（HITL；argsMatch 声明式条件可在安装形态存活）",
    signature: "AppToolApprovalRule[]",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.resolvePresetQueries",
    kind: "client-slot",
    name: "resolvePresetQueries",
    summary: "推荐列表运行时解析插槽（异步 resolver，宿主按应用条件调用）",
    signature: "() => Promise<AppPresetQuery[]>",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "client.MessageBlockExtension",
    kind: "client-slot",
    name: "MessageBlockExtension",
    summary:
      "消息内容块扩展组件（ginkgo 围栏旁挂槽位；需与 uiSpecLibrary 联合声明，普通代码块/文本块不进槽位）",
    signature: "ComponentType<MessageBlockExtensionProps>",
    guideRef: "指南 §3",
    stability: "stable",
  },
] as const satisfies readonly ClientSlotEntry[];

type ClientSlotNames = (typeof CLIENT_SLOT_ENTRIES)[number]["name"];
export type _ClientSlotsCoverContract = AssertTrue<
  IsEqual<ClientSlotNames, keyof AppClientContract>
>;

// ---------- server 接缝（name 锚定 keyof AppServerContract） ----------

type ServerSeamEntry = CapabilityCatalogEntry & {
  kind: "server-seam";
  name: keyof AppServerContract;
};

const SERVER_SEAM_ENTRIES = [
  {
    id: "server.buildSystemPrompt",
    kind: "server-seam",
    name: "buildSystemPrompt",
    summary: "领域 System Prompt 生成器（应用自治；平台只追加注入防御段）",
    signature: "(ctx: AppServerContext) => Promise<string> | string",
    guideRef: "指南 §4.2（四接缝）",
    stability: "stable",
  },
  {
    id: "server.noApiKeyMessage",
    kind: "server-seam",
    name: "noApiKeyMessage",
    summary: "无 API Key 降级流文案（缺省由编排层供给中立引导）",
    signature: "string",
    guideRef: "指南 §4",
    stability: "stable",
  },
  {
    id: "server.summaryPromptBuilder",
    kind: "server-seam",
    name: "summaryPromptBuilder",
    summary: "会话摘要提示词构造器（结构子集类型，零 ai 依赖）",
    signature: "(opts: { covered; previousSummary?; appId? }) => string",
    guideRef: "指南 §4",
    stability: "stable",
  },
  {
    id: "server.getTools",
    kind: "server-seam",
    name: "getTools",
    summary:
      "应用工具集装配（领域工具全自持；plan 档副作用工具标 mutating；入参为 AppToolsContext——AppServerContext + 可选 warn 遥测出口，仅本接缝注入）",
    signature:
      "(ctx: AppToolsContext) => Promise<Record<string, unknown>> | Record<string, unknown>",
    guideRef: "指南 §4.2（四接缝）",
    stability: "stable",
  },
  {
    id: "server.toolPermissions",
    kind: "server-seam",
    name: "toolPermissions",
    summary: "工具 → 权限映射（配合 manifest.permissions；未声明的工具 default deny 丢弃）",
    signature: "Record<string, AppPermission>",
    guideRef: "指南 §4.9",
    stability: "stable",
  },
  {
    id: "server.actionPolicies",
    kind: "server-seam",
    name: "actionPolicies",
    summary: "actionName → ExecutionPolicy 显式映射——Plan 档未登记动作 policy-missing 拒，Build 档按 grants/approval 判定（执行策略模型：动作按副作用分 read-only/mutating，宿主按会话档位与权限裁决）",
    signature: "AppActionExecutionPolicies",
    guideRef: "指南 server 契约表 · actionPolicies 行（执行策略契约）",
    stability: "stable",
  },
  {
    id: "server.healthCheck",
    kind: "server-seam",
    name: "healthCheck",
    summary: "运行前健康检查（外部依赖探测归应用，宿主调用与展示）",
    signature: "(ctx: AppHealthCheckContext) => Promise<AppHealthCheckResult>",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
  {
    id: "server.checkEnvironment",
    kind: "server-seam",
    name: "checkEnvironment",
    summary: "安装/升级期环境校验（应用侧写探测，底座执行时机与守卫，非阻断）",
    signature: "(ctx: AppHealthCheckContext) => Promise<EnvCheckReport>",
    guideRef: "指南 §4.8.1",
    stability: "stable",
    // 覆写：安装/升级期执行（非逐轮），生命周期归会话/安装域
    fieldMeta: {
      producer: "host-authority",
      consumer: "platform",
      lifecycle: "per-session",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "server.deliverable",
    kind: "server-seam",
    name: "deliverable",
    summary: "交付物契约（finish_task 终态语义与证据标记）",
    signature: "AppDeliverableContract",
    guideRef: "指南 §4.2（四接缝）",
    stability: "stable",
  },
  {
    id: "server.requiresDataTools",
    kind: "server-seam",
    name: "requiresDataTools",
    summary: "数据库探查工具挂载标志位",
    signature: "boolean",
    guideRef: "指南 §4.3",
    stability: "stable",
  },
  {
    id: "server.needsWorkspace",
    kind: "server-seam",
    name: "needsWorkspace",
    summary: "声明需要会话工作区（宿主据此注入 ctx.workspace 沙箱上下文）",
    signature: "boolean",
    guideRef: "指南 §5",
    stability: "stable",
  },
  {
    id: "server.dispatchAction",
    kind: "server-seam",
    name: "dispatchAction",
    summary: "动作分发网关（工作台/设置面板的前后端专用指令；经 /api/apps/[appId]/action 转发）",
    signature: "(action, payload, ctx: AppActionContext) => Promise<unknown>",
    guideRef: "指南 §4.4",
    stability: "stable",
  },
  {
    id: "server.onSessionEnd",
    kind: "server-seam",
    name: "onSessionEnd",
    summary: "会话终止钩子（释放会话级资源；宿主吞错不阻塞删除）",
    signature: "(sessionId: string) => Promise<void>",
    guideRef: "指南 §4.5",
    stability: "stable",
    // 覆写：会话终止期执行（非逐轮）
    fieldMeta: {
      producer: "host-authority",
      consumer: "platform",
      lifecycle: "per-session",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "server.listArtifacts",
    kind: "server-seam",
    name: "listArtifacts",
    summary: "产物列表投影（供宿主产物面板/徽章计数平台级消费）",
    signature: "(ctx: AppWorkspaceContext) => Promise<AppArtifactItem[]> | AppArtifactItem[]",
    guideRef: "指南 §6",
    stability: "stable",
    // TASK-125 审计（真实漂移，待裁决）：summary 声称的宿主产物面板消费面
    // **未落地**——全仓零调用点（宿主无产物面板实现），故 consumer 如实登记
    // "none"。若宿主落地产物面板，改回 "platform" 时消费面探针（conformance
    // 测试）会自动要求真实调用点存在。
    fieldMeta: {
      producer: "host-authority",
      consumer: "none",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "server.refreshArtifact",
    kind: "server-seam",
    name: "refreshArtifact",
    summary: "活产物刷新（按应用语义重算产物数据，零 LLM compute-only）",
    signature: "(input: { artifactId }) => Promise<AppArtifactRefreshVerdict>",
    guideRef: "指南 §6",
    stability: "stable",
    // TASK-125 审计（真实漂移，待裁决）：同 server.listArtifacts——宿主消费
    // 面未落地，consumer 如实登记 "none"。
    fieldMeta: {
      producer: "host-authority",
      consumer: "none",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "server.httpHandlers",
    kind: "server-seam",
    name: "httpHandlers",
    summary: "应用自治 HTTP 路由面（宿主 catch-all 挂载 /api/apps/[appId]/ 命名空间）",
    signature: "AppHttpHandler[]",
    guideRef: "指南 §4.13",
    stability: "stable",
  },
  {
    id: "server.onTaskFinish",
    kind: "server-seam",
    name: "onTaskFinish",
    summary: "任务收尾钩子（fire-and-forget；契约唯一事实来源在 app-sdk）",
    signature: "(event: AppTaskFinishEvent) => Promise<void> | void",
    guideRef: "指南 §4.2（四接缝）",
    stability: "stable",
  },
  {
    id: "server.requiredCapabilities",
    kind: "server-seam",
    name: "requiredCapabilities",
    summary: "声明依赖的平台底层能力（词表 KNOWN_APP_CAPABILITIES，注册时逐项校验）",
    signature: "string[]",
    guideRef: "指南 §4.6",
    stability: "stable",
  },
] as const satisfies readonly ServerSeamEntry[];

type ServerSeamNames = (typeof SERVER_SEAM_ENTRIES)[number]["name"];
export type _ServerSeamsCoverContract = AssertTrue<
  IsEqual<ServerSeamNames, keyof AppServerContract>
>;

// ---------- 生命周期（name 锚定 keyof AppLifecycleContract） ----------

type LifecycleEntry = CapabilityCatalogEntry & {
  kind: "lifecycle";
  name: keyof AppLifecycleContract;
};

const LIFECYCLE_ENTRIES = [
  {
    id: "lifecycle.onInstall",
    kind: "lifecycle",
    name: "onInstall",
    summary: "安装时触发（准备目录/预置文件；可否决安装）",
    signature: "(ctx: AppInstallContext) => Promise<{ success: boolean; message?: string }>",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
  {
    id: "lifecycle.onUninstall",
    kind: "lifecycle",
    name: "onUninstall",
    summary: "卸载时触发（清理缓存/断开外部连接；失败不阻断卸载）",
    signature: "(ctx: AppInstallContext) => Promise<void>",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
  {
    id: "lifecycle.onUpdate",
    kind: "lifecycle",
    name: "onUpdate",
    summary: "更新时触发（数据/状态迁移；**要求幂等**——回滚只回滚代码树）",
    signature: "(ctx: AppInstallContext, fromVersion: string, toVersion: string) => Promise<void>",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
  {
    id: "lifecycle.onHealthCheck",
    kind: "lifecycle",
    name: "onHealthCheck",
    summary: "健康检查探针（第三方应用在 manifest 声明，注册时适配到 server.healthCheck）",
    signature: "(ctx: AppHealthCheckContext) => Promise<AppHealthCheckResult>",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
] as const satisfies readonly LifecycleEntry[];

type LifecycleNames = (typeof LIFECYCLE_ENTRIES)[number]["name"];
export type _LifecycleCoverContract = AssertTrue<
  IsEqual<LifecycleNames, keyof AppLifecycleContract>
>;

// ---------- manifest 声明面（name 锚定 keyof AppManifest） ----------

type ManifestFieldEntry = CapabilityCatalogEntry & {
  kind: "manifest-field";
  name: keyof AppManifest;
};

const MANIFEST_FIELD_ENTRIES = [
  {
    id: "manifest.id",
    kind: "manifest-field",
    name: "id",
    summary: "应用唯一 id（词汇 /^[a-z0-9][a-z0-9_-]{0,63}$/，多路径同正则校验）",
    guideRef: "指南 §2",
    stability: "stable",
  },
  {
    id: "manifest.name",
    kind: "manifest-field",
    name: "name",
    summary: "应用展示名",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "manifest.description",
    kind: "manifest-field",
    name: "description",
    summary: "简要描述（应用中心展示）",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "manifest.icon",
    kind: "manifest-field",
    name: "icon",
    summary: "图标标识（支持 Lucide 图标名）",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "manifest.version",
    kind: "manifest-field",
    name: "version",
    summary:
      "应用版本号（必须与 package.json version 一致；安装/更新握手与 ginkgo app validate 均校验，漂移即拒绝）",
    guideRef: "指南 §3.1",
    stability: "stable",
  },
  {
    id: "manifest.engines",
    kind: "manifest-field",
    name: "engines",
    summary: "平台版本范围声明（0.4 起必声明，未声明拒绝装载）",
    signature: "{ platform?: string }（semver 子集：>=a.b.c / ^a.b.c / 空格组合）",
    guideRef: "指南 §3.1（版本契约）",
    stability: "stable",
  },
  {
    id: "manifest.clientAbi",
    kind: "manifest-field",
    name: "clientAbi",
    summary: "客户端运行期 ABI（针对的 __GINKGO_RUNTIME__ 形状版本；0.4 起必声明）",
    signature: "number（只增不减）",
    guideRef: "指南 §3.1（版本契约）",
    stability: "stable",
  },
  {
    id: "manifest.package",
    kind: "manifest-field",
    name: "package",
    summary: "关联 npm 包名（必须与 package.json name 一致，安装器交叉校验防冒名）",
    guideRef: "指南 §3.1",
    stability: "stable",
  },
  {
    id: "manifest.category",
    kind: "manifest-field",
    name: "category",
    summary: "业务分类（应用中心分组）",
    guideRef: "指南 §3",
    stability: "stable",
  },
  {
    id: "manifest.tags",
    kind: "manifest-field",
    name: "tags",
    summary: "标签",
    guideRef: "指南 §3",
    stability: "stable",
    // TASK-125 审计（真实漂移，待裁决）：同 manifest.author——全仓零读取点，
    // consumer 如实登记 "none"。
    fieldMeta: {
      producer: "host-assembly",
      consumer: "none",
      lifecycle: "per-session",
      trustLevel: "host-normalized",
    },
  },
  {
    id: "manifest.author",
    kind: "manifest-field",
    name: "author",
    summary: "作者或团队",
    guideRef: "指南 §3",
    stability: "stable",
    // TASK-125 审计（真实漂移，待裁决）：全仓零读取点（安装器/注册表/应用
    // 中心均未消费）——consumer 如实登记 "none"。裁决二选一：应用中心展示
    // author（落消费面）或从 manifest 契约退役该字段。
    fieldMeta: {
      producer: "host-assembly",
      consumer: "none",
      lifecycle: "per-session",
      trustLevel: "host-normalized",
    },
  },
  {
    id: "manifest.clientEntry",
    kind: "manifest-field",
    name: "clientEntry",
    summary: "客户端 IIFE 入口（包内相对路径；宿主经 client-entry 路由下发，浏览器加载）",
    guideRef: "指南 §3.0（IIFE 通道）",
    since: "0.4.2",
    stability: "stable",
  },
  {
    id: "manifest.bundledDeps",
    kind: "manifest-field",
    name: "bundledDeps",
    summary: "产物自包含依赖清单（构建期断言锁死与实际内联面一致；安装器据此零安装）",
    signature: "string[]",
    guideRef: "指南 §4.10（出口形态）",
    stability: "stable",
  },
  {
    id: "manifest.permissions",
    kind: "manifest-field",
    name: "permissions",
    summary: "最小权限申请清单（未声明 = 安装即授予本机完整访问权，全权握手）",
    signature: "AppPermission[]",
    guideRef: "指南 §4.9",
    stability: "stable",
  },
  {
    id: "manifest.lifecycle",
    kind: "manifest-field",
    name: "lifecycle",
    summary: "生命周期钩子（onInstall/onUninstall/onUpdate/onHealthCheck）",
    guideRef: "指南 §4.8",
    stability: "stable",
  },
] as const satisfies readonly ManifestFieldEntry[];

type ManifestFieldNames = (typeof MANIFEST_FIELD_ENTRIES)[number]["name"];
export type _ManifestFieldsCoverContract = AssertTrue<
  IsEqual<ManifestFieldNames, keyof AppManifest>
>;

// ---------- 权限词表（Record 完整性强制） ----------

const PERMISSION_INFO: Record<AppPermission, { summary: string }> = {
  "datasources.read": { summary: "读取数据源配置与摘要" },
  "workspace.read": { summary: "读取会话工作区文件" },
  "workspace.write": { summary: "写入会话工作区文件" },
  "shell.execute": { summary: "执行终端命令" },
  "network.outbound": { summary: "发起出站网络请求" },
  "mcp.access": { summary: "访问 MCP 连接与工具" },
  "app.storage": { summary: "持久化应用私有数据（平台存储区）" },
  "mcp.tools": { summary: "消费 MCP 工具面（已启用 MCP 工具挂载进应用轮次）" },
};

const PERMISSION_ENTRIES: readonly CapabilityCatalogEntry[] = (
  Object.keys(PERMISSION_INFO) as AppPermission[]
).map((name) => ({
  id: `perm.${name}`,
  kind: "permission",
  name,
  summary: PERMISSION_INFO[name].summary,
  guideRef: "指南 §4.9",
  stability: "stable",
}));

// ---------- 平台底层能力（Record 完整性强制） ----------

const PLATFORM_CAPABILITY_INFO: Record<
  KnownAppCapability,
  { summary: string }
> = {
  workspace_sandbox: { summary: "会话级沙箱工作区（隔离目录与权限边界）" },
  filesystem: { summary: "文件系统读写原子工具" },
  bash: { summary: "终端命令执行" },
  browser: { summary: "浏览器自动化" },
  diagram: {
    summary: "架构/图表绘制（可选 python3 增强；完整边界由应用 healthCheck 探测）",
  },
  sql_query: { summary: "SQL 查询（数据源探查）" },
  chart_spec: { summary: "图表规格（ChartSpec DSL 契约）" },
  methodology: { summary: "方法论卡片（分析套路库）" },
  claude_design: { summary: "设计画布技能（Design canvas）" },
  claude_design_system: { summary: "设计系统技能（Design System）" },
  claude_data: { summary: "数据看板技能（本地数据集看板）" },
  zentao_cli: { summary: "禅道 CLI（项目管理数据访问）" },
  video_render: { summary: "视频渲染（HyperFrames）" },
  duckdb: { summary: "DuckDB 嵌入式分析数据库" },
};

const PLATFORM_CAPABILITY_ENTRIES: readonly CapabilityCatalogEntry[] =
  KNOWN_APP_CAPABILITIES.map((name) => ({
    id: `cap.${name}`,
    kind: "platform-capability" as const,
    name,
    summary: PLATFORM_CAPABILITY_INFO[name].summary,
    guideRef: "指南 §4.6",
    stability: "stable" as const,
    platformProvided: PLATFORM_PROVIDED_CAPABILITIES.includes(name),
  }));

// ---------- 运行时注入（无类型锚点：宿主面服务与上下文） ----------
// 本区条目逐条带显式 fieldMeta（TASK-125 逐条目消费面审计结论），不用 kind 基准。

const RUNTIME_INJECTION_ENTRIES = [
  {
    id: "runtime.__GINKGO_RUNTIME__",
    kind: "runtime-injection",
    name: "__GINKGO_RUNTIME__",
    summary: "宿主注入的客户端运行时（React 同一实例/locale；IIFE 经构建期 shim 消费，禁止自带第二份 React）",
    guideRef: "指南 §3.0（IIFE 通道）",
    stability: "stable",
    fieldMeta: {
      producer: "host-channel",
      // 客户端 IIFE 模板（ginkgo-cli templates clientRuntime）经 shim 消费
      consumer: "app-both",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.AppServerContext",
    kind: "runtime-injection",
    name: "AppServerContext",
    summary: "服务端契约入参（workspace/mode/confirm/locale/outputLocale/enabledSources/sessions/activeSources/schemaDigestText 等，随请求透传）",
    guideRef: "指南 §4.1（字段全景）",
    stability: "stable",
    fieldMeta: {
      producer: "host-authority",
      // analyzeRuntime 装配，buildSystemPrompt + getTools 双接缝消费
      consumer: "app-both",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.AppInstallContext",
    kind: "runtime-injection",
    name: "AppInstallContext",
    summary: "生命周期钩子入参（workspaceDir/configDir/pluginsDir）",
    guideRef: "指南 §4.8",
    stability: "stable",
    fieldMeta: {
      producer: "host-authority",
      // 安装器（packageManager）构造并在 onInstall/onUninstall/onUpdate 调用
      consumer: "platform",
      lifecycle: "per-session",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.actionGateway",
    kind: "runtime-injection",
    name: "actionGateway",
    summary: "POST /api/apps/[appId]/action——dispatchAction 的宿主网关（校验已注册/已启用后转发）",
    guideRef: "指南 §4.4",
    stability: "stable",
    fieldMeta: {
      producer: "host-route",
      // 网关校验后转发给应用 dispatchAction（应用消费转发调用）
      consumer: "app-both",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.httpMount",
    kind: "runtime-injection",
    name: "httpMount",
    summary: "/api/apps/[appId]/[...path]——httpHandlers 的宿主 catch-all 挂载命名空间",
    guideRef: "指南 §4.13",
    stability: "stable",
    fieldMeta: {
      producer: "host-route",
      // catch-all 路由匹配后调用应用 httpHandlers
      consumer: "app-both",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.clientEntryRoute",
    kind: "runtime-injection",
    name: "clientEntryRoute",
    summary: "GET /api/apps/[appId]/client-entry——客户端 IIFE 下发通道（manifest.clientEntry 指向的产物）",
    guideRef: "指南 §3.0",
    stability: "stable",
    fieldMeta: {
      producer: "host-route",
      // 浏览器加载客户端 IIFE 产物（应用客户端面消费）
      consumer: "app-both",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.artifactPanel",
    kind: "runtime-injection",
    name: "artifactPanel",
    summary: "产物面板与徽章计数（消费 listArtifacts/refreshArtifact 投影）",
    guideRef: "指南 §6",
    stability: "stable",
    // TASK-125 审计（真实漂移，待裁决）：宿主产物面板 UI 未实现（server.
    // listArtifacts/refreshArtifact 同样零调用点）——consumer 如实登记 "none"。
    fieldMeta: {
      producer: "host-authority",
      consumer: "none",
      lifecycle: "per-session",
      trustLevel: "platform-authority",
    },
  },
  {
    id: "runtime.AppResolutionContext.warn",
    kind: "runtime-injection",
    name: "warn",
    summary:
      "平台遥测告警出口（DEC-1798185079292④ 契约化）：llm 装配期创建，宿主经 getTools 通道注入 AppToolsContext.warn；应用工具装配期异常经此入遥测事件流",
    signature: "(code: string, detail: string) => void",
    guideRef: "指南 §4.2（四接缝）",
    stability: "stable",
    fieldMeta: {
      // llm turnAssembly 装配期创建回调（遥测事件 type: "warn"）
      producer: "host-channel",
      // 契约指定消费面 = getTools 接缝应用侧；宿主注入链三点审计通过
      // （llm contracts 声明 / turnAssembly 工厂 / analyzeRuntime 注入）。
      // 注：应用侧读者当前为 0（见 TASK-125 报告待裁决项）。
      consumer: "app-tools",
      lifecycle: "per-turn",
      trustLevel: "platform-authority",
    },
  },
] as const satisfies readonly CapabilityCatalogEntry[];

// ---------- 汇总 ----------

/**
 * kind 级 FieldMeta 基准（TASK-125 全量消费面 grep 审计后的约定映射）。
 *
 * 词表复用 contracts/context.ts 的 FieldMeta（O4，只读引用），按扩展点语义适配：
 * - `producer` = 平台侧把数据/调用供给到该扩展点的位置（声明面条目 = 装配期
 *   收集进注册表 → host-assembly；接缝/钩子 = 宿主编排层发起 → host-authority；
 *   通道对象 = 宿主按声明注入 → host-channel）；
 * - `consumer` = 运行时消费方（client-slot/manifest/permission 供宿主消费 →
 *   platform；平台能力供应用工具面组合消费 → app-tools；接缝由宿主编排层
 *   唯一调用 → platform）；
 * - `lifecycle` = per-turn（逐轮请求态）/ per-session（声明态、安装/会话域）；
 * - `trustLevel` = platform-authority（平台权威供给/权威判定）/ host-normalized
 *   （宿主注册校验归一后形状可信）。
 *
 * 条目真实消费面与基准不符时逐条覆写（见各条目 fieldMeta 注释）；消费点
 * 存在性探针在 capabilityCatalog.conformance.test.ts 机器常驻复核（缺失即红）。
 */
const KIND_FIELD_META: Record<CapabilityKind, FieldMeta> = {
  "client-slot": {
    producer: "host-assembly",
    consumer: "platform",
    lifecycle: "per-session",
    trustLevel: "host-normalized",
  },
  "server-seam": {
    producer: "host-authority",
    consumer: "platform",
    lifecycle: "per-turn",
    trustLevel: "platform-authority",
  },
  lifecycle: {
    producer: "host-authority",
    consumer: "platform",
    lifecycle: "per-session",
    trustLevel: "platform-authority",
  },
  "manifest-field": {
    producer: "host-assembly",
    consumer: "platform",
    lifecycle: "per-session",
    trustLevel: "host-normalized",
  },
  "platform-capability": {
    producer: "host-assembly",
    consumer: "app-tools",
    lifecycle: "per-session",
    trustLevel: "platform-authority",
  },
  permission: {
    producer: "host-assembly",
    consumer: "platform",
    lifecycle: "per-session",
    trustLevel: "platform-authority",
  },
  "runtime-injection": {
    producer: "host-channel",
    consumer: "platform",
    lifecycle: "per-turn",
    trustLevel: "platform-authority",
  },
};

/**
 * kind 级审计状态：本卡（TASK-125）对该 kind 全部条目做过逐条消费面 grep
 * 审计 → 缺省 provenance "audited"；审计明细由 conformance 测试探针机器
 * 常驻复核。未列入的 kind（新增 kind）缺省 "unaudited"。
 */
const KIND_AUDITED: ReadonlySet<CapabilityKind> = new Set<CapabilityKind>([
  "client-slot",
  "server-seam",
  "lifecycle",
  "manifest-field",
  "platform-capability",
  "permission",
  "runtime-injection",
]);

export const CAPABILITY_CATALOG: readonly CapabilityCatalogEntry[] = [
  ...CLIENT_SLOT_ENTRIES,
  ...SERVER_SEAM_ENTRIES,
  ...LIFECYCLE_ENTRIES,
  ...MANIFEST_FIELD_ENTRIES,
  ...PERMISSION_ENTRIES,
  ...PLATFORM_CAPABILITY_ENTRIES,
  ...RUNTIME_INJECTION_ENTRIES,
].map((entry: CapabilityCatalogEntry) => ({
  ...entry,
  // kind 基准补齐（条目显式覆写优先）；审计状态 kind 级缺省 + 条目覆写
  fieldMeta: entry.fieldMeta ?? KIND_FIELD_META[entry.kind],
  provenance:
    entry.provenance ?? (KIND_AUDITED.has(entry.kind) ? "audited" : "unaudited"),
}));

/** 按 kind 分组（ginkgo capabilities 渲染与 CONTRACT.md 生成共用） */
export function groupCatalogByKind(
  catalog: readonly CapabilityCatalogEntry[] = CAPABILITY_CATALOG
): Record<CapabilityKind, CapabilityCatalogEntry[]> {
  const groups = {} as Record<CapabilityKind, CapabilityCatalogEntry[]>;
  for (const entry of catalog) {
    (groups[entry.kind] ??= []).push(entry);
  }
  return groups;
}

/** 按稳定 id 查单条（ginkgo capabilities <id> 消费） */
export function findCatalogEntry(
  id: string
): CapabilityCatalogEntry | undefined {
  return CAPABILITY_CATALOG.find((entry) => entry.id === id);
}

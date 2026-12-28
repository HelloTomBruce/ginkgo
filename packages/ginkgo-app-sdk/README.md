# @ginkgolab/app-sdk

**L0 协议层**：Ginkgo 平台的应用契约唯一事实来源。定义应用包的完整形态（manifest、客户端插槽、服务端接缝、产物协议、消息区扩展），宿主与应用双向只依赖本包类型，互不感知。

## 快速使用

```ts
import { defineApp } from "@ginkgolab/app-sdk";

export const myAppPackage = defineApp({
  manifest: {
    id: "my-app",          // 小写字母数字与 - _（1~64 位）
    name: "我的应用",
    description: "一句话定位",
    icon: "Sparkles",
  },
  client: {
    welcomeMessage: "你好！我是……（必填，defineApp 强制校验）",
    presetQueries: [{ text: "推荐问题", category: "分类" }],
    // —— 以下全部可选，按需声明 ——
    WorkspaceComponent: MyWorkspace,        // 右侧工作台插槽
    workspaceMount: true,                   // 支持挂载本地文件夹
    InputAccessoryComponent: MyPicker,      // 输入栏挂件插槽
    sidebarTabs: [{ key: "presets", label: "推荐" }],
    sidebarQuickActions: [{ key: "help", label: "帮助", Component: HelpModal }],
    settingsSections: [{ key: "mapping", label: "跨源映射", Component: MappingSettings }],
    uiSpecLibrary: myLibrary,               // UiSpec 组件库（```ginkgo 围栏渲染门控）
    MessageBlockExtension: MyBlockExtension, // 消息内容块扩展（应用自绘块旁操作条）
    messageExtensions: {
      planConfirm: { patterns: ["请确认以下方案"], label: "开始执行", actionPrompt: "……" },
      completion: { title: "任务已完成", buttonLabel: "生成报告", actionPrompt: "……" },
      toolSettledHint: "工具执行完成，正在组织回复...",
    },
    resolvePresetQueries: async () => runtimePresets,
  },
  server: {
    buildSystemPrompt: (ctx) => "...",
    getTools: (ctx) => createSandboxTools({ sandboxDir: ctx.workspace!.sandboxDir }),
    needsWorkspace: true,           // 宿主注入 ctx.workspace
    requiredCapabilities: ["workspace_sandbox"],
    listArtifacts: (ctx) => [...],
    refreshArtifact: async ({ artifactId }) => ({ ok: true, payload: "..." }),
  },
});
```

## 契约面全景

### 客户端插槽（`AppClientContract`）

| 字段 | 说明 |
| --- | --- |
| `welcomeMessage`（必填） | 应用自治欢迎语（宿主兜底文案领域中立，仅防 registry 异常形态） |
| `presetQueries` / `resolvePresetQueries` | 静态推荐 / 运行时解析插槽（异步 resolver，宿主 effect 按应用条件调用） |
| `WorkspaceComponent` | 右侧工作台插槽（`AppWorkspaceProps`：data/request/onClose/onAction/isExpanded/onToggleExpand） |
| `workspaceMount` | 侧栏「选择文件夹」挂载按钮开关 |
| `InputAccessoryComponent` | 输入栏挂件插槽 |
| `sidebarTabs` | 扩展 Tab（`presets` key 缺省借宿主内置推荐面板，其余须 `Component` 自治渲染；面板组件收到 `request`/`notify`） |
| `sidebarQuickActions` | 快捷操作：`onClick` 自治 / `Component` 弹层插槽（`AppQuickActionModalProps`：open/onClose/onSelectPrompt/request，图标可选 `AppSidebarQuickActionIcon`） |
| `settingsSections` | 设置中心应用分区（`AppSettingsSectionProps`：appId + 宿主签发的带鉴权 request），即时保存语义；平台级配置归宿主，不在此声明 |
| `uiSpecLibrary` | UiSpec 组件库实例（`createLibrary()` 产物，v0.5 自 `dashboardLibrary` 改名）——声明后宿主开启 ` ```ginkgo ` 围栏提取与渲染；未声明则代码块按 Markdown 正文显示。**仅内置应用可在此声明**：运行时对象含函数、无法经 `GET /api/apps` 的 JSON 投影下发，npm 分发应用须由 `clientEntry` 的 IIFE 导出同名 `uiSpecLibrary` |
| `MessageBlockExtension` | 消息内容块扩展组件（领域中立通用槽位）：宿主在每个 ` ```ginkgo ` 围栏块旁渲染（Props = `MessageBlockExtensionProps`：块内容 + request/notify/onPrint + 会话上下文），应用按 kind/language 自绘操作条；未声明则不渲染（v0.5 起宿主内置看板工具条已移除，收藏/导出等归应用自持） |
| `clientEntry` | npm 分发应用的客户端入口（包内相对路径）——IIFE + globalName `__GINKGO_PLUGIN__`，可导出 `AppClientRuntimeExports` 运行期插槽（`WorkspaceComponent`/`uiSpecLibrary`/`MessageBlockExtension`/`sidebarTabs`/`sidebarQuickActions`/`settingsSections`/`toolRenderers`/`approvalRules` 等）；`react`/`react/jsx-runtime`/`@openuidev/react-lang` 走 `window.__GINKGO_RUNTIME__` 的宿主实例 |
| `bundledDeps` | 产物自包含依赖清单（**安装态供给契约**）：枚举 server/install 产物已内联的包名（= `dependencies` 减去产物里仍是外部 import 的包）。安装器据此判定「产物已自包含 → 零安装」（不下载不 symlink）；`@ginkgolab/app-build` 构建期断言锁死声明与产物实际内联面一致（不一致构建失败）。未声明 = 旧包：所有依赖按白名单/runtime 或 registry 通道供给（向后兼容） |
| `messageExtensions` | 消息区扩展：`planConfirm`（patterns 子串匹配确认按钮）/ `completion`（finish_task 总结卡）/ `toolSettledHint`（工具完成过渡文案） |
| `hasWorkspace` / `hasInputAccessory` / `workspaceTitle` | 标志位与文案 |

> `uiSpecLibrary` / `clientEntry` 的完整用法（组件库双面构造、npm 分发的两条必做、
> DSL 语法约束）见 [docs/ui-spec-rendering-spec.md](../../docs/ui-spec-rendering-spec.md)。

### 服务端接缝（`AppServerContract`）

| 字段 | 说明 |
| --- | --- |
| `buildSystemPrompt(ctx)` | 应用自治 system prompt（ctx.mode 三模式分发） |
| `getTools(ctx)` | 应用自治工具装配（建议消费 `@ginkgolab/sandbox` 等能力包） |
| `needsWorkspace` | 声明需要会话沙箱 → 宿主解析并注入 `ctx.workspace` |
| `requiresDataTools` / `requiredCapabilities` | 数据工具挂载 / 平台能力依赖声明 |
| `listArtifacts` / `refreshArtifact` | 产物协议（平台产物面板与零 LLM 刷新） |

### 运行时上下文（`AppServerContext`）

`appId` / `sessionId` / `workspace`（`AppWorkspaceContext`：sandboxDir + customRootDir）/ `mode`（direct|plan|execute）/ `messages` / `userQuery` / `enabledSources` / `activeSources` / `sessions`（`AppSessionContextChannel`：上下文元数据读写通道）/ `schemaDigestText` / `methodologyText` 等。

### 其他协议类型

- `AppSessionContextMeta`：会话上下文元数据（lastPromptTokens 锚点 / summary 缓存 / pendingPlan 等）
- `AppDeliverableContract`：finish_task 终态交付物契约（编排层消费）
- `AppPresetQuery` / `AppMessageExtensions` / `AppSidebarTabSpec` / `AppSidebarQuickActionSpec` / `AppQuickActionModalProps` / `AppSidebarQuickActionIcon` / `MessageBlockExtensionProps`

## 能力目录（`CAPABILITY_CATALOG`）

契约面的**结构化速查层**：把「类型 + JSDoc」里的扩展点知识显式化为机器可读数据（88 条：client 插槽 / server 接缝 / 生命周期 / manifest 声明面 / 平台能力 / 权限 / 运行时注入），每条带 `id`、一句话说明、签名速览与接入指南锚点。

- **键集合相等性守卫**：client/server/lifecycle/manifest 条目名与对应契约 `keyof` 在类型层逐项相等——契约新增接缝而目录未登记，typecheck 直接失败；
- 消费方：`ginkgo capabilities`（CLI 自省，含 `--json`）、`ginkgo create` 生成的 `CONTRACT.md`、两份接入指南的能力速查矩阵（守卫测试防漂移）；
- 查询助手：`groupCatalogByKind()` / `findCatalogEntry(id)`。

## 设计约束（底座原则 #1 契约先行）

- 新交互扩展**先加本包契约字段，再让宿主按声明渲染**——宿主区分应用的判断只能消费声明数据（布尔/枚举/子串 pattern），禁止 appId 比较、话术正则、硬编码文案；
- 本包只含类型与 `defineApp` 校验，零运行时依赖（不 import ai/harness-core/宿主）；
- 应用包经 `defineApp` 声明（id 形态与 welcomeMessage 必填在此强制）。

接入全景见 [docs/app-integration-guide.md](../../docs/app-integration-guide.md)。


## 权限声明与工具门禁（权限模型 v2 · strict default-deny）

应用申请能力、宿主执行门禁，**default deny**：`manifest.permissions` 声明申请（安装期
确认后物化为用户授权 grants），`server.toolPermissions` 声明「工具名 → 所需权限」。
宿主只做集合判定，不猜工具语义；**运行时判定源是 grants（用户授权），不是 manifest**。

```ts
export default defineApp({
  manifest: {
    id: "my-app",
    name: "我的应用",
    description: "…",
    icon: "Bot",
    // 申请（安装时向用户展示并二次确认，确认后物化为 grants）
    permissions: ["datasources.read", "workspace.write"],
  },
  server: {
    // 工具 → 所需权限；未在此声明的工具**不会被挂载**（policy-missing）
    toolPermissions: {
      my_query: "datasources.read",
      my_write: "workspace.write",
    },
    getTools: () => ({ my_query, my_write }),
  },
});
```

| 情况 | 宿主行为 |
| --- | --- |
| trust 豁免通道（platform-seed / dev-workspace / dev-link） | 豁免剥离（信任来自通道身份，宿主装配面裁决，本模块不做通道推断） |
| 工具未写入 `toolPermissions` | 丢弃（`policy-missing`，default deny） |
| 已映射但所需权限不在 grants | 丢弃（`permission-not-granted`） |
| grants.fullAccess = true | 全权通配 |

可用的权限值见 `APP_PERMISSION_LABELS`；`filterToolsByPermission()` 与
`diffUnacknowledgedPermissions()` 是本模型的公开纯函数（L0 不读宿主存储，grants 视图
由宿主装配面传入；拒绝原因走 `ExecutionRejectionCode` 七值枚举）。

## 健康检查（`server.healthCheck`）

外部 CLI/服务类依赖由**应用自己探测**，宿主只调用与展示——平台层不持有「能力 → 命令」映射。

```ts
server: {
  healthCheck: async () => ({
    healthy: false,
    status: "missing_deps",                 // ready | degraded | missing_deps
    missingCapabilities: ["cli:my-cli"],
    remediationGuide: "npm install -g my-cli",
    message: "缺少 my-cli，导出功能不可用",
  }),
}
```

放在 `server` 而非 `manifest`：manifest 会被客户端组件链引用，而探测通常依赖
`node:child_process`。第三方应用若写在 `manifest.lifecycle.onHealthCheck`，
注册时会被适配到 `server.healthCheck`（运行时只有一条调用路径）。
宿主侧结果缓存 30s。


## License

MIT © 2026 Ginkgo contributors — 完整条款见包内 `LICENSE`（或仓库根 `LICENSE`）。

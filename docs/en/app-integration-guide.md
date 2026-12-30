# Ginkgo Platform App Integration Guide

> Applicable version: after the platform consolidation (llm domain-neutralization + the artifact protocol).
> This document is the **single authoritative entry point** for adding/integrating a Ginkgo platform app,
> explained through two instances: analytics (the deep app) and general (the light app).
> The single source of truth for protocol types: `packages/ginkgo-app-sdk/src/types.ts`
> (barrel entry; internally split by domain into six `src/contracts/` modules — manifest /
> client / server / workspace / artifacts / turn — import paths are unaffected).
> For the evolution roadmap of platform-side capability package extensions and third-party app
> distribution, see the [Platform Ecosystem Roadmap](/en/platform-ecosystem-roadmap).

**Capability quick reference**: the table below enumerates every capability an app can
consume and every extension point it can declare. It is generated from
`CAPABILITY_CATALOG` in `@ginkgolab/app-sdk` and machine-synced with the code contracts
(the same data is queryable via `ginkgo capabilities [--json]` on the terminal).
Entry ids are the canonical interface; descriptions are kept in Chinese as the single
source wording.

<!-- CAPABILITY-MATRIX:START（由 CAPABILITY_CATALOG 生成；守卫测试比对漂移，勿手改本区） -->
| 条目 id | 类别 | 说明 | 规范 |
| --- | --- | --- | --- |
| `client.welcomeMessage` | 客户端插槽 | 新会话默认欢迎语（必填，宿主兜底欢迎语仅防 registry 异常形态） | 指南 §3 |
| `client.defaultSessionTitle` | 客户端插槽 | 新会话默认标题（未声明时宿主兜底「新建会话」） | 指南 §3 |
| `client.appName` | 客户端插槽 | 应用显示名（i18n 覆盖：宿主按 messages[locale] 解析） | 指南 §3 |
| `client.appDescription` | 客户端插槽 | 应用描述（i18n 覆盖） | 指南 §3 |
| `client.appCategory` | 客户端插槽 | 应用分类（i18n 覆盖） | 指南 §3 |
| `client.presetQueries` | 客户端插槽 | 推荐场景问题列表（静态；运行时合并见 resolvePresetQueries） | 指南 §3 |
| `client.messages` | 客户端插槽 | 界面文案多语言覆盖层（宿主渲染字段；解析序 messages[locale] ?? 扁平字段） | 指南 §3（i18n-plan §4） |
| `client.defaultInteractionMode` | 客户端插槽 | 默认交互模式（plan 规划 / build 直构；缺省 plan） | 指南 §3 |
| `client.streamingHint` | 客户端插槽 | 围栏块流式生成期间渲染器顶部状态条文案 | 指南 §3 |
| `client.WorkspaceComponent` | 客户端插槽 | 右侧工作台插槽组件（未声明 = 纯对话居中，无右侧栏） | 指南 §3 / §3.0（IIFE 通道） |
| `client.InputAccessoryComponent` | 客户端插槽 | 输入框辅助挂件插槽组件（如数据源选择器） | 指南 §3 / §3.0（IIFE 通道） |
| `client.hasWorkspace` | 客户端插槽 | 工作区支持标志位（快速判定） | 指南 §3 |
| `client.workspaceTitle` | 客户端插槽 | 工作台标题 | 指南 §3 |
| `client.hasInputAccessory` | 客户端插槽 | 输入栏辅助挂件支持标志位 | 指南 §3 |
| `client.sidebarTabs` | 客户端插槽 | 侧边栏扩展 Tab 列表 | 指南 §3 |
| `client.sidebarQuickActions` | 客户端插槽 | 侧边栏底部操作列表 | 指南 §3 |
| `client.settingsSections` | 客户端插槽 | 设置中心应用分区（领域自有配置界面；平台级配置不在此声明） | 指南 §3 |
| `client.uiSpecLibrary` | 客户端插槽 | UiSpec 组件库声明（声明才启用围栏块渲染；未声明则代码块按 Markdown 正文渲染） | 指南 §3 / §3.1（UiSpec 围栏） |
| `client.workspaceMount` | 客户端插槽 | 会话挂载本地文件夹为工作区（侧栏「选择文件夹」渲染开关） | 指南 §3 |
| `client.messageExtensions` | 客户端插槽 | 消息区扩展（规划确认兜底/终态闭环卡/过渡文案），宿主零应用语义渲染 | 指南 §3 |
| `client.toolRenderers` | 客户端插槽 | 工具调用展示渲染器映射（diff/terminal/approval/json 内置或自定义组件） | 指南 §3 |
| `client.approvalRules` | 客户端插槽 | 人机协同审批规则（HITL；argsMatch 声明式条件可在安装形态存活） | 指南 §3 |
| `client.resolvePresetQueries` | 客户端插槽 | 推荐列表运行时解析插槽（异步 resolver，宿主按应用条件调用） | 指南 §3 |
| `client.MessageBlockExtension` | 客户端插槽 | 消息内容块扩展组件（ginkgo 围栏旁挂槽位；需与 uiSpecLibrary 联合声明，普通代码块/文本块不进槽位） | 指南 §3 |
| `server.buildSystemPrompt` | 服务端接缝 | 领域 System Prompt 生成器（应用自治；平台只追加注入防御段） | 指南 §4.2（四接缝） |
| `server.noApiKeyMessage` | 服务端接缝 | 无 API Key 降级流文案（缺省由编排层供给中立引导） | 指南 §4 |
| `server.summaryPromptBuilder` | 服务端接缝 | 会话摘要提示词构造器（结构子集类型，零 ai 依赖） | 指南 §4 |
| `server.getTools` | 服务端接缝 | 应用工具集装配（领域工具全自持；plan 档副作用工具标 mutating；入参为 AppToolsContext——AppServerContext + 可选 warn 遥测出口，仅本接缝注入） | 指南 §4.2（四接缝） |
| `server.toolPermissions` | 服务端接缝 | 工具 → 权限映射（配合 manifest.permissions；未声明的工具 default deny 丢弃） | 指南 §4.9 |
| `server.actionPolicies` | 服务端接缝 | actionName → ExecutionPolicy 显式映射——Plan 档未登记动作 policy-missing 拒，Build 档按 grants/approval 判定（执行策略模型：动作按副作用分 read-only/mutating，宿主按会话档位与权限裁决） | 指南 server 契约表 · actionPolicies 行（执行策略契约） |
| `server.healthCheck` | 服务端接缝 | 运行前健康检查（外部依赖探测归应用，宿主调用与展示） | 指南 §4.8 |
| `server.checkEnvironment` | 服务端接缝 | 安装/升级期环境校验（应用侧写探测，底座执行时机与守卫，非阻断） | 指南 §4.8.1 |
| `server.deliverable` | 服务端接缝 | 交付物契约（finish_task 终态语义与证据标记） | 指南 §4.2（四接缝） |
| `server.requiresDataTools` | 服务端接缝 | 数据库探查工具挂载标志位 | 指南 §4.3 |
| `server.needsWorkspace` | 服务端接缝 | 声明需要会话工作区（宿主据此注入 ctx.workspace 沙箱上下文） | 指南 §5 |
| `server.dispatchAction` | 服务端接缝 | 动作分发网关（工作台/设置面板的前后端专用指令；经 /api/apps/[appId]/action 转发） | 指南 §4.4 |
| `server.onSessionEnd` | 服务端接缝 | 会话终止钩子（释放会话级资源；宿主吞错不阻塞删除） | 指南 §4.5 |
| `server.listArtifacts` | 服务端接缝 | 产物列表投影（供宿主产物面板/徽章计数平台级消费） | 指南 §6 |
| `server.refreshArtifact` | 服务端接缝 | 活产物刷新（按应用语义重算产物数据，零 LLM compute-only） | 指南 §6 |
| `server.httpHandlers` | 服务端接缝 | 应用自治 HTTP 路由面（宿主 catch-all 挂载 /api/apps/[appId]/ 命名空间） | 指南 §4.13 |
| `server.onTaskFinish` | 服务端接缝 | 任务收尾钩子（fire-and-forget；契约唯一事实来源在 app-sdk） | 指南 §4.2（四接缝） |
| `server.requiredCapabilities` | 服务端接缝 | 声明依赖的平台底层能力（词表 KNOWN_APP_CAPABILITIES，注册时逐项校验） | 指南 §4.6 |
| `lifecycle.onInstall` | 生命周期 | 安装时触发（准备目录/预置文件；可否决安装） | 指南 §4.8 |
| `lifecycle.onUninstall` | 生命周期 | 卸载时触发（清理缓存/断开外部连接；失败不阻断卸载） | 指南 §4.8 |
| `lifecycle.onUpdate` | 生命周期 | 更新时触发（数据/状态迁移；**要求幂等**——回滚只回滚代码树） | 指南 §4.8 |
| `lifecycle.onHealthCheck` | 生命周期 | 健康检查探针（第三方应用在 manifest 声明，注册时适配到 server.healthCheck） | 指南 §4.8 |
| `manifest.id` | manifest 声明 | 应用唯一 id（词汇 /^[a-z0-9][a-z0-9_-]{0,63}$/，多路径同正则校验） | 指南 §2 |
| `manifest.name` | manifest 声明 | 应用展示名 | 指南 §3 |
| `manifest.description` | manifest 声明 | 简要描述（应用中心展示） | 指南 §3 |
| `manifest.icon` | manifest 声明 | 图标标识（支持 Lucide 图标名） | 指南 §3 |
| `manifest.version` | manifest 声明 | 应用版本号（必须与 package.json version 一致；安装/更新握手与 ginkgo app validate 均校验，漂移即拒绝） | 指南 §3.1 |
| `manifest.engines` | manifest 声明 | 平台版本范围声明（0.4 起必声明，未声明拒绝装载） | 指南 §3.1（版本契约） |
| `manifest.clientAbi` | manifest 声明 | 客户端运行期 ABI（针对的 __GINKGO_RUNTIME__ 形状版本；0.4 起必声明） | 指南 §3.1（版本契约） |
| `manifest.package` | manifest 声明 | 关联 npm 包名（必须与 package.json name 一致，安装器交叉校验防冒名） | 指南 §3.1 |
| `manifest.category` | manifest 声明 | 业务分类（应用中心分组） | 指南 §3 |
| `manifest.tags` | manifest 声明 | 标签 | 指南 §3 |
| `manifest.author` | manifest 声明 | 作者或团队 | 指南 §3 |
| `manifest.clientEntry` | manifest 声明 | 客户端 IIFE 入口（包内相对路径；宿主经 client-entry 路由下发，浏览器加载） | 指南 §3.0（IIFE 通道） |
| `manifest.bundledDeps` | manifest 声明 | 产物自包含依赖清单（构建期断言锁死与实际内联面一致；安装器据此零安装） | 指南 §4.10（出口形态） |
| `manifest.permissions` | manifest 声明 | 最小权限申请清单（未声明 = 安装即授予本机完整访问权，全权握手） | 指南 §4.9 |
| `manifest.lifecycle` | manifest 声明 | 生命周期钩子（onInstall/onUninstall/onUpdate/onHealthCheck） | 指南 §4.8 |
| `cap.workspace_sandbox` | 平台能力 | 会话级沙箱工作区（隔离目录与权限边界）（宿主内置） | 指南 §4.6 |
| `cap.filesystem` | 平台能力 | 文件系统读写原子工具（宿主内置） | 指南 §4.6 |
| `cap.bash` | 平台能力 | 终端命令执行（宿主内置） | 指南 §4.6 |
| `cap.browser` | 平台能力 | 浏览器自动化（宿主内置） | 指南 §4.6 |
| `cap.diagram` | 平台能力 | 架构/图表绘制（可选 python3 增强；完整边界由应用 healthCheck 探测） | 指南 §4.6 |
| `cap.sql_query` | 平台能力 | SQL 查询（数据源探查）（宿主内置） | 指南 §4.6 |
| `cap.chart_spec` | 平台能力 | 图表规格（ChartSpec DSL 契约）（宿主内置） | 指南 §4.6 |
| `cap.methodology` | 平台能力 | 方法论卡片（分析套路库）（宿主内置） | 指南 §4.6 |
| `cap.claude_design` | 平台能力 | 设计画布技能（Design canvas） | 指南 §4.6 |
| `cap.claude_design_system` | 平台能力 | 设计系统技能（Design System） | 指南 §4.6 |
| `cap.claude_data` | 平台能力 | 数据看板技能（本地数据集看板） | 指南 §4.6 |
| `cap.zentao_cli` | 平台能力 | 禅道 CLI（项目管理数据访问） | 指南 §4.6 |
| `cap.video_render` | 平台能力 | 视频渲染（HyperFrames） | 指南 §4.6 |
| `cap.duckdb` | 平台能力 | DuckDB 嵌入式分析数据库（宿主内置） | 指南 §4.6 |
| `perm.datasources.read` | 权限 | 读取数据源配置与摘要 | 指南 §4.9 |
| `perm.workspace.read` | 权限 | 读取会话工作区文件 | 指南 §4.9 |
| `perm.workspace.write` | 权限 | 写入会话工作区文件 | 指南 §4.9 |
| `perm.shell.execute` | 权限 | 执行终端命令 | 指南 §4.9 |
| `perm.network.outbound` | 权限 | 发起出站网络请求 | 指南 §4.9 |
| `perm.mcp.access` | 权限 | 访问 MCP 连接与工具 | 指南 §4.9 |
| `perm.app.storage` | 权限 | 持久化应用私有数据（平台存储区） | 指南 §4.9 |
| `perm.mcp.tools` | 权限 | 消费 MCP 工具面（已启用 MCP 工具挂载进应用轮次） | 指南 §4.9 |
| `runtime.__GINKGO_RUNTIME__` | 运行时注入 | 宿主注入的客户端运行时（React 同一实例/locale；IIFE 经构建期 shim 消费，禁止自带第二份 React） | 指南 §3.0（IIFE 通道） |
| `runtime.AppServerContext` | 运行时注入 | 服务端契约入参（workspace/mode/confirm/locale/outputLocale/enabledSources/sessions/activeSources/schemaDigestText 等，随请求透传） | 指南 §4.1（字段全景） |
| `runtime.AppInstallContext` | 运行时注入 | 生命周期钩子入参（workspaceDir/configDir/pluginsDir） | 指南 §4.8 |
| `runtime.actionGateway` | 运行时注入 | POST /api/apps/[appId]/action——dispatchAction 的宿主网关（校验已注册/已启用后转发） | 指南 §4.4 |
| `runtime.httpMount` | 运行时注入 | /api/apps/[appId]/[...path]——httpHandlers 的宿主 catch-all 挂载命名空间 | 指南 §4.13 |
| `runtime.clientEntryRoute` | 运行时注入 | GET /api/apps/[appId]/client-entry——客户端 IIFE 下发通道（manifest.clientEntry 指向的产物） | 指南 §3.0 |
| `runtime.artifactPanel` | 运行时注入 | 产物面板与徽章计数（消费 listArtifacts/refreshArtifact 投影） | 指南 §6 |
| `runtime.AppResolutionContext.warn` | 运行时注入 | 平台遥测告警出口（DEC-1798185079292④ 契约化）：llm 装配期创建，宿主经 getTools 通道注入 AppToolsContext.warn；应用工具装配期异常经此入遥测事件流 | 指南 §4.2（四接缝） |
<!-- CAPABILITY-MATRIX:END -->

## 1. Platform Architecture Overview

```text
┌────────────────────────────────────────────────────────────────────────────────┐
│ Host shell layer src/ (app-agnostic)                                           │
│ ChatDashboard · AppSwitcher · ChatSidebar · MessageList ·                      │
│ /api/analyze · /api/apps/* (action/http/install) · proxy · sessions           │
├────────────────────────────────────────────────────────────────────────────────┤
│ App plugin layer packages/apps/* (protocol: @ginkgolab/app-sdk)                │
│   app-analytics / app-general / app-design / app-ppt / app-video              │
│   (uniform npm install form; dev: client index + server install)              │
├────────────────────────────────────────────────────────────────────────────────┤
│ Platform service layer                                                         │
│ ① Agent orchestration: ginkgo-llm (domain-neutral) + harness-core (execution base) │
│    Unified entry dispatches by appId across the four seams:                    │
│    resolveAppPrompt / resolveAppTools / deliverable / onTaskFinish             │
│ ② Data semantics layer: ginkgo-datasources (reusable by requiresDataTools apps) │
│ ③ Declarative rendering: ginkgo-components (analyticsLibrary + serverLibrary   │
│    + UiSpecRenderer + DSL validator)                                           │
│ ④ Sandbox atomic tools: ginkgo-sandbox (five-tool default set × permission tiers) │
│ ⑤ Workspace sandbox resolution: workspaceStore / workspaceResolver             │
│ ⑥ Artifact protocol: AppArtifactItem / listArtifacts / refreshArtifact         │
└────────────────────────────────────────────────────────────────────────────────┘
```

**Key invariants**:
- `@ginkgolab/llm` has zero app-domain semantics (no built-in business prompts, no datasource
  assembly, no deliverable copy); all domain logic is injected through the four seams.
- Dependency direction is one-way: `apps → app-sdk + platform service packages`; app packages are
  **forbidden** from reaching into the host `src/` (tsconfig must not map `@/*` to the host;
  reusable UI primitives must **always** be consumed from `@ginkgolab/components/ui/*`, and
  self-maintained copies inside app packages are forbidden — the primitives have all moved down
  into the components package, and the host `src/components/ui/` has been deleted).
- App registration happens only in bootstrap (the dev source channel / installed-package resolution) and the CLI seed preinstaller. `src/lib/apps/registry.ts` owns the single registry and `DEFAULT_APP_ID`; `runtimeServers.ts` only passes through the registry (**zero appId branches**). The host wiring chain must not statically import app packages (the only allowlist: the two dev source-channel files).

## 2. App Package Structure Standard

```text
packages/apps/app-`<id>`/
├── package.json          # dev exports → src; publishConfig.exports → dist
│                         # root "." → install; subpaths: ./manifest / ./server / ./install /
│                         # ./definition / ./client / ./client-runtime (optional) / ./isomorphic (optional)
├── tsconfig.json         # no paths reaching into the host
├── vitest.config.ts      # node environment, include src/**/*.test.ts
└── src/
    ├── index.ts          # full workspace definition (manifest + client + slot components), dev client entry
    ├── install.ts        # npm/CLI install root: pure-data client contract + full server contract
    ├── manifestMeta.ts   # pure metadata manifest
    ├── clientContract.ts # pure-data client contract (JSON-projectable)
    ├── client/           # client slot components (Workspace / InputAccessory / sidebar panels)
    │   ├── index.ts
    │   │                 # UI primitives always import @ginkgolab/components/ui/*,
    │   │                 # never create a local ui/ directory (self-maintained copies are a violation)
    ├── server/           # server side: prompt building / tool assembly / artifacts / actions & HTTP
    │   └── index.ts      # createXxxServer(deps) factory (deps assembled by the app's own entry)
    └── evals/            # real-model evals (optional, auto-skipped without a Key)
```

**Dev source channel vs install form**:
- **Workspace development**: the browser uses the full `index` definition (real slot components, HMR); on the server, bootstrap enriches the registered package with the `install` definition, yielding the full server contract.
- **npm/CLI install form**: root export `"."` → `dist/install.js` (manifest + pure-data client contract + full server contract); slot components are merged in via the `manifest.clientEntry` IIFE.
- App runtime dependencies (datasource manager, methodology library, artifact store, …) are assembled in the app's own install/server entry: reuse the host canonical singleton when present (e.g. the datasource manager at `globalThis.__ginkgo_datasources__`) or build an instance from the storage-root env contract. The host no longer wires factories or appId branches for apps.

## 3. Manifest and Client Slots (AppClientContract)

| Field | Required | Description |
| --- | --- | --- |
| `welcomeMessage` | ✓ | Welcome message for new sessions (app-owned; the host fallback copy is domain-neutral) |
| `presetQueries` | ✓ | Static list of recommended questions (fallback when resolution fails if `resolvePresetQueries` is declared) |
| `resolvePresetQueries` | | Runtime resolution slot for the recommendation list (`async () => AppPresetQuery[]`, e.g. the merged method-card set); the host calls it in an effect according to the app's conditions |
| `defaultInteractionMode` | | `"plan"` (propose an approach first, default) / `"build"` (direct output) |
| `WorkspaceComponent` | | Right-side workspace slot component (pure chat layout when not provided) |
| `workspaceMount` | | Whether sessions support mounting a local folder (render switch for the sidebar "Choose Folder" button) |
| `InputAccessoryComponent` | | Input bar accessory slot (e.g. analytics's datasource selector) |
| `sidebarTabs` | | Sidebar extension tabs; the `presets` key falls back to the host's built-in recommendations panel when no `Component` is provided, every other key must provide a `Component` and renders fully on its own. The panel component receives `appId` / `onSelectPrompt` plus the host-issued authenticated `request` and `notify` (toast) — app-owned REST calls must go through `request` |
| `sidebarQuickActions` | | Sidebar bottom quick actions: `onClick` is app-owned; **`Component` popover slot** (`{ open, onClose }`, the host manages the open state uniformly — e.g. the methodology viewer); the built-in capability key `component-catalog` remains host-resolved |
| `settingsSections` | | Settings center app sections: the host appends declared sections after the platform tabs (model / datasources / …) and renders only the current app's section; Props are `AppSettingsSectionProps` (`appId` + an authenticated `request` issued by the host), and content and persistence are app-owned (save-as-you-change semantics, bypassing the host's bottom "Save configuration" button). Platform-level, cross-app shared settings (model / datasources / MCP) belong to the host and capability packages and are not declared here |
| `uiSpecLibrary` | | **UiSpec component library instance** (the `createLibrary()` output) — once declared, the host enables extraction and rendering of ` ```ginkgo ` fences for this app and resolves components with this library. Without it, all code blocks render as Markdown body text. npm-distributed apps must **not** declare it here (runtime objects cannot be delivered via JSON projection); export it from the `clientEntry` IIFE instead, see §3.1 (renamed from `dashboardLibrary` in v0.5, see ui-spec-rendering-spec) |
| `MessageBlockExtension` | | Message content-block extension component (` ```ginkgo ` fence companion slot): the host renders it next to every ` ```ginkgo ` fenced block, and the app decides what to mount based on `kind`/`language` (e.g. analytics' favorite/export toolbar). **P1 trigger boundary**: only explicit ` ```ginkgo ` fences are extracted, and `uiSpecLibrary` must be co-declared (plain code blocks and plain text blocks never enter the slot; `kind: "text"` is a reserved enum value). Props are `MessageBlockExtensionProps` (block content + `request`/`notify`/`onPrint` + session context); the host stays domain-neutral. Not declared = not rendered |
| `clientEntry` | | **npm-distributed apps only**: client component entry (package-relative path, e.g. `dist/client-runtime.global.js`) — the host delivers the IIFE via `GET /api/apps/[appId]/client-entry`, and the browser loads it to recover the slot components. Build convention: IIFE + globalName `__GINKGO_PLUGIN__`; `react`/`react/jsx-runtime` resolve to `window.__GINKGO_RUNTIME__` (the same instance injected by the host); other dependencies are inlined. Without it, the workspace falls back to the host's generic file-artifact view |
| `messageExtensions` | | Message-area extension declarations: `planConfirm` (pattern substring match → confirm button; unified semantics across apps — after a plan is ready, **typing a reply stays in Plan** (a revision comment is not a confirmation); the confirm button is the only path to escalate to Execute) / `completion` (summary card when finish_task ends without dashboard code) / `toolSettledHint` (transitional copy on tool completion); apps that don't declare them render neutrally |
| `messages` | | Localized overlay for interface copy (`Partial<Record<locale tag, AppMessages>>`, i18n-plan §4): the host resolves `welcomeMessage` / `defaultSessionTitle` / `workspaceTitle` / `streamingHint` as `messages[locale]?.[field] ?? flat field`, and overrides `presetQueries[].text` / `sidebarTabs[].label` by id/key; **an overlay, not a replacement** — flat fields stay required, and apps that don't declare `messages` behave exactly as before |
| `hasWorkspace` / `hasInputAccessory` | | Flag fields (quick checks, avoiding null-checking components) |

**Semantic-declaration red line**: the host may only distinguish apps by consuming the declarative
data in the table above (booleans / enums / substring patterns); appId comparisons, phrasing
regexes, or hardcoded copy inside host components are forbidden. Any new interaction extension
must first add a contract field, then have the host render according to the declaration.

### 3.0 Client IIFE Channel Checklist (enforced since 0.4.2, each item battle-tested)

An app declaring `clientEntry` must satisfy all of the following (any miss = workspace falls back to the file tree / blank screen):

1. **The install manifest must carry a `package` field** (`@ginkgolab/app-<name>`) — the client-entry route gates on `clientEntry` + `package` together; a missing `package` yields 404.
2. **The IIFE must use named exports**: `export { X as WorkspaceComponent }`. Never declare `const __GINKGO_PLUGIN__ = {...}` and export that — tsup wraps it into the exports namespace, the host global becomes double-nested, and `WorkspaceComponent` reads as undefined (caught on design).
3. **The IIFE entry must set `platform: "browser"`** — esbuild's default node platform leaves `process.env.NODE_ENV` unreplaced, so the bundle throws `process is not defined` in the browser (caught on general).
4. **Use the `clientRuntimeBuild` preset from `@ginkgolab/app-build`** (items 2–3 are built in); do not hand-copy tsup/shim configs.

### 3.1 Version contract & trust boundary (enforced from 0.4)

The manifest may declare two compatibility fields (`AppManifest`):

| Field | Meaning | Default behaviour |
| --- | --- | --- |
| `engines.platform` | Platform version range the app requires (semver subset: `>=a.b.c` / `^a.b.c` / space-combined) | Unset = "unverified" (loaded with a warning; **rejected from 0.4**) |
| `clientAbi` | The `window.__GINKGO_RUNTIME__` shape version the app was built against (integer, grows only) | Same |

The host validates at **both load and install time**: incompatible → not registered /
install rolled back (409 `incompatible_app`, the message contains the required range and
the current platform version). Declared and matching → loads normally. A `clientAbi`
higher than the host → rejected (the app is newer than the host).

**Version consistency (prevents version-display drift)**: `manifest.version` is a
build-time literal, while the npm package version (package.json) is the single source
of truth — the App Center display, update checks and the client-entry cache key all
consume the package version. On mismatch: `ginkgo app validate` reports a violation and
the install/update handshake rejects the package outright (same invariant the platform's
seed installer already enforces). When releasing, bump both places together (or generate
one from the other). For already-installed legacy packages, the host aligns the displayed
version with package.json at load time.

**Trust boundary (at install time)**:

- Apps that declare `permissions`: unacknowledged list → 409 + permission confirmation
  (default deny — tools that are not declared are never mounted);
- Apps that declare **no** permissions are treated as requesting **full local access**
  (server-side code execution plus file/network access) → 409 + a full-access
  confirmation panel; after confirmation the retry carries `acknowledgedFullAccess`;
- The install source (registry / local tarball) is recorded on the app entry and shown
  in the App Center.

Slot component Props contracts: see `AppWorkspaceProps` / `AppInputAccessoryProps` /
`AppSidebarTabProps` / `MessageBlockExtensionProps`. Rendering
infrastructure (`UiSpecRenderer`, component Defs) is always taken from `@ginkgolab/components`
(in the v2 settlement `DashboardScopeProvider`/`filterBus` and chart components moved to the
analytics app's self-owned `dashboard-lib`, while the generic UiSpec rendering infrastructure
stays in this package; the host-side built-in dashboard shell, pinning and favorites panel
were removed) — client-side local tools take effect automatically through the
host-mounted `<UiSpecToolProvider>`, with no per-layer prop drilling.

### 3.1 Rendering UiSpec Components In-Chat (the ` ```ginkgo ` Fence)

The ` ```ginkgo ` fence DSL emitted by the model is extracted by the host and handed to
`UiSpecRenderer` to render as real React components, covering analytics dashboards and generation
previews. **Division of labor: the platform supplies the rendering engine; each app owns its
component library.**

> 📘 For the full architecture, the fault-tolerance spec, and all constraints, see
> **[ui-spec-rendering-spec](/en/ui-spec-rendering-spec)**.
> This section keeps only the minimal set you must know for integration.

**How to declare (choose one by distribution form)**

| Form | Component library source | Declaration location |
| --- | --- | --- |
| Built-in (registered in the registry) | `createLibrary()` instance inside the app package (must contain `Root`) | `manifest.client.uiSpecLibrary` |
| npm distribution | Exported by the client IIFE | `clientRuntime` exports a `uiSpecLibrary` with the same name |

npm-distributed apps cannot declare it here: `uiSpecLibrary` is a runtime object containing
functions, which gets dropped during the `GET /api/apps` projection and can only arrive with the
`clientEntry` bundle. You also need to shim `@openuidev/react-lang` onto
`window.__GINKGO_RUNTIME__` (see the two mandatory steps and their rationale in §6.1 of the spec
document).

**The three most common integration mistakes**

1. Writing the fence as `json` or a bare fence → rendered as ordinary code text;
2. **Passing an object literal as the call argument** → silently parsed as empty props (no error):
   `Comp(a1, a2, a3)` ✅ / `Comp({ a: 1 })` ❌;
3. The component library lacks `Root` → the root node cannot be resolved.

For the rest (dual-sided schema construction, the three fault-tolerance lines of defense,
primitive ownership, the checklist), see the spec document.

## 4. Server Contract (AppServerContract)

```ts
interface AppServerContract {
  buildSystemPrompt?(ctx: AppServerContext): Promise<string> | string;
  getTools?(ctx: AppServerContext): Promise<Record<string, unknown>> | Record<string, unknown>;
  requiresDataTools?: boolean;
  /**
   * App deliverable contract (finish_task terminal-state semantics and evidence markers,
   * AppDeliverableContract): once declared, the host orchestration layer consumes it
   * declaratively per appId via this field (multi-app shared orchestration needs no
   * per-app injection at the composition root); when undeclared, it falls back to the
   * orchestration layer's neutral default copy + platform DSL evidence markers.
   */
  deliverable?: AppDeliverableContract;
  /** Declares the need for a session sandbox (the host resolves the workspace and injects AppServerContext.workspace) */
  needsWorkspace?: boolean;
  /** Declares platform-level capabilities depended on (validated by the composition root against the KNOWN_APP_CAPABILITIES vocabulary) */
  requiredCapabilities?: string[];
  listArtifacts?(ctx: AppWorkspaceContext): Promise<AppArtifactItem[]>;
  refreshArtifact?(input: { artifactId: string }): Promise<AppArtifactRefreshVerdict>;
  /** App-owned action dispatch gateway (the host forwards after validating POST /api/apps/[appId]/action) */
  dispatchAction?(action: string, payload: Record<string, unknown>, ctx: AppActionContext): Promise<unknown>;
  /** Session-end hook (triggered when the host deletes a session; release session-scoped resources such as browser instances) */
  onSessionEnd?(sessionId: string): Promise<void>;
}
```

Don't build sandbox file/shell tools yourself: consume the `@ginkgolab/sandbox` capability
package's `createSandboxTools({ sandboxDir, permission: "full" | "readonly" })`
— the default assembly is the five-piece set (the read/edit/write/bash four atoms + list_dir
read-only directory browsing); permission is the permission dimension (readonly assembles only
read-only tools: read_file / list_dir /
request_build_permission); build the tool-description prompt
fragment with `sandboxToolsPromptSection(permission)` so it stays consistent with the assembly.

**Unit-test stubs** for tool/gate semantics: the `@ginkgolab/app-sdk/testing`
subpath (simulates host semantics for fast app-level feedback; enforcement lives
in the host — still run `ginkgo app verify` before release) —
`createMockServerContext` / `createMockActionContext` (context stubs),
`simulateToolGate` (default-deny stripping semantics with stripped reasons),
`simulateApprovalMatch` (approval rule evaluation, same-source passthrough),
`createMockAppStorage` (in-memory private storage, zero fs).

Tool `execute` argument types are **inferred from the schema** via the L0
`defineTool`/`defineTools` helpers (write the schema once, get typed args with
completion; runtime validation is backed by the host pipeline's zod safeParse):

```ts
import { defineTool, defineTools } from "@ginkgolab/app-sdk";
import { z } from "zod";

const notesAppend = defineTool({
  description: "Append a note to this app's private storage.",
  inputSchema: z.object({ text: z.string().describe("Note content (one line)") }),
  execute: async ({ text }, callOpts) => {
    // callOpts: { toolCallId, abortSignal? } — AI SDK call options (not app context)
    return { ok: true, echoed: text };
  },
});
// getTools: () => defineTools({ notes_append: notesAppend })  ← key-level types kept
```

Skill packs (content-processing spec packs) come from the `@ginkgolab/skills` capability package:
loaded uniformly from the user root `~/.agents/skills/<id>/SKILL.md` (same source and format as
mainstream agent skill libraries), with progressive disclosure — the system prompt only carries a
catalog section (`renderSkillsCatalog(resolver.list())`), and the model fetches the assembled
instructions on demand via the `use_skill` tool, writing artifacts into the workspace through the
sandbox. The app's autonomy surface is just the tag list (`includeTags` filters catalog
visibility) and the data-source directory:

```ts
import { createUserSkillsResolver } from "@ginkgolab/skills/resolver";
import { createUseSkillTool, renderSkillsCatalog } from "@ginkgolab/skills";

const skillsResolver = createUserSkillsResolver({ includeTags: ["html", "deck"] });
// buildSystemPrompt: renderSkillsCatalog(skillsResolver.list())
// getTools: createUseSkillTool({ resolver: skillsResolver })
```

See `docs/skills-mechanism-plan.md`.

Browser automation tools likewise come from the `@ginkgolab/browser` capability package (a
Playwright driver based on dsh-browser-view + intent-based semantic locating):

```ts
import { createBrowserTools } from "@ginkgolab/browser";

const browserPkg = createBrowserTools({
  sessionId: ctx.sessionId,          // session namespace (dsh session scope isolates multi-session instances)
  workspaceDir: sandboxDir,          // root directory for screenshots/downloads/baselines (derives subdirectories like screenshots/)
  permissionLevel: ctx.mode === "plan" ? "readonly" : "full",
  toolset: "core",                   // 25 high-frequency tools (saves always-on prompt tokens); "all" is the full set of 39
  headless: true,
});
// Spread browserPkg.tools directly into the getTools return value; promptSection and tools
// derive from the same permissionLevel (single-source decision, so the prompt's claims and
// the actual capabilities never drift).
```

The read-only tier (plan mode) is trimmed at the **assembly layer** by the
`READONLY_BROWSER_TOOLS` allowlist — write-side-effect tools (click/type/press/eval/forms, etc.)
are simply never registered, rather than being constrained only by prompt; newly added dsh tools
are excluded by default, so the safe default points the right way. Browser instances are reused
per session (request 1 opens pages, request 2 takes screenshots on the shared instance); when a
session is destroyed, the host triggers `onSessionEnd` (see §4.5) to release them explicitly.

### 4.1 AppServerContext Field Reference

| Field | Source | Purpose |
| --- | --- | --- |
| `appId` / `sessionId` | Platform | Identity and orchestration state lookup |
| `mode` | Request body | The `direct` / `plan` / `execute` tri-state (semantics defined by the app) |
| `messages` | Request body | Prior messages (including the plan card) |
| `userQuery` | Extracted by the platform | The latest user question (semantic recall / certified-query matching) |
| `enabledSources` | Request body | Datasource ids enabled by the session (used by requiresDataTools apps to assemble tools) |
| `activeSources` | Platform | MCP source summaries (incl. loaded tool names), for rendering the prompt's data-access section |
| `sessions` | Platform channel | Session context read/write (`pendingPlan` and other orchestration state, incremental-merge semantics) |
| `workspace` | Resolved by the host | Sandbox directory (`sandboxDir`) and external binding path boundaries |
| `schemaDigestText` / `methodologyText` | (reserved) | Text summary channels; deep apps usually compute these themselves |
| `locale` | Request body | Interface language (BCP-47, i18n-plan §5): propagated with the request; apps consume it via `outputLanguageInstruction(ctx)` |
| `outputLocale` | Request body | AI output language override (independent settings-center switch); takes precedence over `locale` when present |

#### Output Language (locale / outputLocale, i18n-plan §5)

Interface language and AI output language are **two independent axes**: they share a default,
but the user can override the output language separately in the settings center.
Apps don't resolve the precedence themselves — the app-sdk ships two helpers:

```ts
import { resolveOutputLocale, outputLanguageInstruction } from "@ginkgolab/app-sdk";

// Precedence: outputLocale ?? locale ?? "zh-CN"
const locale = resolveOutputLocale(ctx);

// Append the output-language constraint to the system prompt; returns an empty string
// for Chinese (including the default), so existing prompts stay byte-identical
return `${basePrompt}${outputLanguageInstruction(ctx)}`;
```

The five built-in apps (analytics / general / design / ppt / video) are wired this way and can serve as references.

#### Runtime Channels and App Kit (0.5+, optional)

Optional channels on `ctx` are injected according to `manifest.permissions` (**default deny**:
undeclared = channel absent):

| Channel | Required permission | Purpose |
| --- | --- | --- |
| `ctx.storage` | `app.storage` | App-private persistence (`data/apps/<appId>/<collection>.json`, atomic writes; `createAppStorage` from `@ginkgolab/app-sdk/storage` can also be self-constructed at module top of httpHandlers) |
| `ctx.mcp` | `mcp.access` | MCP **read-only catalog**: `listTools(sourceId)` returns tool metadata (for precise prompt rendering); no connection handles |
| `ctx.logger` (via `@ginkgolab/app-sdk/logger`) | none | NDJSON app log (`logs/apps/<appId>.log`, 10MB×5 rotation) |

Companion kit:

- **`@ginkgolab/app-kit`**: capability tool composer — `composeCapabilityTools(ctx, spec)` assembles sandbox/browser/web/diagram in one call (session scoping, permission levels, prompt sections and toolPermissions suggestions all pre-wired). Capability packages never depend on each other; apps assembling multiple capability packages **must go through the kit**.
- **`@ginkgolab/app-sdk/testing`**: `createMockServerContext` / `createMockActionContext` test stubs (same helpers as the scaffold's sample tests).
- **Client data face**: the `AppClientData` type + `pickClientData()` — no more hand-written `Pick` slices for app data (new data fields must be declared in the protocol whitelist `APP_CLIENT_DATA_KEYS`, enforced at compile time).
- **Host call client** (IIFE plugins): `window.__GINKGO_RUNTIME__.api(appId, sessionId).action(name, payload)` — normalized envelope; degrade gracefully via feature detection on older hosts.

#### App i18n: Following the Host Language (three layers, each in its place)

| App strings | Mechanism |
| --- | --- |
| Host-rendered declared fields | `client.messages` overlay (**UI-language axis**): `messages[locale]?.field ?? flat field`; covers welcomeMessage / presetQueries / sidebarTabs / sidebarQuickActions / toolRenderers titles / approvalRules titles & reject feedback / messageExtensions copy (labels, actionPrompt, toolSettledHint, etc.) |
| planConfirm trigger phrases | **Output-language axis**: `patternsByOutputLocale[outputLocale]`, resolved live at match time by the host via `resolveOutputLocale` (not render-time localize); the prompt must instruct the model to end plans with the matching phrase (app-general is the reference implementation) |
| Plugin self-drawn component copy | Self-hosted dictionaries + `__GINKGO_RUNTIME__.useLocale()` / `useT(dicts)` (re-renders on switch; feature-detect fallback to Chinese on older hosts); `AppWorkspaceProps.locale` for non-hook contexts |

```ts
// Plugin self-drawn component pattern (i18n-plan §4.3). The IIFE only ever runs
// after the host shim (guaranteed by clientAbi), so app hooks may call the shim
// unconditionally — satisfying rules-of-hooks. Extremely old hosts: do the
// feature detection at module top, never as a conditional hook call.
const runtime = window.__GINKGO_RUNTIME__;
const DICTS = {
  "zh-CN": { empty: "工作区为空" },
  "en-US": { empty: "Workspace is empty" },
};

// App-side hook: call inside components; re-renders on language switch
function useAppText(): (key: string) => string {
  const { locale } = runtime.useLocale();
  return (key: string) => DICTS[locale]?.[key] ?? DICTS["zh-CN"]?.[key] ?? key;
}
```

Evolution item: planConfirm's prose substring matching is planned to evolve into a
**language-neutral structured marker** (model outputs a marker token first, patterns
as fallback), fully decoupling the output-language axis.

### 4.2 The Four Seams (Platform Orchestration Layer → App)

| Seam | Timing | App responsibility |
| --- | --- | --- |
| `resolveAppPrompt(appId, ctx)` | Once per request, before projection | Return the app's System Prompt (undefined → platform neutral fallback; the platform force-appends the injected defense-discipline section, skipped if already present) |
| `resolveAppTools(appId, ctx)` | Before the prompt | Return the app's tool set (wrapped by the telemetry aspect before mounting; datasource tools are assembled here by the app) |
| `deliverable` (AppDeliverableContract) | Factory time | finish_task terminal-state semantics: tool description / refusal copy / wrap-up instruction / evidence markers (e.g. `["```ginkgo", "PlanReviewCard"]`) |
| `onTaskFinish(event)` | After onFinish (fire-and-forget) | Record orchestration state (analytics: the plan round extracts method cards and writes `pendingPlan`) |

**Platform fallbacks**: no injected prompt → neutral base prompt + injected defense section; no
evidence-marker hit and zero text → finish_task `completed` is rejected (the no-op-run protection
invariant).

### 4.3 Data Capability Reuse (requiresDataTools-Class Apps)

The datasource manager (`createDatasourceManager`), the query gateway (four-layer read-only
guards), the Schema Card, and Certified Queries form the platform's data semantics layer,
reusable by any data-driven app:

```ts
// Inside the app's server entry (deps are assembled/reused by the app itself, without a side config)
export function createXxxServer(deps: { datasources: DatasourceManager; ... }) {
  return {
    async getTools(ctx) {
      const active = deps.datasources.resolveActive(ctx.enabledSources);
      // Per source: tools(conf) → toAiTools(bindings, { sourceId }) (degrade-and-skip on failing sources)
    },
    async buildSystemPrompt(ctx) { /* schemaDigest + certified queries + domain rules section */ },
  };
}
```

Dependency access: under the current single-app model, the host composition root no longer injects
app dependencies. Apps assemble them in their own install/server entry; if a host canonical
singleton exists in the process (e.g. `globalThis.__ginkgo_datasources__`), reuse it; for
standalone use/tests, build an instance from the `GINKGO_RESOLVED_HOME` / storage-root contract
(see `getInstalledDatasourceManager` / `getInstalledArtifactServices` in app-analytics).

**Tool-mode capability declaration (plan-tier safety boundary)**: each tool assembled by the app
may optionally carry a `mutating: boolean` marker (the `ToolModeCapability` type is defined in
`@ginkgolab/harness-core`) — `true` means it produces side effects (writing files / modifying
data / executing commands) and the orchestration layer blocks it in the plan tier; `false` lets it
through (even if the tool name looks like a write); when undeclared, it falls back to the
"tool-name heuristic" and emits `TOOL_MUTATING_UNDECLARED` telemetry. Sandbox and datasource tools
already carry markers; annotate app-owned tools as needed; MCP tools map automatically from
`readOnlyHint` / `destructiveHint`.

Use `permissionForMode(ctx.mode)` from `@ginkgolab/sandbox/permission` uniformly for
permission-tier mapping (plan → readonly, build → full); this subpath has no Node side effects,
so prompt assembly can safely reference it too.

### 4.4 App Action Dispatch Gateway (dispatchAction)

Front-end interaction commands from the workspace / settings sections go through the unified
gateway `POST /api/apps/[appId]/action`: the host's thin shell performs whitelist validation →
session ownership validation (preventing cross-session privilege escalation) → sandbox path
safety normalization → delegating to the app's
`dispatchAction(action, payload, ctx: AppActionContext)`. The app dispatches on the action string
(command-dispatch pattern), and the return value is JSON-serialized back directly; for apps
without this seam the gateway returns 501. Examples: `browser_status` /
`browser_capture_screenshot` in `app-general/src/server/index.ts`.

### 4.5 Session-End Hook (onSessionEnd)

After the host deletes a session (`DELETE /api/sessions/:id`) successfully, it triggers
`onSessionEnd(sessionId)` so the app can release session-scoped resources (browser instance
caches, long-lived services, etc.). Cleanup failures are swallowed by the host and never block
the deletion response; apps without this seam need no implementation. Convention: resources that
must be reused across requests (e.g. the same session's browser instance) must **not** be
released inside `getTools` — release them only in `onSessionEnd`.

### 4.6 Platform-Level Capability Declaration (requiredCapabilities)

`requiredCapabilities` declares the platform-level capabilities an app depends on; legal values
take the app-sdk `KNOWN_APP_CAPABILITIES` vocabulary as the single source of truth
(workspace_sandbox / filesystem / bash / browser / sql_query / chart_spec / methodology /
claude_design / claude_design_system). The composition root validates each entry at app
registration: unknown capabilities get a `console.warn` but are **not blocked** — forward
compatible with third-party apps (new apps may declare capabilities an older platform doesn't
know), while also guarding against spelling drift. Extend the vocabulary first when adding new
platform capabilities.

### 4.7 Protocol Projection Types (Cross-Layer Message and Result Contracts)

- `AppWorkspaceMessage` / `AppWorkspaceToolInvocation`: the minimal read-only projection of the
  `messages` injected by the host into the workspace slot — apps parse the tool-invocation trail
  from it (e.g. the browser Tab's operation timeline); doing your own `unknown` narrowing inside
  the app is forbidden;
- `AppSessionDetailProjection`: the projection contract for the host's `GET /api/sessions/:id`
  response shape; when an app consumes session messages over HTTP, it annotates with the same
  source as the host;
- `toolFailure(toolName, message)` / `ToolFailureResult` / `isToolFailureLike`: the protocol-level
  factory and guard for "simple tool failure" results — producers such as capability-package
  wrappers, orchestration safety aspects, and the app action gateway must all construct via the
  factory (error carries a `[toolName]` prefix), and the host's tool cards detect failure state
  through the lenient guard. Convention: **AbortError must be passed through at every layer** and
  must not be collapsed into a failure result (cancellation semantics take priority over error
  convergence). Command-level richly structured failures (bash's exitCode/stdout, etc.) are
  outside this contract.

### 4.8 Lifecycle Contract and Health Checks (Required Reading for Third-Party Apps)

Apps may optionally declare install/uninstall/update hooks and a pre-run health check.
**Ownership principle**: anything about "what external things this app depends on" is declared or
probed by the app itself; the platform layer never guesses.

```ts
// manifest.lifecycle (install-time hooks, executed on the server)
lifecycle: {
  onInstall?: (ctx: AppInstallContext) => Promise<{ success: boolean; message?: string }>;
  onUninstall?: (ctx: AppInstallContext) => Promise<void>;
  onUpdate?: (ctx: AppInstallContext, from: string, to: string) => Promise<void>;
}

// server.healthCheck (runtime health check, server-only)
server: {
  healthCheck: async (ctx) => ({
    healthy: false,
    status: "missing_deps",              // ready | degraded | missing_deps
    missingCapabilities: ["cli:my-cli"],
    remediationGuide: "npm install -g my-cli",
    message: "my-cli is missing; the export feature is unavailable",
  }),
}
```

**Why `healthCheck` lives on `server` and not `manifest`**: the manifest is referenced by the
client component chain, while CLI probing depends on `node:child_process`; putting it in the
manifest would drag Node built-in modules into the browser bundle. The server entry is where it
belongs.

#### Lifecycle Hook Execution Semantics

- **onInstall**: runs on install (after the permission handshake passes and the package is
  physically placed); may veto the install by returning `{ success: false }`.
- **onUninstall**: runs on uninstall; failures do not block uninstall (the host swallows and logs).
- **onUpdate**: fired by both the dynamic-update and seed-upgrade channels with signature
  `(ctx, fromVersion, toVersion)`. **Idempotency obligation (contract level)**: the update
  pipeline rolls back the **code tree** on any failure — data migrations are not rolled back —
  so `onUpdate` must be re-entrant (repeat executions must not produce duplicate side effects),
  otherwise a failed retry writes dirty data. Dynamic update flow
  (`POST /api/apps/[appId]/update`): stage (zero plugin-tree writes) → version gate /
  compatibility / permission-delta handshake (any 409 leaves the disk untouched) → rename
  transaction backing up the old tree → run `onUpdate` with the **staged new code** → physical
  placement → transaction commit. The registry keeps the old definition until restart (the
  `pendingRestart` badge on `GET /api/apps` is driven by an **action-based in-process set**:
  marked only on a successful update commit, cleared on uninstall/reinstall, and gone
  naturally after a process restart — no version comparison, immune to "built manifest vs
  packed package.json" source drift). The seed upgrade channel fires the same contract on
  the reinstall path of first-boot idempotent preinstall (failures do not block preinstall;
  retried on the next upgrade).
- **onHealthCheck**: runtime probe (host caches 30s).

#### Update & Update Check (Platform Side)

- **Install/update sit behind a triple gate (off by default)**: set `GINKGO_ALLOW_APP_INSTALL=1`
  to enable; local path/tarball installs additionally require `GINKGO_ALLOW_LOCAL_APP_PACKAGE=1`.
  For CLI runs put it in `~/.ginkgo/.env`; for in-repo development (`pnpm dev`) put it in
  the repo-root `.env.local` (loaded automatically by Next dev), then restart.
- `ginkgo capabilities` queries injectable capabilities; `ginkgo app validate <dir>` is the
  pre-publish static precheck.
- `POST /api/apps/[appId]/update` (same triple gate as install): registry-source apps resolve
  `@latest`/`@version` automatically; local-tarball-source apps take an explicit `packageSpec`;
  added permissions go through the delta handshake (retry with "old set ∪ added"); removing the
  permission list is treated as escalating to full local-machine access (confirm via
  `acknowledgedFullAccess`); `force: true` performs an explicit downgrade.
- `GET /api/apps/[appId]/update-check` / `POST /api/apps/updates/check`: read-only checks
  (concurrency cap + TTL cache + offline degradation). **No automatic updates** — checking may
  be automated, but the update action is always user-initiated (consistent with the install
  security model).

- The host only judges capabilities **provided by the platform itself**
  (`PLATFORM_PROVIDED_CAPABILITIES`: sandbox/filesystem/bash/browser/sql_query/chart_spec/methodology/duckdb);
- All other capabilities (external CLIs/services) are delegated to `server.healthCheck`; if an app
  declares a non-platform capability without implementing probing, `GET /api/apps` shows
  `degraded` and prompts to complete it — **the platform will never fabricate an install command**;
- Third-party apps may also implement it via `manifest.lifecycle.onHealthCheck`; it is adapted to
  `server.healthCheck` at registration (only one call path at runtime);
- Health-check results are cached host-side for 30s to avoid repeated probing from the list API.

#### 4.8.1 Install-Time Environment Check (checkEnvironment, optional)

`server.checkEnvironment` is the **install-time shallow-probe** outpost of healthCheck: the app
declares the probing logic, and the base takes care of execution timing and guards. One
implementation, consumed in two places — install-time shallow probing (seconds-level, zero
network) + runtime healthCheck deep probing (the same probe function, 30s cache) — so copy and
verdicts never drift.

```ts
// server.checkEnvironment (server-only; shallow probes are expected to be side-effect-free,
// with the timeout guard as the backstop for violations)
server: {
  checkEnvironment: async () => ({
    status: "ready",                      // ready | degraded | missing_deps (aggregated via aggregateEnvCheckStatus)
    items: [
      // id must be unique within a single report (UI keying and the audit trail depend on it; the base does not dedupe)
      { id: "cli:my-cli", title: "My CLI", status: "ready", required: true, detail: "v1.2.0" },
      { id: "ffmpeg", title: "ffmpeg", status: "degraded", required: false,
        remediationGuide: "When missing, the CLI auto-downloads a static build on first use" },
    ],
    meta: { durationMs: 12 },             // the app may fill in its own duration; the base overrides with wall-clock time
  }),
}
```

**Responsibility split**: declaration belongs to the protocol (app-sdk provides only the
`EnvCheckItem`/`EnvCheckReport` shapes and the aggregation helper), probing belongs to the app
(what to probe, how to probe, whether it is required), execution belongs to the base (timing,
guards, presentation, audit trail).

Base execution semantics (`packageManager.runEnvironmentCheck`):

- **Timing**: inside the install flow, **before the permission handshake** — the 409
  permission confirmation dialog and the environment check matrix are delivered on the same
  screen, so the user confirms two things at once; success/failure responses carry them as well;
- **Guards**: a 30s timeout (`Promise.race`) or a thrown probe error → **non-blocking
  degradation** to a single-item degraded report (with the original error text and an
  "retry via health status after install" hint); the install is never interrupted by the check
  failing itself;
- **Severity**: `required: true` + missing → strong red warning (the user's "install anyway"
  decision right is preserved); `required: false` missing/degraded → soft yellow warning;
- **Audit trail**: the report is written to `envCheckSnapshot` in `config/apps.json` (for
  auditing);
- **Rendering**: the host's `EnvCheckMatrix` is purely data-driven (icon/color/copy all determined
  by item status), zero UI code in the app.

Reference consumer: `packages/apps/app-video` (the first consumer — Node as a hard gate and
dependency-tree version verification as required, ffmpeg/browser as degraded items). Apps that
don't declare this contract see zero regression (the check is skipped).

### 4.9 Permission Declaration and Tool Gating (Permission Model v2 · strict default-deny)

Third-party apps that need to read datasources, write the workspace, execute commands, etc., must
request permissions explicitly; **the runtime decision source is the user grant (grants), not the
manifest declaration** — the host only performs set membership, it never guesses tool semantics.

```ts
manifest: {
  permissions: ["datasources.read", "workspace.write"],   // request (materialized into grants after install-time confirmation)
},
server: {
  toolPermissions: {          // tool → required permission (the host filters on this)
    sql_query: "datasources.read",
    write_file: "workspace.write",
  },
},
```

Rules (strict default-deny; the v1 branch "no `permissions` declared = platform built-in,
unfiltered" has been removed):

| Case | Host behavior |
| --- | --- |
| Trust-exempt channel (platform-seed / dev-workspace / dev-link) | Exempt from tool stripping (trust comes from the **channel identity**; a manifest claiming trusted is ignored) |
| Third-party: tool not listed in `toolPermissions` | **Dropped** (`policy-missing`, default deny) |
| Third-party: mapped but required permission not in grants | **Dropped** (`permission-not-granted`) |
| grants.fullAccess = true | Full wildcard (every permission requirement passes) |

**Available permission vocabulary (the eight-value `AppPermission` enum)** — authoritative
source `@ginkgolab/app-sdk` `contracts/manifest.ts`; the "user-facing label" column comes from
`APP_PERMISSION_LABELS` (rendered by the install confirmation panel and the degraded badge):

| Value | User-facing label (zh) | What it gates | Write-capable (F6.5) |
| --- | --- | --- | --- |
| `datasources.read` | 读取数据源（查询结果进入模型上下文） | Prerequisite for datasource queries by data apps; read-only surface | — |
| `workspace.read` | 读取会话工作区（只读文件列表/产物查看，无副作用） | Required by read-only tools (`read_file`/`list_dir` class) and read-only actions | — |
| `workspace.write` | 写入会话工作区（创建/修改文件） | Sandbox write-surface tools (`write_file`/`edit_file`/compile-and-deliver class) and write actions | ✅ |
| `shell.execute` | 在工作区执行 shell 命令 | `run_command` class tools; tools that spawn subprocesses internally (e.g. the python3 import enhancement of diagram sources) | ✅ |
| `network.outbound` | 发起外部网络请求 | Outbound tools/actions (external APIs, web scraping) | ✅ |
| `mcp.access` | 访问已配置的 MCP 服务 | **Channel injection gate**: undeclared → `ctx.mcp` absent (read-only directory: listTools metadata, not connection handles) | — |
| `mcp.tools` | 消费 MCP 工具面 | **Tool-mount gate** (A3): undeclared/unauthorized → enabled MCP tools are not mounted into that app's turns (distinct from the `mcp.access` read-only directory). Legacy third-party installs are grants-materialized by the host at startup (without the new value) and are judged as stripped — recovery path = the app-update handshake materializing the new authorization (409 delta confirmation) | ✅ |
| `app.storage` | 持久化应用私有数据（平台存储区 `data/apps/<appId>/`） | **Channel injection gate**: undeclared → `ctx.storage` absent; data-area write tools/actions (template libraries etc.) | ✅ |

- "Write-capable ✅" = included in `EXECUTION_WRITE_CAPABLE_PERMISSIONS` (F6.5): the
  `requiredPermissions` of a `sideEffect: "read-only"` policy must not contain these words —
  a self-contradictory declaration is rejected.
- "Channel injection gate" semantics: optional `ctx` channels are injected per declaration
  (default deny); when undeclared the corresponding field is `undefined` — apps should consume
  them defensively as optional channels (see the template's `ctx.warn` warning example).
- Runtime self-inspection: `ginkgo capabilities` (the capability catalog includes every
  `perm.*` entry).

- Decision source = the authoritative `grantedPermissions` field in apps-state (materialized by
  the install/update handshake, F6.1); **an empty grants set strips everything (fail-closed)** —
  it never falls back to the manifest declaration.
- Rejection reasons use the `ExecutionRejectionCode` seven-value enum (F4.2, free text
  forbidden); every strip emits structured `[permissions]` telemetry
  (appId/toolName/reason/trustClass), and the App Center "degraded" badge shares the same
  decision source.
- Rollout order (F5.4): host strict enforcement never precedes declaration completion — during
  the transition, undeclared entries pass in Build mode with a detail note; Plan mode always
  judges against the `server.actionPolicies` / grants / approval ladder (see the
  `server.actionPolicies` entry in the capability matrix).

**Approval front-blocking (A1, since 2026-12)**: tool calls matching `approvalRules` are
**suspended server-side before execution** (no longer "execute first, approval card after") —
the approval card is delivered via a timeline annotation; after approval the AI re-issues the
call with **identical arguments** (the allow-list is single-use and burned); rejection injects
structured feedback for the model to adjust or wrap up honestly. Rule evaluation errors are
always fail-closed (suspend, never pass). Platform terminal and elevation tools
(`finish_task` / `request_human_input` / `request_build_permission`) are exempt from the gate.
Local-dev escape hatch: `LLM_TOOL_APPROVAL=off`.

Installation is a **two-step handshake**: the first submission returns `409` + the permission
list; the user confirms and retries with `acknowledgedPermissions`; the confirmation is
**materialized into grants** (`grantedPermissions` + `grantsVersion` paired with the package
generation, recorded in `config/apps.json`). Updates use the 409 delta handshake: permission
shrinkage revokes immediately without confirmation, expansion requires user confirmation; on a
grants/version mismatch the host re-derives fail-safe (audit first) and never silently reuses
mismatched grants. The package is downloaded before confirmation but is **neither registered nor
enabled**.

### 4.10 Export Form (Single-App Model, landed 2026-12)

All apps (including the five first-party apps) take the **npm install form** uniformly: in
workspace development `exports` point to `./src/*.ts` (Next divides RSC boundaries by
**file-level** `"use client"`); in the published form `publishConfig.exports` point to
**self-contained install dist** (the root export `"."` → `dist/install.js`).

- **The root export `"."` must be published**, pointing to a server-safe install definition
  (manifest + pure-data client contract + full server, tool assembly carried by the definition
  itself) — both the host installer and the CLI seed preinstaller load it by resolving the bare
  package name from the plugins directory. The exports conditions must declare both `"import"`
  and `"default"` (the installer resolves via CJS `require.resolve`).
- **Install/server artifacts are self-contained (Tier 2 rule)**: tsup
  `noExternal: [/^@ginkgolab\//, "zod", "ai"]` + an entry-level **createRequire banner** —
  workspace packages not on the published list are always inlined (independent of plugins
  snapshot integrity), and builtin/external requires of the inlined CJS chain (cross-spawn
  etc.) are unlocked by the banner. **The banner and noExternal must come in pairs** (dropping
  the banner throws `Dynamic require of ... is not supported`).
- **Tier 3 (published third-party libraries) stay external** and are declared in dependencies
  (e.g. `dsh-browser-view`, pg/mysql2/@duckdb — the latter contains native bindings and must
  never be inlined); in the install form, **optional native dependencies must be lazily
  imported** (a static `import sharp` makes the entire install bundle fail to load in an
  install missing the platform binary).
- **`manifest.bundledDeps` (install-time supply contract)**: enumerates the
  dependency package names **already inlined** into the server/install artifact (= `dependencies`
  minus packages still imported externally by the artifact). The installer uses it to decide
  "artifact is self-contained → zero install". The field is locked by a **build-time assertion** in
  `@ginkgolab/app-build`: `assertBundledDeps` scans the external imports of the install/server/
  manifestMeta artifacts to compute the actual inlined surface, compares it item-by-item against
  `manifest.bundledDeps`, and fails the build on any mismatch (`serverInstallBuild` preset wires
  `onSuccess` by default; hand-written tsup configs must call
  `onSuccess: () => assertBundledDeps({ cwd: import.meta.dirname })`). The assertion also rejects
  "artifact externalizes a package not declared in package.json" (phantom). Dependency classes:
  contract-whitelist packages and heavy dependencies (`dsh-browser-view` / `playwright-core`) stay
  external and are supplied by the runtime; other light pure-JS deps are **inlined**
  (tsup `noExternal`) and listed in `bundledDeps`. Transition note: `ai` is still on the whitelist
  as a transitional entry — inline it in your next release.
- **Per-app private dependency trees**: each app has its own
  `plugins/apps/<enc>/node_modules` (app package + contract links + its privately downloaded deps);
  uninstalling removes only that app's tree, and same-named dependencies of different apps never
  interfere in version.
- dev source channel (`NODE_ENV !== "production"`): the host bootstrap resolves apps from
  workspace packages (client uses index definitions, server uses install merged definitions —
  see `src/lib/apps/workspaceAppsClientDev|InstallDev.ts`); production/CLI: plugins snapshot
  dist resolution.
- **Install model: the platform exclusively owns the plugins tree; npm only resolves and fetches.**
  npm's reify semantics contradict this tree (it prunes against its own ideal tree, treats symlinked
  entries as link nodes and runs their `prepare`, and writes a lockfile full of absolute global paths),
  so the installer (`src/lib/apps/pluginTree.ts`) splits responsibilities:
  1. **npm resolves** (`npm install --package-lock-only --legacy-peer-deps` — a version graph only, no
     tree, no scripts);
  2. **npm fetches** (`npm pack` downloads the tarball; every dependency is verified against the SRI in
     that lock);
  3. **the platform builds the tree** (extract → atomic swap → declare), shared by seed preinstall and
     dynamic install.
  Provisioning order decides who wins: **runtime first** (the closure the platform ships is the only
  combination that has been validated; a hit means link/materialize with zero download and offline
  support) → then whatever the resolution adds → **optional dependencies** (platform binaries) are
  skipped when the runtime lacks them. Consequences: declare real externals in `dependencies`
  (dependencies inlined into the bundle need not be declared — declaring them only costs a few harmless
  resolutions); **the published manifest is derived from the build output** — `scripts/lib/app-runtime-deps.mjs`
  scans the server bundles (`install` / `server` / chunks) for bare requires, and `publish-packages.mjs` rewrites
  `dependencies` to exactly that set at publish time (inlined declarations get stripped; undeclared externals are
  caught earlier by `pkg:verify`); runtime dependencies invisible to static scanning (`createRequire` loading, CLI
  binary lookup, asset directories) must be registered in `RUNTIME_EXTERNAL_ALLOWLIST` with a reason; and **major versions must match the platform runtime**, otherwise the runtime copy wins
  and the log names it — bundle that dependency instead (Tier 2) if you need another major. The runtime's flat
  versions are pinned to **the versions the host itself resolved** at CLI assembly time (post-install assertion in
  `scripts/assemble-cli.mjs`), so "the platform version" is not a coin flip: other versions of the same package are
  nested into the depending consumer's private `node_modules`.


- **Server-side package/asset resolution**: when an app/capability package must locate a dependency or asset by package name on the server, use `@ginkgolab/app-sdk/package-resolution` (pure filesystem resolution; strategies `from-anchor → module-anchor → workspace → plugin-home`). **Do not** write `createRequire(import.meta.url)` in server business code — Next/Turbopack rewrites module anchors inside chunks and breaks resolution (enforced by an architecture guard).

> ⚠️ registry.ts is imported by both the client component chain and server-side routes —
> **a static import of app definitions on either side blows up the other** (index definitions
> trigger a module-level `createContext` under the server condition; install definitions drag
> pg/duckdb into the browser bundle). App imports are allowed only in the two dev source
> channel files (enforced by architecture guards).

### 4.11 Developing Outside This Repo (dev-link)

Apps do not have to be developed in this repository. After globally installing `@ginkgolab/cli`, build the app in its own repo and attach it via a dev link:

```bash
# Step 1: scaffold (template stamped against the current platform contract:
# engines/clientAbi/deps are resolved at creation time)
ginkgo create my-app && cd my-app && pnpm install

# App repo: keep the build watcher running
pnpm dev        # tsup watch keeps dist/install.js fresh

# Anywhere: start the platform in dev mode (temporary link)
ginkgo dev ./my-app
```

- The CLI watches the app's build output directory and restarts the platform automatically on changes; client-side changes trigger a browser reload;
- Linked apps require build artifacts matching the published form: root export `publishConfig.exports["."]` pointing to the built install entry (ESM), client slots via the `manifest.clientEntry` IIFE;
- The build toolchain is consolidated in [`@ginkgolab/app-build`](https://github.com/HelloTomBruce/ginkgo/blob/main/packages/ginkgo-app-build/README.md): `serverInstallBuild` / `clientRuntimeBuild` dual-entry presets + the runtime shim plugin + the scaffold template (generated via `ginkgo create` — **never copy the template directory manually**; its token placeholders must be stamped by create against the current platform), never hand-copy tsup/shim configs;
- `ginkgo capabilities` lists every capability you can consume and every extension point you can declare (`--json` for tooling); `ginkgo app validate ./my-app` is a pre-publish static precheck (compat declarations / export shape / artifact presence);
- `ginkgo link/unlink/links` manage persistent links (`<storage root>/config/dev-apps.json`); linked apps are badged "Dev link" in the platform and their enable/disable/uninstall are CLI-managed;
- Dev mode executes local code (full local-machine access) and is for local development only; plain `ginkgo start` never loads links; **verify with a real install before publishing** (App Center or a local tarball).
- **Styling (Tailwind scan surface)**: the host CSS only scans base sources + `packages/ginkgo-components/src`, **not the external app sources** — utilities used by external components that are no longer referenced by base/components sources won't be generated (symptom: padding/size classes silently fail). Fix: re-run `pnpm gen:plugin-safelist` in the base repo to register the utilities used by external UIs into the `@source inline` safelist in `globals.css` (commit it together with the external style changes); for critical layout dimensions, scoped `<style>` blocks inside the component also work (see analytics `ComponentCatalogModal` for the precedent).

#### 4.11.1 Base Package Dual Export Forms (required reading for dev-link)

Base capability packages (`@ginkgolab/datasources` / `sandbox` / `components` / `app-kit`, etc.) maintain **two export maps** in package.json:

| Form | Field | Points to | Consumer |
| --- | --- | --- | --- |
| Development | `exports` | `./src/*.ts` (TS sources) | In-repo Turbopack (`pnpm dev`, compiles TS per file) |
| Published | `publishConfig.exports` | `./dist/*.js` (flat artifacts) | npm install (fields overwrite on `pnpm publish`) |

**Guardrails**: published-form artifact existence is checked by the tarball export validation in `pnpm pkg:verify`; cross-form subpath-set consistency and dev-export target existence are enforced by the permanent guard in `src/lib/packaging-guards.test.ts`.

**External Node direct-load caveat (pitfall)**: the dev-link host loads app build artifacts via native Node ESM dynamic import; external dependencies on `@ginkgolab/<pkg>` resolve through the workspace `exports` to **TS sources** — extensionless relative imports (`'./config'`) fail with `Cannot find module` under plain Node. Therefore **built app artifacts must not import base package source exports directly**; if a built artifact must depend on a base package externally, follow the ginkgo-apps precedent `scripts/rebuild-devlink-shims.mjs`: place a shim package.json (exports src→dist mapping) + dist entities under `node_modules/@ginkgolab/<pkg>` (note that `pnpm install` overwrites it; re-run afterwards). The registry install form (`publishConfig.exports` → dist) is unaffected.

#### 4.11.2 Dual React Instance Convergence for External Tests (vitest)

Under dev-link, the base repo's component chain (`@ginkgolab/components` and radix/lucide) resolves to the base repo's own react — a second instance apart from the external repo's test react. No runtime impact (the host ships a unified react), but external vitest runs must converge instances or you hit `invalid hook call` / lost context. Standard snippet (external `vitest.config.ts`; precedent: analytics `apps/analytics/vitest.config.ts`):

```ts
export default defineConfig({
  test: {
    // SSR-inline the base component chain to avoid dual React instances
    deps: { optimizer: { ssr: { include: ["@ginkgolab/components", "@ginkgolab/app-kit"] } } },
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: { react: path.resolve(__dirname, "node_modules/react"), "react-dom": path.resolve(__dirname, "node_modules/react-dom") },
  },
});
```




### 4.11 Publishing Exports (Entry Conventions)

| Subpath | Contents | Runtime environment |
| --- | --- | --- |
| `"."` | **Install definition** (npm install root export, loaded by the host resolving the bare package name) | Server |
| `./manifest` | Pure metadata (`AppManifest`, server-safe) | Server |
| `./server` | Runtime capabilities (tool assembly, prompt, action dispatch, `httpHandlers` route surface) | Server |
| `./install` | Install definition (same source as `"."`, explicit subpath) | Server |
| `./definition` | Full workspace definition (manifest + client contract + slot components, with `"use client"`) | Client |
| `./client` | Pure UI component collection | Client |
| `./isomorphic/*` | Isomorphic utilities (e.g. dashboard snapshot capture) | Both |
| `./client-runtime` | Plugin IIFE (`__GINKGO_PLUGIN__`, optional — the install-form carrier of workspace components) | Browser |

- The install definition's client contract is **pure data** (no component/function references,
  serializable by `GET /api/apps`'s JSON projection); slot components are loaded in the browser
  via `manifest.clientEntry` (IIFE, `__GINKGO_PLUGIN__`) and merged by `clientRuntimeMerge`
  (runtime overrides base).
- Tool assembly, health check, `checkEnvironment`, `dispatchAction`,
  `listArtifacts`/`refreshArtifact`, and `httpHandlers` are **all carried by the install
  definition itself** — there is no host runtimeServers branch in the install form; the static
  contract is the runtime totality.
- RSC safety of the root entry is guaranteed by the "pure-data client contract" (unlike the
  earlier "root entry inlines client components" ROOTLESS convention — that convention has
  died with the unification of the five apps onto the install root export).

### 4.11.1 App npm publishing (write-dist-manifest → publish/, since 0.4.2)

`npm publish`/`pack` **do not apply `publishConfig`** (exports rewriting is a pnpm-only
capability) — the publish form must be carried by a **build artifact**, with zero
mutations in the release pipeline ("editing code at release time" is an anti-pattern:
the published manifest never existed during build/test and is not reproducible):

1. **Build tail**: each app's `build` script ends with
   `node ../../scripts/write-dist-manifest.mjs` (ginkgo-apps) — producing a
   `publish/` staging dir = `package.json` (exports kept as `./dist/…` +
   dependencies as registry ranges) + `dist/` (tsup output copied verbatim) +
   LICENSE/README;
2. **Publish**: `npm publish` with working directory = `publish/` — the tarball
   unpacks to `package.json + dist/`, matching the host installer layout contract
   (the host loads `plugins/<pkg>/dist/install.js`; **publishing the dist/ folder
   directly makes the package root = dist contents with no dist/ subdir**, which
   breaks host resolution — caught on 0.4.4);
3. **CI**: the ginkgo-apps repo `release.yml` — a tag push `app-<name>-v<version>`
   triggers (tag/version consistency check → build → publish-form validation →
   `npm publish`; the repo Secret needs `NPM_TOKEN`).

**engines.platform semantics**: the compat gate compares against
`PLATFORM_APP_API_VERSION` (the app-facing API contract version, currently
`0.3.0`) — **not** the platform's npm version — so apps declare `>=0.3.0 <0.5.0`
(every 0.4.x platform speaks the 0.3.0 API). Declaring `>=0.4.1` is correctly
rejected by the gate (caught on 0.4.3).

**Dependency discipline**: `@types/*` never enter the install closure (pure type
stubs, zero runtime value; older versions have tarball member roots that violate
the `package/` prefix and trip the extraction guard); app dependencies are all
registry ranges (since ^0.4.1; the vendor-tarball transitional state is removed).

### 4.12 Datasource Ownership Model

Datasources are a **platform-global asset** owned by no app; the consumption chain has three
layers, and the host hardcodes no bindings:

```
Datasource inventory (platform-global)    config/datasources.json, a single global copy in the Settings Center
   ↓ apps declare consumption             server.requiresDataTools: true → the host assembles SQL tools
   ↓ session selection scope              the session record's enabledSources (undefined = follow globally enabled items)
```

| Concern | Owner |
| --- | --- |
| Config storage | `@ginkgolab/datasources`'s `createDatasourceManager` (the host only passes the path) |
| Config UI | Host Settings Center (platform-level tab, visible to all apps; the form's dbType enum consumes the capability package's `SUPPORTED_DB_TYPES`) |
| Tool assembly | Apps that declare `requiresDataTools` (assembled in the app's server entry; prefer the host canonical manager singleton, or build one from the storage root when standalone) |
| Session granularity | `enabledSources` (a session record field) |

**Apps that don't declare `requiresDataTools`**: datasources configured in the Settings Center
remain visible and usable (a global asset), but the app assembles no SQL tools — the Settings
Center shows a notice based on this declaration, so users are never left wondering "will what I
configured actually work?". For finer "per-app source scoping", use the
`permissions: ["datasources.read"]` + `toolPermissions` gate (which controls "can this app use
datasource tools", not "which sources it can use").

### 4.13 App-Owned HTTP Route Surface (the httpHandlers Seam, added in Phase 5)

An app may declare a **domain REST surface** in its server contract; a single host catch-all
(`/api/apps/[appId]/[...path]`) does gating and dispatch — the host no longer hand-writes
business API routes per app:

```ts
// AppServerContract addition (app-sdk)
interface AppHttpHandler {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path relative to the mount namespace /api/apps/`<appId>`/ (with :param segments) */
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<Response> | Response;
  /** Reserved slot for available modes; default is all modes. plan-mode read-only
      convergence is owned by the handler itself */
  scope?: "direct" | "plan" | "execute";
}
```

- `AppHttpRequest = { raw: Request; params: Record<string, string> }` — the raw request plus
  `:param` captures (decoded); the handler returns a standard `Response` (status codes/body are
  app-owned; thick-route orchestration implementations are reused with zero adaptation).
- Host gating is triple: app registered / app enabled / method+pattern matched; authentication
  is uniformly intercepted by the proxy over `/api/*`; plan-mode convergence is owned by the
  handler.
- First consumer: analytics' dashboard/methodology surface (`dashboards` CRUD,
  `:id/refresh`, `save-as-template`, `preview-query`, `from-template`, `methodology` — see
  `@ginkgolab/app-analytics/server/httpRoutes`). Orchestration implementations may share one
  thick-route handler with the action gateway (dispatchAction).


## 5. Workspace and Sandbox Boundaries

- A session can bind a workspace (`data/workspaces/_workspaces.json`, `session.workspaceId` →
  `WorkspaceRecord.path`); unbound sessions use the default sandbox
  `data/workspaces/{appId}/{sessionId}`.
- App file/command tools must funnel through `resolveSafeWorkspacePath` to stay inside the
  sandbox (path-traversal protection); the high-risk command blocklist + timeout + output caps
  follow `app-general/src/server/tools.ts`.

## 6. Artifact Protocol (The Platform Artifact System)

| Capability | Protocol | analytics implementation |
| --- | --- | --- |
| Ownership | `DashboardRecord.appId` (normalized to `analytics` when reading legacy records); lists filtered by `?appId=` | appId carried through the whole favorite/list/refresh chain |
| Enumeration | `listArtifacts(ctx) → AppArtifactItem[]` | Dashboard favorites → `{type: "dashboard"}` projection |
| Refresh | `refreshArtifact({artifactId}) → AppArtifactRefreshVerdict` (compute-only; the platform route handles persistence) | Live dashboard query replay + transforms recomputation + SpecChart materialization (zero LLM) |

Failure reasons are normalized: `readonly` (static snapshot) / `not-found` / `unsupported`
(refresh not enabled by the app) / `source-unavailable` / `replay-failed` / `dsl-invalid`. For
the HTTP mapping is provided by analytics' `httpHandlers`:
`POST /api/apps/analytics/dashboards/:id/refresh`.

## 7. Registration and Runtime Assembly

1. **Adding an app**: create `packages/apps/app-<id>/` with an index (full dev client definition) and an install entry (full server/install definition); add the package mapping to `src/lib/apps/workspaceAppsClientDev.ts` (index) and `src/lib/apps/workspaceAppsInstallDev.ts` (install), and add an entry to `config/apps.json`.
2. **Dev registration**: in the browser, `registerWorkspaceAppsForClient` registers the index (with real slot components); on the server, bootstrap loads `workspaceAppsInstallDev` and enriches the same `appRegistry` entry with the install definition's server contract.
3. **Install registration**: after the CLI/App Center installs the package into the plugins tree, bootstrap loads the install definition from the package root `"."`; slot components are delivered via the `clientEntry` IIFE and merged.
4. **Lookup**: `resolveRuntimeServer(appId)` is only a pass-through of `appRegistry.getEnabled(appId)?.server`; appId branches in the host are neither needed nor allowed. `analyze` reads `resolveAppPrompt` / `resolveAppTools` / `deliverable` / `onTaskFinish` generically.
5. **Artifact refresh**: once an app implements `refreshArtifact`, it is dispatched automatically by `record.appId`; analytics' HTTP route surface is provided by the app's own `httpHandlers`.

## 8. Testing and Evaluation Conventions

- **Unit/integration**: app packages ship their own `vitest.config.ts` (node environment); prompt
  snapshots and assembly behavior are locked inside the app package (see
  `app-analytics/src/server/analyticsServer.test.ts`:
  tool assembly degradation / cross-source registration / plan·build(+confirm) prompts /
  pendingPlan and structured payload handoff / certified-query injection).
- **Platform mechanism regression**: `packages/ginkgo-llm/src/handler.test.ts` +
  `evals/trajectories.test.ts` are driven with `resolveAppTools`/`resolveAppPrompt` stubs
  (mechanism/domain decoupling verification).
- **Real-model evaluation (Tier B)**: `src/evals/tier-b.real-model.test.ts` (inside the app
  package, auto-skipped without a Key): run the eval script inside the app project. Run it once
  before and once after any prompt/model change, and compare baseline compliance rate and cost.
- Consistency between the few-shot examples and component schemas is guarded by
  `promptExamples.test.ts` (full parsing via createParser).

## 9. Integration Checklist

- [ ] Define the workspace index (full client definition) and install entry (full server) with `defineApp()`; manifest.id matches `^[a-z0-9_-]{1,64}$`
- [ ] Exports split by purpose (root `"."` = install / `./manifest` server-safe / `./server` runtime / `./install` same-origin / `./definition` full definition / `./client` pure UI / optional `./client-runtime`); the root export's `exports` declare both `"import"` and `"default"`; tsconfig has no host paths reach-through
- [ ] welcomeMessage / presetQueries configured; default interaction mode declared
- [ ] Need data tools → `requiresDataTools: true` + resolveActive assembly in the app's server entry (failing sources degrade; prefer the host canonical datasources singleton)
- [ ] System Prompt produced autonomously by `buildSystemPrompt` (don't rely on platform built-in
      business sections; the injected defense section is force-appended by the platform — don't
      inline it again)
- [ ] Deliverable semantics → `AppDeliverableContract` (with evidence markers); plan→execute state
      handed off via `sessions.pendingPlan` (cleared on consumption)
- [ ] Artifacts (if any) → `appId` ownership + `listArtifacts` + (if refreshable) `refreshArtifact`
- [ ] Register in the two dev channel files (client index / server install) + a `config/apps.json` entry; production loads the plugins root export (zero host appId assembly)
- [ ] External dependencies (CLIs/services) → self-probing via `server.healthCheck` (don't expect
      the platform to know your command names)
- [ ] (optional) Install-time environment check → `server.checkEnvironment` (shallow-probe
      declaration, base executes + 30s guard + non-blocking degradation; reuses the same probe as
      healthCheck, see §4.8.1)
- [ ] Need data/sandbox/command capabilities → declare `manifest.permissions` +
      `server.toolPermissions` as a pair
- [ ] Need in-chat UiSpec component rendering → own a `createLibrary()` component library (must
      contain Root); built-in apps declare `client.uiSpecLibrary`, npm-distributed apps export
      `uiSpecLibrary` from `clientRuntime` instead and shim `@openuidev/react-lang` (see §3.1)
- [ ] (Optional but recommended) Internationalization: provide en entries via `client.messages`
      (first-screen copy first) + append `outputLanguageInstruction(ctx)` to the system prompt
      (i18n-plan §4/§5)
- [ ] Server-side package/asset resolution uses `@ginkgolab/app-sdk/package-resolution`; no `createRequire(import.meta.url)`
- [ ] `pnpm verify` all green (lint + typecheck + test + build); run the Tier B eval inside the app
      project once on prompt changes

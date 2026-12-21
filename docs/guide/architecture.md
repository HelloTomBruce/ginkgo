# 底座架构

Ginkgo 是**智能体应用平台**（不是单一定制产品）。分层与依赖方向恒为单向：**壳 → 应用 → 能力 → 协议**（逆向与跨层禁止）。

```text
┌────────────────────────────────────────────────────────────────┐
│ L4 宿主壳 src/（Next.js 16 / React 19）                        │
│  装配组合根（registry / runtimeServers / API 薄壳路由）         │
│  通用 UI 框架：ChatDashboard · ChatSidebar · MessageList 时间线 │
│  零应用领域语义——一切按应用声明渲染                              │
└──────────────┬─────────────────────────────────────────────────┘
               │ POST /api/analyze（Data Stream Protocol，按 appId 装配）
               ▼
┌────────────────────────────────────────────────────────────────┐
│ L3 应用包 packages/apps/*（协议：ginkgo-app-sdk）               │
│  app-general：沙箱+浏览器自动化工具 / ArtifactViewer 多维工作台  │
│  app-analytics / app-design / app-ppt / app-video：已迁出至      │
│  ginkgo-apps 单仓（npm 安装形态 / CLI 种子预装）                 │
├────────────────────────────────────────────────────────────────┤
│ L2 能力包 packages/ginkgo-*                                     │
│  sandbox（沙箱原子工具+权限档）· datasources（直连+只读网关）    │
│  browser（Playwright 浏览器自动化+权限档+会话作用域）            │
│  components（看板组件库+渲染基建+UI 原语）· chart-spec（spec 契约）│
│  web（轻量网页能力）· harness-core（通用 Agent 底座）            │
│  models（零依赖同构模型与 Provider 规范契约+元数据）            │
│  diagram（架构图能力）· app-kit（能力工具组合器，唯一聚合位）     │
├────────────────────────────────────────────────────────────────┤
│ L1 编排层 ginkgo-llm（领域中立）                                 │
│  streamText + 模型链韧性 + StreamHub 流中继 + 三维熔断 +         │
│  上下文投影治理 + 四接缝（prompt/tools/deliverable/onTaskFinish）│
├────────────────────────────────────────────────────────────────┤
│ L0 协议层 ginkgo-app-sdk：契约唯一事实来源（类型 + defineApp）   │
└────────────────────────────────────────────────────────────────┘
               │ 模型输出 ```ginkgo 代码块
               ▼
        UiSpecRenderer 流式渐进渲染为可交互看板
```

## 包结构

| 包 | 门面 | 职责 |
| --- | --- | --- |
| `packages/ginkgo-app-sdk` | `defineApp` / `AppPackageDefinition` | **L0 协议层**：manifest、客户端插槽、服务端契约、产物协议、消息区扩展 |
| `ginkgo-apps/apps/analytics`（已迁出，见 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)） | `createAnalyticsServer` | 智能数据分析师应用（深度应用）：三模式 prompt、schema 摘要、方法卡、跨源映射、数据源工具、看板产物域全自持 |
| [`ginkgo-apps/apps/design`](https://github.com/HelloTomBruce/ginkgo-apps) | `getDesignTools` | 体验设计工坊应用（已迁出平台仓库）：多端响应式视觉画板 (iframe)、设计系统 Token 大盘与样式合规审计 |
| `packages/apps/app-general` | `getGeneralTools` | 通用智能助手应用：沙箱原子工具（ginkgo-sandbox）+ 浏览器自动化工具（ginkgo-browser）、ArtifactViewer 多维工作台（文件/Git/终端/浏览器 Tab） |
| `ginkgo-apps/apps/ppt`（已迁出，见 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)） | `pptAppPackage` | 演示工坊应用：演示文稿工程、排版与导出 |
| `ginkgo-apps/apps/video`（已迁出，见 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)） | `videoAppPackage` | 视频创作工坊应用：HyperFrames 工程、关键帧故事板与视频渲染 |
| `packages/ginkgo-sandbox` | `createSandboxTools` | 沙箱工作区能力包：四原子工具（read/edit/write/bash）+ explorer 只读增强预设、full/readonly 权限档、run_command env 白名单 |
| `packages/ginkgo-browser` | `createBrowserTools` / `buildBrowserPromptSection` | 浏览器自动化能力包：dsh-browser-view（Playwright）→ AI SDK Tool 适配、full/readonly 权限档（装配层 allowlist 裁剪）、core/all 工具集、会话作用域隔离、prompt 同源派生 |
| `packages/ginkgo-models` | `isReasoningModel` / `resolveContextWindow` / `findPreset` | **L2 契约与元数据**：零依赖同构模型包。Provider 预设目录、模型参数归一化、推理判定、动态 models.dev 目录合并与缓存、上下文容量规范 |
| `packages/ginkgo-chart-spec` | `parseDashboardSpec` / `applyJsonPatch` | DashboardSpec 2.0 声明式状态树 + RFC 6902 JSON Patch 引擎（zod-only） |
| `packages/ginkgo-harness-core` | `ContextEngine` / `createTerminationTool` / `MCPClientManager` | 通用 Agent Harness：上下文裁剪压缩、洋葱模型工具切面、任务生命周期断言、三维预算防跑飞、MCP 连接池、FinOps 台账 |
| `packages/ginkgo-datasources` | `createDatasourceManager` / `QueryGateway` | 结构化数据源直连 + QueryGateway 安全网关 + 只读守卫管线 + Schema Card + Certified Queries 语义层 |
| `packages/ginkgo-components` | `analyticsLibrary` | 看板规范展示组件库（24 组件）+ 渲染基建（UiSpecRenderer / DSL 校验器 / FilterBus）+ 共享 UI 原语 |
| `packages/ginkgo-llm` | `createAnalyzeHandler` | **领域中立** LLM 编排：模型链韧性、StreamHub 流中继、三维熔断、上下文投影治理、四接缝 |
| `packages/ginkgo-web` | `createWebTools` | 轻量网页能力：web_fetch / web_search（后端适配契约可自建），SSRF 字面量防护 |
| `packages/ginkgo-app-build` | `createRuntimeShimPlugin` / `serverInstallBuild` | 应用包构建工具链（零依赖）：IIFE shim、tsup 预设、bundledDeps 断言、`ginkgo create` 模板母版 |
| `packages/ginkgo-app-kit` | `composeCapabilityTools` | **L2 聚合位**：sandbox/browser/web/diagram 一次预接线（会话作用域/权限档/prompt 段/toolPermissions 建议）；应用装配多能力包必须经 kit |
| `packages/ginkgo-cli` | `ginkgo`（bin） | CLI launcher + standalone 分发：start/dev/create/capabilities/link/doctor，seeds 首启幂等预装 |

宿主 `src/` 只保留：组合根装配（注册表 / bootstrap / 应用安装与种子预装）、通用 UI 框架（会话流/消息时间线/设置中心/应用中心）、API 薄壳路由（`/api/analyze`、`/api/apps/[appId]/action`、`/api/apps/[appId]/[...path]`、`/api/datasources/*`、`/api/cross-source`、`sessions`、`workspace` 等均为拆包转发；原 `/api/dashboards/*`、`/api/methodology` 已迁入 analytics 的 `httpHandlers`）。

**应用装载与依赖**：五个应用统一为 npm 安装形态（根出口 `"."` → install 定义，客户端插槽走 `clientEntry` IIFE）；dev 期浏览器用 index 定义、服务端由 bootstrap 用 install 定义富化。应用 server 契约自带全量运行时逻辑（工具/动作/产物/健康检查/生命周期），宿主 `runtimeServers.ts` 只透传注册表；应用运行时定位外部包/资产使用 `@ginkgolab/app-sdk/package-resolution`。

## 底座契约：插槽与能力

应用**声明**客户端插槽（宿主按声明渲染）、**实现**服务端接缝（宿主调用）、**消费**能力包工厂。完整契约见 [应用接入规范](/app-integration-guide)，摘要：

**客户端插槽**（`AppClientContract`）：`welcomeMessage`、`presetQueries` + `resolvePresetQueries`、`WorkspaceComponent` / `InputAccessoryComponent`、`sidebarTabs` / `sidebarQuickActions`、`dashboardToolbar`、`dashboardLibrary`（UiSpec 组件库）、`messageExtensions`、`workspaceView` / `workspaceMount`。

**服务端接缝**（`AppServerContract`）：`buildSystemPrompt` / `getTools` / `dispatchAction` / `httpHandlers` / `healthCheck` / `checkEnvironment` / `listArtifacts` / `refreshArtifact` / `onSessionEnd`，以及 `deliverable` / `onTaskFinish` 收尾契约；`ctx.mode`（direct/plan/execute）贯穿 prompt 与工具装配——plan 模式沙箱自动收敛为只读档。

**能力消费**：沙箱工具（`@ginkgolab/sandbox`）、浏览器自动化（`@ginkgolab/browser`）、轻量网页（`@ginkgolab/web`）、数据源网关（datasources）、看板渲染（components + chart-spec）、架构图（diagram）、能力工具组合器（`@ginkgolab/app-kit`，多能力包装配的唯一聚合位）、`zodTool` 等底座设施（harness-core）。能力包不 import 应用与宿主，经协议层类型解耦。

## 渲染管线

对话内 UI 由模型输出的 ` ```ginkgo ` 围栏 DSL 驱动，分四段：

```
提取  extractUiSpec()      仅认 ```ginkgo；取最后一个块；从正文剥离；识别围栏是否闭合
门控  Boolean(dashboardLibrary)  应用未声明组件库 → 整条链路关闭，代码块按正文渲染
渲染  UiSpecRenderer       流式节流（~8fps）+ ErrorBoundary(resetKey=content) 自愈
组件库 应用自持 createLibrary() 实例（内置经 manifest 声明 / npm 分发经 clientEntry 导出）
```

组件库分**双面**：React 面（浏览器渲染）与 Schema 面（`component: () => null`，供 Prompt
组件文档生成与 AST 校验），两面共用同一份 props 定义。宿主只搬运组件库、不解释其内容
（`unknown`），保持零应用领域语义。

看板侧的既有增强链路（`DashboardSpecRenderer` 场景）：解析校验 → FilterBus 跨组件联动
→ RFC 6902 JSON Patch 增量更新。

完整规范见 [UiSpec 渲染规范](/ui-spec-rendering-spec)。

# Ginkgo 架构能力地图（AI Agent 导航图）

> **本图是什么**：面向 AI agent（以及新加入的人类开发者）的仓库导航图——回答「这个平台是什么、分几层、一次请求经过哪些文件、我要找/改 X 应该去哪」。
>
> **事实来源优先级**：`AGENTS.md`（裁决规则）> `packages/ginkgo-app-sdk`（契约类型）> 各包 README（职责判据）> 本图（导航索引）。本图刻意做成**索引而非事实来源**：契约细节以代码为准，本图只负责告诉你代码在哪。若本图与代码漂移，以代码为准并顺手修图。
>
> 阅读约定：路径均相对仓库根；「L0–L4」分层编号全文通用。

## 目录

- [0. 快速定位速查表](#0-快速定位速查表)
- [1. 平台定位与分层总览](#1-平台定位与分层总览)
- [2. 关键数据流](#2-关键数据流)
- [3. L4 宿主壳 src/ 地图](#3-l4-宿主壳-src-地图)
- [4. L3 应用层 packages/apps](#4-l3-应用层-packagesapps)
- [5. L2 能力包地图 packages/ginkgo-*](#5-l2-能力包地图-packagesginkgo-)
- [6. L1 编排层 ginkgo-llm 与 harness-core 的边界](#6-l1-编排层-ginkgo-llm-与-harness-core-的边界)
- [7. L0 协议层 ginkgo-app-sdk（defineApp 契约全字段）](#7-l0-协议层-ginkgo-app-sdkdefineapp-契约全字段)
- [8. CLI（@ginkgolab/cli）](#8-cliginkgolabcli)
- [9. 存储与配置事实来源](#9-存储与配置事实来源)
- [10. 架构守卫清单](#10-架构守卫清单)
- [11. 质量门禁](#11-质量门禁)
- [12. 环境变量速查](#12-环境变量速查)
- [13. 文档索引](#13-文档索引)

---

## 0. 快速定位速查表

按任务找文件，这是全文最高价值的一张表。

| 我要找 / 改什么 | 去哪 | 备注 |
| --- | --- | --- |
| 应用注册表 / `DEFAULT_APP_ID` | `src/lib/apps/registry.ts` | 唯一定义，零应用包导入 |
| 运行时服务解析（server 契约透传） | `src/lib/apps/runtimeServers.ts` | 零 appId 字面量（守卫断言） |
| 启动引导顺序（谁注册应用） | `src/lib/apps/bootstrap.ts` + `src/instrumentation.ts` | instrumentation 是 Next 启动钩子 |
| 新增/修改一条 API 路由 | `src/app/api/**/route.ts` → §3.2 全表 | 薄壳：拆包 → 委托 → 状态码映射 |
| 应用领域 REST 接口 | 应用包 `server.httpHandlers`（宿主 catch-all 分发） | 例：看板 REST 在 analytics 应用内 |
| 主编排（一次请求的轮次装配） | `packages/ginkgo-llm/src/handler.ts`（`createAnalyzeHandler`） | 宿主 `/api/analyze` 只薄壳转发 |
| 跨请求基础设施（流中继/熔断/MCP/台账） | `packages/ginkgo-harness-core/src/` | 放置判据见 §6 |
| 系统提示词注入点 | 应用包 `server.buildSystemPrompt`；平台护栏 `packages/ginkgo-llm/src/platformPrompt.ts` | 领域文案永远归应用 |
| 给模型加工具 | 应用包 `server.getTools`；能力包工具工厂（§5） | 工具→权限映射 `server.toolPermissions` |
| 任务的终态收尾钩子 | `server.onTaskFinish`（契约唯一事实来源在 app-sdk） | llm `finishPipeline.ts` 调用 |
| 客户端插槽（欢迎语/推荐/工作台/工具渲染） | `packages/ginkgo-app-sdk/src/contracts/client.ts` | 字段全表见 §7 |
| 会话存储 / 历史读写 | `src/lib/sessionStore.ts`（服务端）；`src/lib/sessionApi.ts`（客户端 API 壳） | 落盘路径见 §9 |
| 存储根解析（`~/.ginkgo` 等） | `src/lib/storagePaths.ts` | 宿主唯一出口，禁止别处拼 cwd |
| 数据源清单 / 健康检查 / features 下发 | `packages/ginkgo-datasources/src/http/datasourcesHttp.ts` | 宿主 `/api/datasources/*` 薄壳挂载 |
| 新增数据库方言 | `packages/ginkgo-datasources/src/connectors/db/dialect.ts` 的 `DIALECTS` 注册 | 新方言文件 + 注册即接入 |
| 跨源联合分析映射 | `packages/ginkgo-datasources/src/crossSource.ts`；映射数据 `config/cross-source-map.json` | 三处联动判定 `resolveCrossSourcePairs()` |
| 看板渲染组件 / UiSpecRenderer | `packages/ginkgo-components/src/UiSpecRenderer.tsx` | 新增渲染组件检查清单见 `docs/ui-spec-rendering-spec.md` |
| 新增可复用 UI 原语（button/dialog/…） | `packages/ginkgo-components/src/ui/` | 三件套登记：实现+测试+exports/tsup 出口 |
| 主题颜色 / 动效 token | `packages/ginkgo-components/src/styles/theme.css` | 宿主 `globals.css` 只装配，禁止内联颜色 |
| 图表配色 | `var(--chart-1..6)`（theme.css） | 直接写进 SVG 属性 / inline style |
| MCP 服务器配置与探测 | `src/lib/mcpStore.ts`；连接池在 harness-core `./mcp` | 配置落 `<存储根>/config/mcp-servers.json` |
| 模型 / Provider 预设 | `packages/ginkgo-models/src/presets.ts`；宿主壳 `src/lib/llmProviders.ts` | 推理判定 `isReasoningModel` |
| 应用工具组合器（能力包装配） | `packages/ginkgo-app-kit/src/index.ts`（`composeCapabilityTools`） | 全仓唯一聚合位；应用禁自行拼装多能力包 |
| 技能目录段 / use_skill（用户技能库） | `packages/ginkgo-skills/src/`（loader/resolver/prompt/tool） | 加载 `~/.agents/skills/<id>/SKILL.md`；应用经 prompt.ts 组装目录段 + getTools 挂 use_skill（`skills-mechanism-plan.md`） |
| 应用私有存储 / 日志 / 测试桩 | `@ginkgolab/app-sdk` 子出口 `./storage` / `./logger` / `./testing` | 存储需声明 `app.storage`；日志零门槛；桩供应用测试 |
| 应用运行时通道注入（ctx.storage/mcp） | `src/lib/apps/appContextChannels.ts` | default deny：按 manifest.permissions 声明注入 |
| 应用运行态（seedVersion/审计留痕） | `src/lib/apps/appStateStore.ts`（`data/apps-state.json`） | config/apps.json 只剩声明面（D2） |
| 应用安装 / 更新 / 卸载 | `src/lib/apps/packageManager.ts`、`updateCheck.ts`、`appUpdater.ts`、`pluginTree.ts` | 高危开关见 §12 |
| plugins 安装树写入规则 | `src/lib/apps/pluginTree.ts` | 树的唯一所有者，npm 只做 pack |
| 种子应用首启预装 | `src/lib/apps/seedInstaller.ts`；CLI 种子 `packages/ginkgo-cli/seeds/` | 投影剥离规则 `scripts/seed-projection.mjs` |
| CLI 子命令实现 | `packages/ginkgo-cli/lib/cli/*.mjs`（入口 `bin/ginkgo.mjs`） | 命令表见 §8 |
| 架构守卫测试 | `src/lib/architecture-guards.test.ts` 等表见 §10 | 违反约束 = 测试失败 |
| 平台能力目录（机器可读 86 条） | `packages/ginkgo-app-sdk/src/capabilityCatalog.ts` | CLI `ginkgo capabilities` 消费 |
| 多语言词条（宿主轴） | `src/i18n/zh-CN.ts` / `en-US.ts` | 应用轴走 `client.messages`，AI 输出轴走 app-sdk `outputLocale` |
| 架构文档（概念版） | `docs/guide/architecture.md`（分层概念）、本文（导航索引） | 互为补充 |

---

## 1. 平台定位与分层总览

**Ginkgo 智能体应用平台**：统一对话宿主 + 可插拔应用体系 + 平台级 Agent 运行底座。不是单一定制产品——领域语义全部住在应用包，宿主零应用语义。

技术栈：Next.js 16（App Router）/ React 19 / TypeScript / pnpm workspace / Turbopack / vitest；Node `>=22.13`；模型调用走 Vercel AI SDK（`streamText`）。

```mermaid
flowchart TB
    subgraph L4["L4 宿主壳 src/（零应用领域语义）"]
        UI["通用 UI：ChatDashboard / MessageList / 设置中心 / 应用中心"]
        API["API 薄壳：/api/analyze · /api/apps/[appId]/[...path] · /api/datasources/*"]
        ROOT["组合根：registry · bootstrap · runtimeServers · seedInstaller"]
    end
    subgraph L3["L3 应用包（领域语义全自持）"]
        GENERAL["app-general（本仓源码）"]
        EXT["app-analytics / app-design / app-ppt / app-video（外仓 npm 安装）"]
    end
    subgraph L2["L2 能力包 packages/ginkgo-*"]
        CAP["sandbox · browser · web · datasources · components · models · diagram · app-build"]
    end
    subgraph L1["L1 编排"]
        LLM["ginkgo-llm（单请求轮次编排，领域中立）"]
        HC["harness-core（跨请求执行底座）"]
    end
    subgraph L0["L0 协议"]
        SDK["ginkgo-app-sdk：defineApp / 契约类型 / 能力目录"]
    end
    UI --> API --> ROOT
    API -- "按 appId 装配" --> LLM
    ROOT --> GENERAL & EXT
    GENERAL & EXT --> CAP
    GENERAL & EXT --> SDK
    LLM --> HC --> CAP
    LLM --> SDK
```

依赖方向恒为单向：**壳 → 应用 → 能力 → 协议**。逆向与跨层、应用间互引、能力间互引一律禁止（经协议层类型解耦）。内核链 `llm → harness-core → models` 为平台声明的内核依赖链，属上述「经协议层类型」约束下的既定豁免（eslint K1/K2 白名单承载）。五条底座原则的裁决细则见 `AGENTS.md` 与 `docs/guide/principles.md`。

---

## 2. 关键数据流

### 2.1 一次对话请求（POST /api/analyze）

```text
浏览器 ChatInput (src/components/chat/ChatInput.tsx)
  → src/lib/sessionApi.ts（Data Stream Protocol 客户端）
  → POST /api/analyze (src/app/api/analyze/route.ts)
      └─ createAnalyzeHandler({ ... })（packages/ginkgo-llm/src/handler.ts）
          1. appRegistry.getEnabled(appId) → runtimeServers.ts 透传出 AppServerContract
          2. buildSystemPrompt(ctx)：平台护栏（platformPrompt.ts 的 withPlatformGuardrails）
             + 应用领域 prompt（应用包自持文案）
          3. getTools(ctx)：能力包工具工厂产出 → server.toolPermissions 过滤（default deny）
          4. turnAssembly.ts：轮次装配（模式 plan/build、语言轴 localeTag、附件）
          5. contextProjection.ts + harness-core ContextEngine：上下文投影治理（预算裁剪压缩）
          6. harness-core 驱动执行：模型链韧性（providers/resilience）· StreamHub 流中继 ·
             三维熔断（时间 LLM_TASK_TIMEOUT_MS / token LLM_TASK_TOKEN_BUDGET / 步数 LLM_*_MAX_STEPS）·
             洋葱模型工具切面 · MCP 连接池
          7. 模型流式输出（含 ```ginkgo UiSpec 代码块）→ Data Stream Protocol 逐帧下行
          8. finishPipeline.ts → server.onTaskFinish（应用收尾钩子，契约唯一事实来源）
  → sessionStore.ts 落盘会话
```

### 2.2 客户端流式渲染

```text
useChatSessionController (src/hooks/) → sessionApi 流解析
  → uiMessage.ts / extractUiSpec.ts：抽 UiSpec 代码块与内容分块
  → MessageList → MarkdownContent / ToolInvocationCard / HumanInputCard
  → UiSpecRenderer（packages/ginkgo-components）：```ginkgo DSL 流式渐进渲染为可交互看板
  → MessageBlockExtension 槽位（应用按 kind/language 自绘块旁操作条，如 analytics 收藏/导出；宿主零语义）
工作台：WorkspaceSlot → 应用声明的 WorkspaceComponent（如 general 的 ArtifactViewer，
  经 useAppClientEntry 从 /api/apps/[appId]/client-entry 加载 IIFE 运行时）
```

### 2.3 动作 RPC 与领域 REST（catch-all）

| 通道 | 路由 | 分发 |
| --- | --- | --- |
| 动作 RPC | `POST /api/apps/[appId]/action` | `server.dispatchAction(action, payload, ctx)` |
| 领域 REST | `ALL /api/apps/[appId]/[...path]` | 按 `server.httpHandlers[]` 的 `method + pattern`（相对 `/api/apps/<appId>/`，含 `:param`）匹配 |
| 产物列表 / 刷新 | `server.listArtifacts` / `server.refreshArtifact` | 零 LLM 刷新判定 |

### 2.4 启动引导（首个请求之前）

`src/instrumentation.ts` → ① 解析存储根并下发 `GINKGO_RESOLVED_HOME`（能力/应用包据此对齐，禁止自行拼 cwd）→ ② 秘密迁移与保留策略 → ③ `bootstrapApps()`（`src/lib/apps/bootstrap.ts`）：

```text
1.  registry.initFromConfig(config/apps.json)   —— 只登记顺序与启用态
1.5 dev 源码通道（GINKGO_DEV_APPS）：workspaceAppsInstallDev 注册 install 合并定义
1.6 启动期孤儿清扫：安装/更新事务中途崩溃的 staging/备份目录
2.  载入 config 声明的第三方应用（plugins 树解析；单个失败不阻断其余）
2.5 dev-link 通道：外仓目录构建产物直载
（种子应用首启物理预装见 seedInstaller.ts，CLI 首启幂等）
```

---

## 3. L4 宿主壳 src/ 地图

红线：宿主**零应用领域语义**——不做 appId 比较（`registry`/`defaultAppsConfig` 白名单除外）、不静态 import 应用包（唯一白名单：`workspaceAppsClientDev.ts` / `workspaceAppsInstallDev.ts` 两个 dev 通道文件）、不拼 `process.cwd()+data/config`（唯一出口 `storagePaths.ts`）、不写死数据源 id、不硬编码颜色类。

### 3.1 组合根装配链（`src/lib/apps/`）

| 文件 | 职责 |
| --- | --- |
| `registry.ts` | 全局唯一 `AppRegistry` 单例（挂 globalThis 防热重载多实例）、`DEFAULT_APP_ID = "general"`、中性兜底包、`registerProjection`（浏览器侧纯数据投影） |
| `bootstrap.ts` | 启动引导（见 §2.4），产出载入报告 `getAppsBootstrapReport()` |
| `runtimeServers.ts` | `resolveRuntimeServer(appId)` —— 注册表透传，类型即 `AppServerContract` 本体 |
| `seedInstaller.ts` | CLI 种子应用首启物理预装（跳过权限握手、幂等游标 `seedVersion`） |
| `defaultAppsConfig.ts` / `appConfigServer.ts` | 内置缺省应用配置 / 存储根 `config/apps.json` 读取 |
| `packageManager.ts` | 安装/卸载/启停（npm pack → plugins 树落地） |
| `pluginTree.ts` | **plugins 树唯一所有者**：物理安装、依赖闭包供给声明 |
| `closureProvision.ts` | 依赖闭包供给（runtime 供给 vs registry 拉取，`contractAllowlist` 白名单判定） |
| `contractAllowlist.ts` | 白名单单一事实来源（`EXTERNAL_APP_PACKAGES` / `RUNTIME_SUPPLIED_L2` / `HEAVY_DEP_ALLOWLIST`） |
| `workspaceAppsClientDev.ts` / `workspaceAppsInstallDev.ts` | dev 源码通道双面文件（宿主静态 import 应用包的唯一白名单） |
| `devLinks.ts` | 外仓目录 dev-link（`GINKGO_DEV_APPS` 高危开关，持久链接 `config/dev-apps.json`） |
| `clientProjection.ts` / `localizeClient.ts` | npm 应用的纯数据客户端投影 / 多语言覆盖层合并 |
| `clientRuntimeBridge.ts` / `clientRuntimeMerge.ts` | IIFE 客户端运行时 shim 符号桥接与合并 |
| `permissionGate.ts` / `approvalRules.ts` / `appInstallGate.ts` | 权限声明挂载门 / 可序列化审批规则 / 安装开关门禁 |
| `capabilityNegotiator.ts` / `platformCapabilityProbes.ts` | 能力协商与平台探测（禁止执行外部命令——外部依赖由应用自治探测） |
| `envCheckRunner.ts` | 安装期环境校验（浅探测、非阻断，快照留痕） |
| `updateCheck.ts` / `appUpdater.ts` / `appTreeLocks.ts` | 应用更新检查 / 更新事务 / 树锁 |
| `appHandshake.ts` / `artifactHost.ts` / `appSpec.ts` | 交互握手 / 产物宿主面 / 包名 spec 校验 |

### 3.2 API 薄壳路由全表（`src/app/api/`）

| 路由 | 委托目标 |
| --- | --- |
| `analyze/route.ts` | `createAnalyzeHandler`（ginkgo-llm）；另挂 `metrics` sink；`GET` 查询运行中任务 |
| `metrics/route.ts`、`usage/route.ts` | 复用 analyze 的 metrics sink / usage 汇总 |
| `apps/route.ts` | 注册表 + 配置载入报告（应用目录） |
| `apps/[appId]/route.ts`、`toggle` | `packageManager`（详情/启停；dev-link 应用写操作拒绝） |
| `apps/[appId]/action` | `resolveRuntimeServer → dispatchAction` |
| `apps/[appId]/[...path]` | catch-all → 应用 `httpHandlers`（领域 REST 接缝） |
| `apps/[appId]/client-entry` | 应用 IIFE 客户端运行时下发（hash 缓存） |
| `apps/[appId]/assets/[...file]` | plugins 树静态资产（`getPluginsDir`） |
| `apps/install`、`updates/check`、`[appId]/update(-check)` | 安装（高危双门禁）/ 更新检查与执行 |
| `apps/dev-status` | dev-link 状态 |
| `datasources/*`（`/`、`/[id]`、`/[id]/distinct`、`/[id]/file`、`/[id]/schema-card(/refresh)`） | `getDatasourcesHttp()`（`src/lib/datasourcesHttp.ts` 单例）→ `@ginkgolab/datasources/http` 工厂 |
| `cross-source/route.ts` | 同上工厂（跨源映射读写，L2 `crossSource` 注册表） |
| `sessions`、`sessions/[id]`、`sessions/[id]/fork` | `sessionStore`（+ 应用会话投影 `AppSessionDetailProjection`） |
| `models`、`models/probe` | `src/lib/llmProviders.ts` 预设目录 / 连通性探测 |
| `mcp`、`mcp/probe` | `src/lib/mcpStore.ts`（配置 CRUD / 探测，`MCPServerConfig` 类型来自 harness-core `/mcp`） |
| `workspace`、`workspace/pick-folder`、`workspaces` | 工作区文件面 / 原生目录选择 / 工作区清单（`workspaceStore.ts`） |

### 3.3 `src/lib` 模块索引

| 分组 | 模块 |
| --- | --- |
| 会话与消息 | `sessionStore.ts`（服务端存储）、`sessionApi.ts`（客户端流 API 壳）、`messages.ts`、`uiMessage.ts`、`extractUiSpec.ts`、`contextUsage.ts`、`chat/promptInsertion.ts` |
| 存储与秘密 | `storagePaths.ts`（**存储根唯一出口**）、`jsonCollectionStore.ts`、`secrets.ts`（`secrets/` 分组落盘）、`storageRetention.ts` |
| LLM/模型 | `llmProviders.ts`（Provider 预设 + 视觉/推理判定）、`clientTools.ts`（客户端工具面） |
| 数据面壳 | `datasources.ts`（管理器单例）、`datasourcesHttp.ts`（L2 工厂挂载） |
| 工作区 | `workspaceStore.ts`、`workspaceResolver.ts`、`nativeFolderPicker.ts` |
| 基础设施 | `auth.ts`（`GINKGO_API_AUTH_TOKEN`）、`toast.ts`、`utils.ts`、`pinnedOrder.ts`、`activeAppStorage.ts`、`chatStreamDiagnostics.ts` |
| i18n | `../i18n/`（`zh-CN.ts` / `en-US.ts` / `server.ts`） |

### 3.4 UI 层

- **组装根**：`src/components/ChatDashboard.tsx`——单页应用唯一入口（`src/app/page.tsx` dynamic import），装配 Sidebar/Header/Input/MessageList/WorkspaceSlot/各 Modal。
- **`src/components/chat/`**：会话流全家桶（`ChatSidebar`、`ChatHeaderBar`、`ChatInput`、`MessageList`、`WelcomeScreen`、`WorkspaceSlot`、`SettingsModal`、`AppStoreModal`、`AppSwitcher`、`ModelSwitcher`、`ReasoningEffortSwitcher`、`ContextUsageIndicator`、`ToolInvocationCard`、`HumanInputCard`、`MarkdownContent`、`FilesWorkbenchPanel`、`DashboardPreviewModal`、`EnvCheckMatrix` 等）；子目录 `app-store/`（应用中心）、`datasources/`（数据源设置）、`engine/`（引擎设置）、`governance/`、`mcp/`。
- **`src/hooks/`**：`useChatSessionController`（会话控制）、`useSessionManager`、`useActiveApp`、`useEnabledApps`、`useClientAppCatalog`、`useAppClientEntry`（IIFE 加载）、`usePresetQueries`（`resolvePresetQueries` 插槽运行时解析）、`useWorkspaceContext`、`useDashboards`、`useDashboardActions`、`useLlmSettings`、`useHarnessSettings`、`useProviderCatalog`、`useDevAppReload`、`useStreamingSessionTracking`。
- **UI 原语**：宿主不保留 `src/components/ui/`——全部直连 `@ginkgolab/components/ui/*`（§5）。

### 3.5 主题与 i18n 装配

- `src/app/globals.css` 只做 `@import`：`packages/ginkgo-components/src/styles/theme.css`（token 唯一事实来源）+ `tailwind.css`（`@theme inline` 适配）+ 打印**版式**/滚动条。禁止再内联颜色；`brand`=青玉结构色、`gold`=秋金签名色（永不做主按钮底/正文）、`info` 只给纯信息。守卫：`theme-contract` / `theme-contrast` / `ui-contract` 测试。
- 暗色跟随系统 `prefers-color-scheme`（token 暗色块覆写，组件不写 `dark:` 类）；动效只用 `duration-quick|base|panel|brand` 分级；微字号只用 `text-2xs`/`text-11`；实心底文字配 `*-on-solid` token。
- i18n 三条语言轴：宿主词条（`src/i18n/`）、应用词条（`client.messages` BCP-47 覆盖层）、AI 输出语言（app-sdk `outputLocale` + llm `localeTag.ts`）。

---

## 4. L3 应用层 packages/apps

### 4.1 仓内应用：`app-general`（`@ginkgolab/app-general`，private）

通用智能助手，随 CLI 分发的种子应用（首启物理预装）。源码结构：

```text
src/
  index.ts          # defineApp 包定义（静态 server 面：buildSystemPrompt/needsWorkspace/requiredCapabilities）
  manifest.ts       # 完整客户端契约（含组件引用）
  manifestMeta.ts   # 服务端安全纯元数据（与组件分离，可 JSON 投影）
  clientContract.ts # 纯数据客户端字段（投影面）
  prompt.ts         # 领域系统提示词
  install.ts        # npm 安装形态根出口（install 合并定义）
  clientRuntime.ts  # IIFE 客户端运行时（插槽组件桥接）
  client/           # ArtifactViewer（文件/Git/终端/浏览器 Tab 多维工作台）、Diagram 工具预览等
  server/index.ts   # getGeneralTools / checkGeneralHealth / dispatchGeneralAction / onSessionEnd
```

声明要点：`workspaceMount: true`、`defaultInteractionMode: plan`、`approvalRules`（run_command danger + argsMatch 高危命令正则）、`messageExtensions`（planConfirm + toolSettledHint）、`toolRenderers`（diff/terminal/diagram 组件）、`requiredCapabilities: [workspace_sandbox, filesystem, bash, browser, diagram]`。工具来源：`ginkgo-sandbox` + `ginkgo-browser` + `ginkgo-diagram` + `ginkgo-web` + `ginkgo-skills`（use_skill；prompt 目录段 renderSkillsCatalog）。

### 4.2 外仓应用（npm 安装形态，勿在仓内重建源码）

`@ginkgolab/app-analytics`（数据分析：三模式 prompt、数据源/跨源工具、方法卡、看板产物域全自持，server 面为 `createAnalyticsServer(deps)` 工厂）、`@ginkgolab/app-design`、`@ginkgolab/app-ppt`、`@ginkgolab/app-video`——全部迁出至 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps) 单仓，经应用中心 npm 安装。白名单单一事实来源：`src/lib/apps/contractAllowlist.ts` 的 `EXTERNAL_APP_PACKAGES`。

> ⚠️ `packages/apps/app-analytics/` 目录在本仓只剩陈旧 `dist/` 残影（dev-link 测试产物），无 src 无 package.json——不是仓内包，别把它当事实来源。

### 4.3 应用装载四通道

| 通道 | 触发 | 入口 |
| --- | --- | --- |
| 种子预装 | CLI 首启 | `seedInstaller.ts`（tarball 物理装进 plugins，幂等） |
| npm 安装 | 应用中心 / API | `POST /api/apps/install`（`GINKGO_ALLOW_APP_INSTALL` + `GINKGO_APP_INSTALL_TOKEN` 双门禁） |
| dev 源码通道 | 本仓开发 | `workspaceAppsClientDev` / `workspaceAppsInstallDev`（客户端 index 定义 + 服务端 install 合并定义） |
| dev-link | 外仓开发 | `ginkgo dev <目录>` / `ginkgo link`（`GINKGO_DEV_APPS=1` 才生效） |

---

## 5. L2 能力包地图 packages/ginkgo-*

| 包 | 门面出口 | 一句话职责 | 关键文件 |
| --- | --- | --- | --- |
| `ginkgo-app-sdk` | `defineApp`、`validateAppDefinition`、`pickClientData` + 子出口 `./secrets`/`./storage`/`./logger`/`./testing`/`./package-resolution` | **L0**：契约唯一事实来源（客户端契约数据面/运行时面分面；三档定义验证器） | `src/contracts/{manifest,client,server,storage,mcp,kit}.ts`、`define.ts`、`validate.ts`、`capabilityCatalog.ts`（86 条） |
| `ginkgo-llm` | `createAnalyzeHandler`、`./context` | **L1**：单请求轮次编排（领域中立） | `handler.ts`、`turnAssembly.ts`、`finishPipeline.ts`、`streamPipeline.ts`、`contextProjection.ts`、`platformPrompt.ts` |
| `ginkgo-harness-core` | `ContextEngine`、`createTerminationTool`、`MCPClientManager` + 12 子出口 | **L1 底座**：跨请求执行与治理 | `core.ts`、`stream/`、`guardrails/`、`mcp/`、`finops/`、`config/envLoader.ts`（HARNESS_* 变量清单） |
| `ginkgo-sandbox` | `createSandboxTools`、`./permission`、`./prompt`、`./tools` | 沙箱原子工具（read/edit/write/bash） | `tools.ts`、`permission.ts`（preset×permission 正交）、`checkpoints.ts` |
| `ginkgo-browser` | `createBrowserTools`、`./prompts`、`./tools`、`./types` | Playwright 浏览器自动化（重交互） | `browser.ts`、`tools.ts`、`prompts.ts` |
| `ginkgo-web` | `createWebTools`、`./prompt` | 轻量网页能力（web_fetch/web_search，轻常态） | `tools.ts`、`fetchPage.ts`、`search.ts` |
| `ginkgo-skills` | `loadSkillsFromDir`、`createUserSkillsResolver`、`renderSkillsCatalog`、`createUseSkillTool` | 技能包：`~/.agents/skills/<id>/SKILL.md` 统一加载（渐进披露：目录段选型 + use_skill 按需取回组装指令） | `loader.ts`、`resolver.ts`、`assembler.ts`、`prompt.ts`、`tool.ts` |
| `ginkgo-datasources` | `createDatasourceManager` + 11 子出口 | 数据源直连 + QueryGateway 只读网关 + Schema Card + Certified Queries | `manager.ts`、`connectors/db/dialect.ts`、`gateway/`、`http/datasourcesHttp.ts`、`crossSource.ts` |
| `ginkgo-components` | `analyticsLibrary` + `./ui/*`（16 原语）+ `./styles/*` | UiSpec 渲染基建 + 看板组件库 + 全部共享 UI 原语 + 主题 token | `UiSpecRenderer.tsx`、`uiSpecDslValidator.ts`、`ui/`、`styles/theme.css` |
> **chart-spec 退役注记（2026-12-22）**：`@ginkgolab/chart-spec`（DashboardSpec 2.0 + JSON Patch，zod-only）已随 v2 归账（grid-layout-plan §6.6）退役出 base workspace——权威副本迁外仓 `ginkgo-apps/packages/chart-spec`（workspace 私有，analytics 自持消费）；npm 旧版本仍可安装但停止更新。`cap.chart_spec` 平台能力（宿主侧 spec 物化）不受影响。
| `ginkgo-models` | `isReasoningModel`、`resolveContextWindow`、`findPreset` + `./presets` | 零依赖同构模型/Provider 契约与元数据 | `presets.ts`（20+ 厂商）、`catalog.ts`（models.dev 动态合并）、`utils.ts` |
| `ginkgo-diagram` | `createDiagramTools` + `./client`、`./prompts`、`./presets` | 出版级单文件 HTML 图表 + 旧图导入（Mermaid/draw.io/Excalidraw/PlantUML）+ 校验导出 | `tools.ts`、`checks/`、`exporter/`、`validators/`、`references/`（Python 脚本） |
| `ginkgo-app-build` | `.`、`./presets`、`./bundledDeps` | 应用包构建工具链（零依赖）：IIFE shim、tsup 预设、模板 | `index.mjs`、`shims/`、`template/`（`ginkgo create` 母版） |
| `ginkgo-app-kit` | `composeCapabilityTools` | **L2 聚合位**（S1）：唯一允许 import 全部能力包——sandbox/browser/web/diagram 一次预接线（会话作用域/权限档/prompt 段/toolPermissions 建议） | `src/index.ts`；K2 白名单单向（kernel-boundary K4 豁免表） |
| `ginkgo-cli` | `bin` → `ginkgo` | CLI launcher + standalone 分发 | `bin/ginkgo.mjs`（141 行入口）、`lib/cli/`、`runtime/`、`seeds/` |

**非发布包**（private）：`ginkgo-browser`、`app-general`；其余 13 个可发布包经 `scripts/published-packages.mjs` 登记（版本纪律：Changesets 按包独立版本，`pnpm release:plan` / `pnpm release:publish` 只处理待发布集合；内部依赖 `workspace:^` 发布为 `^x.y.z`；CLI 为全量聚合分发物，随内容升版）。

**components 出口分层**（layering-guard 固化）：根入口与 `./ui/*` 是 `"use client"` 渲染面；`./server` 是 isomorphic 纯 zod 面（RSC 安全）；带 `"use client"` 的模块禁止 import `./server` 出口标识。

**UI 原语选型**：`select-radix`/`tabs-radix`（Radix compound，宿主用）；`select`/`tabs`（自绘，插件 IIFE 场景）；`dialog`（宿主）/ `dialog-plain`（零 Radix、内置焦点陷阱/滚动锁，模态插件场景）。新增可复用 UI 组件一律进 components 包三件套登记。

---

## 6. L1 编排层 ginkgo-llm 与 harness-core 的边界

两包 README 首屏各有一节互为镜像的「代码放置判据」，裁决一切新代码归属：

| 问 | 是 → | 否 → |
| --- | --- | --- |
| 这段代码的生命周期是否长于单次对话请求、且不感知「轮次」语义？（流中继、熔断器、任务存储、MCP 连接池、成本台账、韧性 provider、上下文引擎） | `harness-core` | `ginkgo-llm` |
| 这段逻辑的生命周期是否等于一次 POST？（turnAssembly、finishPipeline、上下文投影治理、平台 prompt 接线） | `ginkgo-llm` | 上沉 harness-core 或下探能力包 |

**领域中立红线**：`ginkgo-llm` 禁止任何应用领域语义——prompt/工具/交付物文案一律经四接缝由应用包注入：`resolveAppPrompt` / `resolveAppTools` / `deliverable` 契约 / `onTaskFinish` 钩子。所有 prompt 经 `withPlatformGuardrails` 注入 Untrusted Data Handling 平台护栏。

harness-core 配置面：约 40 个 `HARNESS_*` 变量（含 `LLM_*` 兼容别名），清单唯一来源 `packages/ginkgo-harness-core/src/config/envLoader.ts`。

---

## 7. L0 协议层 ginkgo-app-sdk（defineApp 契约全字段）

`defineApp()`（`packages/ginkgo-app-sdk/src/define.ts`）：纯标识函数 + 运行时校验（`manifest.id` 匹配 `/^[a-z0-9_-]{1,64}$/`、`client.welcomeMessage` 必填），返回 `AppPackageDefinition { manifest, client, server }`。

### manifest（`packages/ginkgo-app-sdk/src/contracts/manifest.ts`）

| 字段 | 说明 |
| --- | --- |
| `id` / `name` / `description` / `icon` / `version?` | 身份（id 必填） |
| `engines?.platform` / `clientAbi?` | 平台版本 semver 范围 / 客户端 ABI 版本（运行时盖章） |
| `package?` / `clientEntry?` / `bundledDeps?` | npm 包名 / IIFE 客户端入口 / 产物自包含依赖清单（`assertBundledDeps` 构建期断言） |
| `category?` / `tags?` / `author?` | 展示元数据 |
| `permissions?: AppPermission[]` | 权限声明：`datasources.read` / `workspace.read` / `workspace.write` / `shell.execute` / `network.outbound` / `mcp.access`（未映射工具一律不挂载） |
| `lifecycle?` | `onInstall` / `onUninstall` / `onUpdate` / `onHealthCheck` |

### client（`packages/ginkgo-app-sdk/src/contracts/client.ts`）——UI 能力声明

| 字段 | 说明 |
| --- | --- |
| `welcomeMessage`（**必填**） | 会话首屏欢迎语（禁承载诊断信息） |
| `presetQueries` / `resolvePresetQueries?` | 推荐列表：静态声明 / 运行时解析插槽（后者优先） |
| `defaultSessionTitle?` / `defaultInteractionMode?`（plan\|build）/ `streamingHint?` | 会话缺省 |
| `messages?` | BCP-47 多语言覆盖层 |
| `WorkspaceComponent?` / `hasWorkspace?` / `workspaceMount?` / `workspaceTitle?` | 工作台插槽 |
| `InputAccessoryComponent?` / `hasInputAccessory?` | 输入区附件插槽（如数据源多选器） |
| `sidebarTabs?` / `sidebarQuickActions?` / `settingsSections?` | 侧栏与设置插槽 |
| `uiSpecLibrary?` / `MessageBlockExtension?` | UiSpec 组件库声明（围栏渲染门控）与消息内容块扩展（应用自绘操作条，v0.5 起宿主零看板语义） |
| `messageExtensions?`（planConfirm / completion / toolSettledHint） | 消息区扩展 |
| `toolRenderers?` | 工具结果自定义渲染 |
| `approvalRules?` | 审批规则（可序列化 `argsMatch`，宿主通用执行） |

### server（`packages/ginkgo-app-sdk/src/contracts/server.ts`）——运行时接缝（签名权威位置）

| 接缝 | 签名要点 |
| --- | --- |
| `buildSystemPrompt(ctx)` | 领域系统提示词（平台护栏由 llm 侧叠加） |
| `getTools(ctx)` | 工具装配（`Record<name, tool>`）；`toolPermissions` 过滤，default deny |
| `defineTool` / `defineTools`（`contracts/tools.ts`） | 工具定义类型契约：`execute` 入参从 schema 自动推导（`ToolInputSchema<S>` 结构接口，zod 天然满足）；恒等 helper，键级类型经字面量推断承载——第三方写一遍 schema 即得参数类型与补全 |
| `dispatchAction(action, payload, ctx)` | 动作 RPC 网关（`/api/apps/[appId]/action`） |
| `httpHandlers?: AppHttpHandler[]` | 领域 REST（`method + pattern + handler + scope`，catch-all 分发） |
| `listArtifacts(ctx)` / `refreshArtifact({artifactId})` | 产物协议（刷新零 LLM） |
| `deliverable?` | finish_task 终态语义 + evidenceMarkers/planModeMarkers |
| `onTaskFinish(event)` | 任务收尾钩子（契约唯一事实来源） |
| `onSessionEnd(sessionId)` | 会话结束释放资源 |
| `healthCheck(ctx)`（宿主缓存 30s）/ `checkEnvironment(ctx)` | 健康 / 安装期浅探测 |
| `needsWorkspace?` / `requiresDataTools?` / `requiredCapabilities?` | 声明运行时需求（宿主注入 ctx.workspace） |
| `noApiKeyMessage?` / `summaryPromptBuilder?` | 缺 Key 文案 / 会话摘要 prompt 定制 |

能力可发现性：`capabilityCatalog.ts` 86 条机器可读目录（与契约 keyof 类型层相等守卫）；`ginkgo capabilities` 命令与 `ginkgo app validate` 均消费它。`requiredCapabilities` 未知词汇仅告警不拦截（前向兼容第三方）。

---

## 8. CLI（@ginkgolab/cli）

入口 `bin/ginkgo.mjs`（薄分发器）→ `lib/cli/*.mjs` 命令模块：

| 命令 | 实现 | 说明 |
| --- | --- | --- |
| `ginkgo` / `start [--daemon]` / `stop` | `lib/cli/start.mjs` | 拉起 standalone 运行时；后台运行与优雅停机 |
| `dev [目录]`、`link` / `unlink` / `links` | `start.mjs`、`links.mjs` | 外仓应用开发链接（高危，`GINKGO_DEV_APPS`） |
| `create <目录>` | `create.mjs`（模板 `templates/app/` ← app-build `template/`） | 应用脚手架 |
| `capabilities [条目id]`、`app validate <目录>` | `app-cmds.mjs`、`capability-matrix.mjs`、`contract-doc.mjs` | 能力目录渲染 / 应用静态预检 |
| `doctor` | `doctor.mjs` | 环境自检 |
| `config` / `version` / `help` | 内联 bin | `.env` 路径与模板 |

分发结构：`runtime/`（Next.js standalone 产物，package 名 `ginkgo-standalone-runtime`）+ `seeds/`（`apps.json`、`apps/*.tgz`、`datasources.json`、`mcp-servers.json`、`certified-queries.json`、`cross-source-map.json` 空模板）。seeds 由 `pnpm cli:assemble`（`scripts/assemble-cli.mjs`）从本地 `config/` **投影**生成——剥离本机运行时字段（`scripts/seed-projection.mjs` 的 `RUNTIME_ONLY_FIELDS`）与凭据；守卫 `packaging-guards.test.ts` 拦截漂移。

---

## 9. 存储与配置事实来源

存储根解析（0.3.0 起**不猜目录**）：`GINKGO_HOME`/`GINKGO_DATA_DIR` 显式 → `GINKGO_LOCAL_STORAGE=1` 时 cwd（`pnpm dev`/`pnpm start` 自动注入）→ 默认 `~/.ginkgo`。唯一出口 `src/lib/storagePaths.ts`（经 instrumentation 下发 `GINKGO_RESOLVED_HOME` 给能力/应用包）。

```text
<存储根>/
  config/            # 可备份配置：apps.json（应用注册+启用态+种子游标）
                     #   datasources.json（只存 secretRef，不存连接串）
                     #   mcp-servers.json（令牌在 secrets/）· cross-source-map.json（跨源映射）
                     #   certified-queries.json（语义层）· dev-apps.json（持久 dev-link）
  data/              # 运行数据：sessions/ · dashboards/ · schema-cards/ · files/ · workspaces/
                     #   （stream-tasks/ 为 LLM_TASK_STORE=file 的默认落盘目录）
  plugins/           # 应用安装树：apps/<编码包名>/（pluginTree.ts 唯一所有者；npm 只 pack 不 reify）
                     #   <enc>/.resolved.json = 该应用实际装了什么（依赖审计/冻结安装依据）
  secrets/           # 0700 目录 / 0600 文件：<分组>/<id>.json（datasources/ · mcp/）
  logs/
```

仓库内的 `config/`、`data/` 是**本地开发运行目录**（`GINKGO_LOCAL_STORAGE=1`），源码禁止 import 这两个目录的内容（守卫断言）。

---

## 10. 架构守卫清单

约束已固化为测试（CI 必跑），违反 = 测试失败。**单一登记处：`src/lib/guards-manifest.ts`**（元守卫强制登记）。主清单 `src/lib/architecture-guards.test.ts`：

| 守卫 | 规则 |
| --- | --- |
| **守卫清单元守卫** | 全部守卫登记于 `guards-manifest.ts`；guard/boundary 同名测试不登记即红 |
| **内核边界机械化**（kernel-boundary） | K3：llm 单请求层禁 globalThis；K4：eslint K1/K2 覆盖完整性 + 新 ginkgo-* 包强制归类（K1/K2 方向规则在 `eslint.config.mjs`，warn 档） |
| **文档路径存在性**（docs-path-guard） | 核心文档中具体 packages/ src/ 路径必须真实存在（外仓迁移残留直接红） |
| 厂商关键词 | 宿主 `src/**` 不得出现具体应用的厂商 CLI 名 |
| 厂商关键词 | 宿主 `src/**` 不得出现具体应用的厂商 CLI 名 |
| 外部命令 | 能力协商/平台探测文件不得执行外部命令（应用自治探测） |
| 存储根 | 宿主不得自己拼 `process.cwd()+data/config` |
| 依赖定位 | 包的服务端依赖定位不得直连 `createRequire`（须走 L0 `package-resolution`） |
| 依赖单向 | 应用/能力包不得 import 宿主 `@/` |
| 运行目录 | 源码不得 import 运行期目录（`config/`、`data/`） |
| 组合根坍缩 | `runtimeServers.ts` 零 appId 字面量；`src/lib` 禁 appId 字面量（白名单 registry/defaultAppsConfig） |
| 装配链 | 宿主装配链不得静态 import 应用包（白名单 dev 两文件；client 面禁 install 导入） |
| 旧路由 | analytics 领域 REST 旧路由（`/api/dashboards/*`、`/api/methodology`）不得回潮 |
| shim 唯一 | 运行时 shim 只允许 `@ginkgolab/app-build` 一份 |
| 环境白名单漂移（mcp-env-drift-guard） | harness-core `MCP_STDIO_ENV_BASE_KEYS` 与 sandbox `SAFE_ENV_KEYS` 语义同源两份清单的键集差——一侧增删而另一侧未同步直接红（强制显式裁决：同步键集或记录分叉理由） |
| dev 双面 | dev 通道双面映射必须同键集 |
| 数据源路由面 | 宿主数据源路由不得 import 应用包；表单必须覆盖能力包声明的全部 dbType |
| 安装门禁 | 安装/更新接口的高危开关必须存在 |
| 文档回潮 | 根 `package.json`/`README.md`/`AGENTS.md` 不得引用非 workspace 且非白名单的 `@ginkgolab/*` 包 |
| **独立版本发布链路**（release-guards） | 内部运行时依赖统一 `workspace:^`；包级 tag/待发布计划/0.x major 守卫；嵌入容器闭包（browser→app-kit→app-general→cli）；发布 manifest 无 `workspace:` 泄漏且内部范围满足当前版本 |

外围守卫测试（同在 `src/lib/`）：`theme-contract`（禁硬编码色板类/任意值绕过）、`theme-contrast`（亮暗 34 组合 ≥4.5:1）、`ui-contract`（禁裸 ms 动效/定值 px 字号）、`i18n-guard` / `i18n-contract`、`docs-contract`、`capability-matrix-guard`、`packaging-guards`（config↔seeds 漂移）、`cli-seeds-guard`、`cli-template-guard`；`src/lib/apps/trustClass.guard.test.ts`（trust class 防伪造/G10 种子 id 保护区）；components 包内 `layering-guard`（出口分层）。

---

## 11. 质量门禁

```bash
pnpm verify        # 四道串联：lint → typecheck → test → build（提交前跑这一条）
pnpm lint / pnpm typecheck / pnpm test / pnpm build
pnpm dev           # 开发服务器（端口 3006；自动 GINKGO_LOCAL_STORAGE=1）
pnpm dev:clean     # 清 .next 后启动（install/改包名后 Turbopack 缓存怪错先跑这个）
pnpm changeset / pnpm release:plan / pnpm pkg:verify / pnpm pkg:smoke   # 独立版本与发布校验
pnpm cli:assemble / pnpm cli:smoke                       # CLI 组装与冒烟（改 config/*.json 后必须 assemble）
```

发布链路：日常 PR 写 changeset → 合并 main 生成 Version Packages PR → 合并后 Release workflow 按包级 tag 计算待发布集合，发版前全量构建 + `pnpm verify`，只发布/校验待发布集合（仅 CLI 待发布时额外 assemble + `cli:smoke`）。旧 `vX.Y.Z` 统一 tag 已停用。npm 大包上传后有 validating 静默期（tarball 直链 200 才算上线，勿重跑）——详见 `docs/package-publishing.md`。

---

## 12. 环境变量速查

完整表：`docs/guide/environment-variables.md`。高频子集：

| 变量 | 作用 |
| --- | --- |
| `OPENAI_API_KEY`/`LLM_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL` | LLM 接入（页面设置优先于 env） |
| `LLM_TASK_TIMEOUT_MS` / `LLM_TASK_TOKEN_BUDGET` / `LLM_MAX_CONCURRENT_TASKS` | 成本护栏三道闸 |
| `LLM_BUILD_MAX_STEPS` / `LLM_PLAN_MAX_STEPS` / `LLM_MAX_OUTPUT_TOKENS` / `LLM_TOOL_OUTPUT_MAX_BYTES` / `LLM_TOOL_TIMEOUT_MS` | 步数与输出熔断 |
| `LLM_FALLBACK_MODELS` / `LLM_MAX_RETRIES` / `LLM_REQUEST_TIMEOUT_MS` | 模型链韧性（请求体同名优先） |
| `LLM_TASK_STORE`(memory/file/redis) + `REDIS_URL` + `LLM_INSTANCE_ID` | 多副本部署（见 `docs/llm-harness-multi-instance.md`） |
| `HARNESS_*` | harness-core 分层配置（约 40 个，`packages/ginkgo-harness-core/src/config/envLoader.ts` 为清单） |
| `GINKGO_HOME` / `GINKGO_DATA_DIR` / `GINKGO_LOCAL_STORAGE` | 存储根（§9 解析顺序） |
| `GINKGO_API_AUTH_TOKEN` | 全站 `/api/*` Bearer 鉴权 |
| `GINKGO_ALLOW_APP_INSTALL` + `GINKGO_APP_INSTALL_TOKEN`（+ `GINKGO_ALLOW_LOCAL_APP_PACKAGE`、`GINKGO_APP_INSTALL_FROZEN`） | 应用安装高危门禁 |
| `GINKGO_DEV_APPS` / `GINKGO_DEV_APP_PATHS` | dev-link 高危开关 |
| `GINKGO_RESOLVED_HOME` | 平台启动期自动注入，勿手设 |

CLI 形态下 `.env` 放 `<存储根>/.env`（`ginkgo config` 查看模板；shell 显式变量优先）。

---

## 13. 文档索引

| 文档 | 一句话 |
| --- | --- |
| `AGENTS.md` | 项目指南（裁决规则：分层/原则/主题/守卫/命令/红线） |
| `docs/skills-mechanism-plan.md` | 技能机制设计（`~/.agents/skills` 加载、目录段 + use_skill、能力声明形态） |
| `docs/guide/architecture.md` | 底座架构概念版（分层图 + 包结构表） |
| `docs/guide/principles.md` | 五条底座原则 |
| `docs/guide/getting-started.md` / `quality-checklist.md` | 快速开始 / 新应用接入质量准入 |
| `docs/guide/environment-variables.md` | 环境变量完整手册 |
| `docs/app-integration-guide.md`（en 镜像同步） | **新应用接入唯一规范**：manifest/插槽/server 契约/产物协议/注册 |
| `docs/app-design-patterns.md` | 应用设计与开发模式（原则/渲染产物/工具流程/韧性分发/测试规范/事故→模式速查） |
| `docs/ui-spec-rendering-spec.md` | UiSpec 渲染：四段链路/双面构造/容错三防线/新增组件清单 |
| `docs/interaction-mode-contract.md` | plan/build 两档交互模式契约 |
| `docs/theme-tokens.md`（en 镜像同步） | token 清单、动效表、旧类→token 映射 |
| `docs/platform-ecosystem-roadmap.md` | 能力包扩展与第三方应用分发路线 |
| `docs/package-publishing.md`（en 镜像同步） | 包发布手册（Route B 依赖链 / CI tag 触发） |
| `docs/llm-harness-multi-instance.md` | LLM Harness 多副本部署（Redis 键规约/故障语义） |
| `docs/i18n-plan.md` | 国际化：自持词条层 + 三条语言轴 |
| `docs/app-update-plan.md` / `docs/cli-create-app-plan.md` | 应用更新能力 / CLI 脚手架开发计划 |
| `docs/architecture-debt-remediation-plan.md` | 架构债务整改设计方案（投影建模 · 状态分离 · 边界机械化） |
| `docs/iteration-plan-v0.5.md` | 下期迭代计划：债务清偿 + 应用支持面补全的调度层 |
| `docs/grid-layout-plan.md` | Grid 布局原语 P1 权威方案（外仓提案评审采纳后的模型归一实施版） |
| `docs/package-structure-remediation-plan.md` | 包结构治理整改计划 |
| `docs/en/` | 上述双语文档的英文镜像（改动时两边同步） |

---

*维护约定：本图随结构变化更新（新增包/路由/命令时同步对应表）；发现与代码漂移，修代码注释为先、修本图为次；不要把契约细节抄进本图——链接到权威位置即可。*

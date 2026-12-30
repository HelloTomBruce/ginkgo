# Ginkgo 平台应用接入规范

> 适用版本：平台化收敛（llm 领域中立化 + 产物协议）之后。
> 本文是新增/接入一个 Ginkgo 平台应用的**唯一规范入口**，以 analytics（深度应用）与
> general（轻应用）为双实例讲解。协议类型唯一事实来源：`packages/ginkgo-app-sdk/src/types.ts`
> （barrel 入口；内部按域物理拆分为 `src/contracts/` 六模块：manifest / client / server /
> workspace / artifacts / turn，import 路径不受影响）。
> 平台侧能力包扩展与第三方应用分发的演进路线见
> [平台生态路线图](platform-ecosystem-roadmap.md)。
>
> **外仓 / 第三方开发者须知（C2 自足承诺）**：本文对平台仓内部文档（RFC、迭代计划等）
> 的引用一律为**延伸阅读**——每处引用都附带内联的关键规则，缺失这些文档不影响接入；
> 接入所需的一切（npm 包 + 本文 + `ginkgo capabilities`）自足闭环。

**能力速查表**：开发一个应用可以注入哪些能力、可以声明哪些扩展点，逐条见下表
（由 `@ginkgolab/app-sdk` 的 `CAPABILITY_CATALOG` 生成，与代码契约机器同步；
`ginkgo capabilities` / `ginkgo capabilities <条目id>` / `--json` 可在终端查询同一份数据）。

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

## 1. 平台架构总览

```text
┌─────────────────────────────────────────────────────────────────┐
│ 宿主壳层 src/（应用无关）                                          │
│ ChatDashboard · AppSwitcher · ChatSidebar · MessageList ·        │
│ /api/analyze · /api/apps/*（动作/HTTP/安装）· proxy · sessions │
├─────────────────────────────────────────────────────────────────┤
│ 应用插件层 packages/apps/*（协议：@ginkgolab/app-sdk）       │
│   app-analytics / app-general / app-design / app-ppt / app-video │
│   （统一 npm install 形态；dev: client index + server install）   │
├─────────────────────────────────────────────────────────────────┤
│ 平台服务层                                                        │
│ ① Agent 编排：ginkgo-llm（领域中立）+ harness-core（执行底座）      │
│    统一入口按 appId 分发：resolveAppPrompt / resolveAppTools /     │
│    deliverable / onTaskFinish 四接缝                              │
│ ② 数据语义层：ginkgo-datasources（requiresDataTools 应用可复用）    │
│ ③ 声明式渲染：ginkgo-components（analyticsLibrary + serverLibrary  │
│    + UiSpecRenderer + DSL 校验器）                                │
│ ④ 沙箱原子工具：ginkgo-sandbox（五件套默认装配 × permission 权限档）  │
│ ⑤ 工作区沙箱解析：workspaceStore / workspaceResolver              │
│ ⑥ 产物协议：AppArtifactItem / listArtifacts / refreshArtifact     │
└─────────────────────────────────────────────────────────────────┘
```

**关键不变量**：
- `@ginkgolab/llm` 零应用领域语义（无内置业务 prompt、无数据源装配、无交付物文案）；
  一切领域逻辑经四接缝注入。
- 依赖方向单向：`apps → app-sdk + 平台服务包`；app 包**禁止**穿透宿主 `src/`（tsconfig
  不得配置 `@/*` 指向宿主；可复用 UI 原语**一律**从 `@ginkgolab/components/ui/*`
  消费，禁止在应用包内自持拷贝——原语已全量下沉组件包（`@ginkgolab/components/ui/*`），宿主不再自持
  已删除）。
- 应用注册只发生在 bootstrap（dev 源码通道 / 安装解析）与 CLI 种子预装器；`src/lib/apps/registry.ts` 是注册表与 `DEFAULT_APP_ID` 唯一定义，`runtimeServers.ts` 只做注册表透传（**零 appId 分支**）。宿主装配链不得静态 import 应用包（唯一白名单：dev 源码通道两文件）。

## 2. 应用包结构标准

```text
插件树 `apps/<enc-id>/`（npm 安装布局）
├── package.json          # dev exports → src；publishConfig.exports → dist
│                          # 根出口 "." → install；子出口：./manifest / ./server / ./install /
│                          # ./definition / ./client / ./client-runtime（可选）/ ./isomorphic（可选）
├── tsconfig.json         # 无 paths 穿透宿主
├── vitest.config.ts      # node 环境，include src/**/*.test.ts
└── src/
    ├── index.ts          # workspace 完整定义（manifest + client + 插槽组件），dev 客户端入口
    ├── install.ts        # npm/CLI 安装根出口：纯数据 client 契约 + 自带全量 server 契约
    ├── manifestMeta.ts   # 纯元数据 manifest
    ├── clientContract.ts # 纯数据客户端契约（可 JSON 投影）
    ├── client/           # 客户端插槽组件（Workspace / InputAccessory / 侧栏面板）
    │   ├── index.ts
    │   │                 # UI 原语一律 import @ginkgolab/components/ui/*，
    │   │                 # 不建本地 ui/ 目录（自持拷贝属违规）
    ├── server/           # 服务端：prompt 构造 / 工具装配 / 产物服务 / 动作与 HTTP
    │   └── index.ts      # createXxxServer(deps) 工厂（由应用自己的入口装配依赖）
    └── evals/            # 真实模型评测（可选，缺 Key 自动跳过）
```

**dev 源码通道 vs 安装形态**：
- **workspace 开发态**：浏览器侧使用 `index` 完整定义（含真实插槽组件，HMR）；服务端由 bootstrap 用 `install` 定义合并富化，注册表里得到全量 server 契约。
- **npm/CLI 安装态**：根出口 `"."` → `dist/install.js`（manifest + 纯数据 client 契约 + 全量 server 契约）；插槽组件由 `manifest.clientEntry` 的 IIFE 合并。
- 应用运行时依赖（数据源管理器、方法论库、产物存储等）在应用自己的 install/server 入口装配：可直接复用宿主 canonical 单例（如数据源管理器挂在 `globalThis.__ginkgo_datasources__`）或按存储根环境变量契约自建；宿主不再为应用写工厂注入或 appId 分支。

## 3. 清单与客户端插槽（AppClientContract）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `welcomeMessage` | ✓ | 新会话欢迎语（应用自治；宿主兜底文案领域中立） |
| `presetQueries` | ✓ | 静态推荐问题列表（声明 `resolvePresetQueries` 时作解析失败兜底） |
| `resolvePresetQueries` | | 推荐列表运行时解析插槽（`async () => AppPresetQuery[]`，如方法卡合并集）；宿主在 effect 中按应用条件调用 |
| `defaultInteractionMode` | | `"plan"`（先出思路，默认）/ `"build"`（直出） |
| `WorkspaceComponent` | | 右侧工作台插槽组件（不提供则纯对话布局） |
| `workspaceMount` | | 会话支持挂载本地文件夹（侧栏「选择文件夹」按钮渲染开关） |
| `InputAccessoryComponent` | | 输入栏挂件插槽（如 analytics 的数据源选择器） |
| `sidebarTabs` | | 侧栏扩展 Tab；`presets` key 不提供 `Component` 时借用宿主内置推荐面板，其余 key 须提供 `Component` 完全自治渲染。面板组件收到 `appId` / `onSelectPrompt` + 宿主签发的带鉴权 `request` 与 `notify`（toast），应用自有 REST 一律经 `request` 发起 |
| `sidebarQuickActions` | | 侧栏底部快捷操作：`onClick` 应用自治；**`Component` 弹层插槽**（`{ open, onClose }`，宿主统一管理 open 状态——方法论查看器等）；内置能力 key `component-catalog` 保持宿主解析 |
| `settingsSections` | | 设置中心应用分区：宿主在平台 tab（模型/数据源/…）之后按声明追加，仅渲染当前应用的分区；Props 为 `AppSettingsSectionProps`（`appId` + 宿主签发的带鉴权 `request`），内容与持久化应用自治（即时保存语义，不经宿主底部「保存配置」）。平台级、跨应用共享的配置（模型/数据源/MCP）归宿主与能力包，不在此声明 |
| `uiSpecLibrary` | | **UiSpec 组件库实例**（`createLibrary()` 产物）——声明后宿主对该应用开启 ` ```ginkgo ` 围栏的提取与渲染，并用该库解析组件。未声明则所有代码块按 Markdown 正文显示。npm 分发应用请**不要**在这里声明（运行时对象无法经 JSON 投影下发），改由 `clientEntry` 的 IIFE 导出，见 §3.1（v0.5 自 `dashboardLibrary` 改名，见 ui-spec-rendering-spec） |
| `MessageBlockExtension` | | 消息内容块扩展组件（ginkgo 围栏旁挂槽位）：宿主在每个 ` ```ginkgo ` 围栏块旁渲染该组件，应用按 `kind`/`language` 自行决定挂载什么（如 analytics 的收藏/导出工具条）。**P1 触发边界**：仅提取显式 ` ```ginkgo ` 围栏，且需与 `uiSpecLibrary` 联合声明（普通代码块与纯文本块不进槽位；`kind: "text"` 为预留枚举）。Props 为 `MessageBlockExtensionProps`（块内容 + `request`/`notify`/`onPrint` + 会话上下文），宿主零应用语义；未声明则不渲染 |
| `clientEntry` | | **npm 分发应用专用**：客户端组件入口（包内相对路径，如 `dist/client-runtime.global.js`）——宿主经 `GET /api/apps/[appId]/client-entry` 下发该 IIFE，浏览器加载后取回插槽组件。构建约定：IIFE + globalName `__GINKGO_PLUGIN__`，`react`/`react/jsx-runtime` 走 `window.__GINKGO_RUNTIME__`（宿主注入的同一实例），其余依赖内联；未声明则工作台回落宿主通用文件产物视图 |
| `messageExtensions` | | 消息区扩展声明：`planConfirm`（patterns 子串匹配 → 确认按钮；全应用统一语义——方案就绪后**键入回复保持 Plan**（修订意见不是确认），确认按钮是唯一升级 Execute 的路径） / `completion`（finish_task 后无看板代码的总结卡）/ `toolSettledHint`（工具完成过渡文案）；未声明的应用全部中性渲染 |
| `messages` | | 界面文案多语言覆盖层（`Partial<Record<语言标签, AppMessages>>`，i18n-plan §4）：宿主按当前界面语言以 `messages[locale]?.[field] ?? 扁平字段` 解析 `welcomeMessage` / `defaultSessionTitle` / `workspaceTitle` / `streamingHint`，并按 id/key 覆盖 `presetQueries[].text` 与 `sidebarTabs[].label`；**覆盖层不是替换**——扁平字段照旧必填，不声明 messages 即维持现状 |
| `hasWorkspace` / `hasInputAccessory` | | 标志位（快速判定，避免取组件判空） |

**语义声明化红线**：宿主区分应用的判断只能消费上表的声明数据（布尔/枚举/子串
pattern），禁止在宿主组件里写 appId 比较、话术正则或硬编码文案。新交互扩展一律
先加契约字段、再让宿主按声明渲染。

### 3.0 客户端 IIFE 通道 Checklist（0.4.2 起强制，逐条实测教训）

声明 `clientEntry` 的应用必须同时满足（任一缺失即工作台退化文件树 / 白屏）：

1. **install manifest 必须带 `package` 字段**（`@ginkgolab/app-<name>`）——client-entry 路由按 `clientEntry` + `package` 双字段门禁，缺 `package` 即 404；
2. **IIFE 必须具名导出**：`export { X as WorkspaceComponent }`。禁止 `const __GINKGO_PLUGIN__ = {...}` 再导出自身——tsup 会包进 exports 命名空间，宿主全局取到双层嵌套，`WorkspaceComponent` 落空（design 实测）；
3. **IIFE entry 必须 `platform: "browser"`**——esbuild 默认 node 平台不替换 `process.env.NODE_ENV`，bundle 残留 `process` 引用在浏览器抛 ReferenceError（general 实测）；
4. **构建工具链用 `@ginkgolab/app-build` 的 `clientRuntimeBuild` 预设**（以上两条已内建），不要自抄 tsup 配置。

### 3.1 版本契约与信任边界（0.4 起强制）

manifest 可声明两个兼容字段（`AppManifest`）：

| 字段 | 说明 | 缺省行为 |
| --- | --- | --- |
| `engines.platform` | 应用要求的平台版本范围（semver 子集：`>=a.b.c` / `^a.b.c` / 空格组合） | 未声明 = "未验证"（放行 + 告警；**0.4 起拒绝装载**） |
| `clientAbi` | 编译时针对的 `window.__GINKGO_RUNTIME__` 形状版本（整数，只增） | 同上 |

宿主在**装载与安装两处**校验：不兼容 → 不注册 / 安装回滚（409 `incompatible_app`，
错误文案含要求的范围与当前平台版本）。声明且命中 → 正常；声明 `clientAbi` 高于宿主
→ 拒绝（应用比宿主新）。

**version 一致性（防版本显示漂移）**：`manifest.version` 是构建期字面量，npm 包版本
（package.json）是唯一事实来源——应用中心展示、检查更新、client-entry 缓存键都以它
为准。两者不一致时：`ginkgo app validate` 预检报错、安装/更新握手直接拒绝（与平台
种子预装的版本断言同口径）；发版时请同步 bump 两处（或以脚本从 package.json 生成）。
存量已装包的展示由宿主载入时以 package.json 版本对齐兜底。

**信任边界（安装时）**：

- 声明了 `permissions` 的应用：未确认清单 → 409 + 权限确认（default deny，未声明的
  工具不挂载）；
- **未声明** `permissions` 的应用：视为请求**本机完整访问权**（服务端代码执行与
  文件/网络访问）→ 409 + 全权确认面板，确认后带 `acknowledgedFullAccess` 重试；
- 安装来源（registry / 本地 tarball）记录在应用条目并在应用中心展示。

**语义声明化红线**：宿主区分应用的判断只能消费上表的声明数据（布尔/枚举/子串
pattern），禁止在宿主组件里写 appId 比较、话术正则或硬编码文案。新交互扩展一律
先加契约字段、再让宿主按声明渲染。

插槽组件 Props 契约见 `AppWorkspaceProps` / `AppInputAccessoryProps` / `AppSidebarTabProps` /
`MessageBlockExtensionProps`。渲染基建（`UiSpecRenderer`、`DashboardScopeProvider`、
`filterBus`、组件 Def）统一从 `@ginkgolab/components` 取——客户端本地工具经宿主挂载的
`<UiSpecToolProvider>` 自动生效，无需逐层透传。（v2 归账：`DashboardScopeProvider`/
`filterBus`/图表组件随 analytics 域自持于应用包 `dashboard-lib`，通用 UiSpec 渲染基建
仍归本包；基座内置看板外壳/钉选/收藏面板已移除。）

### 3.1 对话内渲染 UiSpec 组件（` ```ginkgo ` 围栏）

模型输出的 ` ```ginkgo ` 围栏 DSL 由宿主提取、交 `UiSpecRenderer` 渲染为真实 React 组件，
适用于分析类看板与生成类预览。**分工：平台给渲染引擎，组件库归应用自持。**

> 📘 完整架构、容错规范与全部约束见 **[ui-spec-rendering-spec.md](./ui-spec-rendering-spec.md)**。
> 本节只保留接入必须知道的最小集。

**声明方式（按分发形态二选一）**

| 形态 | 组件库来源 | 声明位置 |
| --- | --- | --- |
| 内置（registry 注册） | 应用包内 `createLibrary()` 实例（须含 `Root`） | `manifest.client.uiSpecLibrary` |
| npm 分发 | 客户端 IIFE 导出 | `clientRuntime` 导出同名 `uiSpecLibrary` |

npm 分发应用不能在此声明：`uiSpecLibrary` 是含函数的运行时对象，`GET /api/apps`
投影时会丢弃，只能随 `clientEntry` 的 bundle 送达。（历史名 `dashboardLibrary` 已随
v0.5 契约改名——字段语义不变，都是「应用自持 UiSpec 组件库」。）另需把 `@openuidev/react-lang`
shim 到 `window.__GINKGO_RUNTIME__`（详见规范文档 §6.1 的两条必做及原因）。

**接入时最容易犯的三个错**

1. 围栏写成 `json` / 裸围栏 → 按普通代码文本显示；
2. **用对象字面量作调用参数** → 静默解析为空 props（不报错）：
   `Comp(a1, a2, a3)` ✅ / `Comp({ a: 1 })` ❌；
3. 组件库未含 `Root` → 解析不出根节点。

其余（双面 schema 构造、容错三防线、原语归属、检查清单）见规范文档。

## 4. 服务端契约（AppServerContract）

```ts
interface AppServerContract {
  buildSystemPrompt?(ctx: AppServerContext): Promise<string> | string;
  getTools?(ctx: AppServerContext): Promise<Record<string, unknown>> | Record<string, unknown>;
  requiresDataTools?: boolean;
  /**
   * 应用交付物契约（finish_task 终态语义与证据标记，AppDeliverableContract）：
   * 声明后宿主编排层按 appId 经本字段声明式消费（多应用共享编排无需组合根
   * 逐应用注入）；未声明回落编排层中立缺省文案 + 平台 DSL 证据标记。
   */
  deliverable?: AppDeliverableContract;
  /** 声明需要会话沙箱（宿主解析 workspace 并注入 AppServerContext.workspace） */
  needsWorkspace?: boolean;
  /** 声明依赖的平台底层能力（组合根按 KNOWN_APP_CAPABILITIES 词汇表校验） */
  requiredCapabilities?: string[];
  listArtifacts?(ctx: AppWorkspaceContext): Promise<AppArtifactItem[]>;
  refreshArtifact?(input: { artifactId: string }): Promise<AppArtifactRefreshVerdict>;
  /** 应用自治动作分发网关（宿主 POST /api/apps/[appId]/action 校验后转发） */
  dispatchAction?(action: string, payload: Record<string, unknown>, ctx: AppActionContext): Promise<unknown>;
  /** 会话终止钩子（宿主删除会话时触发，释放浏览器等会话级资源） */
  onSessionEnd?(sessionId: string): Promise<void>;
}
```

沙箱文件/shell 工具不要自研：消费 `@ginkgolab/sandbox` 能力包的
`createSandboxTools({ sandboxDir, permission: "full" | "readonly" })`
——默认装配五件套（read/edit/write/bash 四原子 + list_dir 只读目录浏览），
permission 是权限维度（readonly 只装配只读工具：read_file / list_dir /
request_build_permission）；工具说明 prompt 片段
用 `sandboxToolsPromptSection(permission)` 与装配同源拼接。

工具与门禁语义的**应用单测桩**：`@ginkgolab/app-sdk/testing` 子出口（模拟宿主
语义快速反馈；执法点在宿主，发布前仍须 `ginkgo app verify`）——
`createMockServerContext` / `createMockActionContext`（上下文桩）、
`simulateToolGate`（default-deny 剥离语义，含 stripped 原因透传）、
`simulateApprovalMatch`（审批规则求值同源直通）、
`createMockAppStorage`（内存版应用私有存储，零 fs 不落盘）。

工具的 `execute` 入参类型用 L0 的 `defineTool`/`defineTools` 从 schema **自动推导**
（schema 只写一遍，参数有补全；运行时校验由宿主管道 zod safeParse 兜底）：

```ts
import { defineTool, defineTools } from "@ginkgolab/app-sdk";
import { z } from "zod";

const notesAppend = defineTool({
  description: "把一条备忘追加到本应用的私有存储。",
  inputSchema: z.object({ text: z.string().describe("备忘内容（一句以内）") }),
  execute: async ({ text }, callOpts) => {
    // callOpts: { toolCallId, abortSignal? }——AI SDK 调用选项（非应用上下文）
    return { ok: true, echoed: text };
  },
});
// getTools: () => defineTools({ notes_append: notesAppend })  ← 键级类型保留
```

技能（内容加工规范包）消费 `@ginkgolab/skills` 能力包：从用户根目录
`~/.agents/skills/<id>/SKILL.md` 统一加载（与主流 agent 技能库同源同格式），
渐进披露——system prompt 只注入目录段（`renderSkillsCatalog(resolver.list())`），
模型按需经 `use_skill` 工具取回组装指令（框架声明 + 技能正文），经沙箱写工作区产物。
应用自治面只有词表（`includeTags` 过滤目录可见性）与数据源目录：

```ts
import { createUserSkillsResolver } from "@ginkgolab/skills/resolver";
import { createUseSkillTool } from "@ginkgolab/skills";
import { renderSkillsCatalog } from "@ginkgolab/skills";

const skillsResolver = createUserSkillsResolver({ includeTags: ["html", "deck"] });
// buildSystemPrompt：renderSkillsCatalog(skillsResolver.list())
// getTools：createUseSkillTool({ resolver: skillsResolver })
```

详见 `docs/skills-mechanism-plan.md`。

浏览器自动化工具同理消费 `@ginkgolab/browser` 能力包（基于 dsh-browser-view 的
Playwright 驱动 + 意图语义定位）：

```ts
import { createBrowserTools } from "@ginkgolab/browser";

const browserPkg = createBrowserTools({
  sessionId: ctx.sessionId,          // 会话命名空间（dsh session scope 隔离多会话实例）
  workspaceDir: sandboxDir,          // 截图/下载/基线落盘根目录（派生 screenshots/ 等子目录）
  permissionLevel: ctx.mode === "plan" ? "readonly" : "full",
  toolset: "core",                   // 25 个高频工具（省 prompt 常驻 token）；"all" 为全量 39 个
  headless: true,
});
// browserPkg.tools 直接展开进 getTools 返回值；promptSection 与 tools 由同一
// permissionLevel 派生（同源判定，prompt 宣称与实际能力永不漂移）。
```

只读档（plan 模式）在**装配层**按 `READONLY_BROWSER_TOOLS` allowlist 直接裁剪——
写副作用工具（click/type/press/eval/表单等）根本不注册，而非仅靠 prompt 约束；
新增 dsh 工具默认被排除，安全默认方向正确。浏览器实例按会话复用（请求 1 开页、
请求 2 截图共享实例），会话销毁时宿主触发 `onSessionEnd`（见 §4.5）显式释放。

### 4.1 AppServerContext 字段全景

| 字段 | 来源 | 用途 |
| --- | --- | --- |
| `appId` / `sessionId` | 平台 | 标识与编排状态定位 |
| `mode` | 请求体 | `direct` / `plan` / `execute` 三态（语义由应用定义） |
| `messages` | 请求体 | 前序消息（含 plan 卡） |
| `userQuery` | 平台提取 | 最新用户提问（语义召回 / 认证口径匹配） |
| `enabledSources` | 请求体 | 会话启用的数据源 id（requiresDataTools 应用装配工具用） |
| `activeSources` | 平台 | MCP 源摘要（含已装载工具名），供 prompt 数据访问段渲染 |
| `sessions` | 平台通道 | 会话上下文读写（`pendingPlan` 等编排状态，增量合并语义） |
| `workspace` | 宿主解析 | 沙箱目录（`sandboxDir`）与外部绑定路径边界 |
| `schemaDigestText` / `methodologyText` | （预留） | 文本摘要通道，深度应用通常自行计算 |
| `locale` | 请求体 | 界面语言（BCP-47，i18n-plan §5）：随请求透传，应用经 `outputLanguageInstruction(ctx)` 消费 |
| `outputLocale` | 请求体 | AI 输出语言覆盖（设置中心独立开关）；携带时优先于 `locale` |

#### 输出语言（locale / outputLocale，i18n-plan §5）

界面语言与 AI 输出语言是**两条独立的轴**：默认同源，但用户可在设置中心单独覆盖输出语言。
应用侧不需要自己解析优先级——app-sdk 提供两个助手：

```ts
import { resolveOutputLocale, outputLanguageInstruction } from "@ginkgolab/app-sdk";

// 解析优先级：outputLocale ?? locale ?? "zh-CN"
const locale = resolveOutputLocale(ctx);

// 系统提示词末尾追加输出语言约束；中文（含缺省）返回空串，既有 prompt 逐字节不变
return `${basePrompt}${outputLanguageInstruction(ctx)}`;
```

内置五应用（analytics / general / design / ppt / video）已按此接入，可作为参照。

#### 运行时通道与应用套件（0.5 起，可选）

`ctx` 上的可选通道按 `manifest.permissions` 声明注入（**default deny**：未声明 = 通道缺席）：

| 通道 | 所需权限 | 用途 |
| --- | --- | --- |
| `ctx.storage` | `app.storage` | 应用私有持久化（`data/apps/<appId>/<collection>.json`，原子写；`@ginkgolab/app-sdk/storage` 的 `createAppStorage` 也可在 httpHandlers 模块顶自建） |
| `ctx.mcp` | `mcp.access` | MCP **只读目录**：`listTools(sourceId)` 返回工具元数据（prompt 精确渲染用）；不含连接句柄 |
| `ctx.logger`（随 `@ginkgolab/app-sdk/logger` 提供） | 无需声明 | NDJSON 应用日志（`logs/apps/<appId>.log`，10MB×5 轮转） |

配套套件：

- **`@ginkgolab/app-kit`**：能力工具组合器——`composeCapabilityTools(ctx, spec)` 一次装配 sandbox/browser/web/diagram（会话作用域、权限档、prompt 段与 toolPermissions 建议全部预接线）。能力包之间互不依赖；应用装配多能力包**必须经 kit**。
- **`@ginkgolab/app-sdk/testing`**：`createMockServerContext` / `createMockActionContext` 测试桩（脚手架示例测试同款）。
- **客户端数据面**：`AppClientData` 类型 + `pickClientData()`——应用纯数据切片不再手写 `Pick`（新增数据字段由协议白名单 `APP_CLIENT_DATA_KEYS` 编译期强制表态）。
- **宿主调用客户端**（IIFE 插件）：`window.__GINKGO_RUNTIME__.api(appId, sessionId).action(name, payload)`——归一 envelope，旧宿主探测式降级。

#### 应用 i18n：随基座切换（三层各归其位）

| 应用字符串 | 机制 |
| --- | --- |
| 宿主替渲染的声明字段 | `client.messages` 覆盖层（**界面语言轴**）：`messages[locale]?.field ?? 扁平字段`；可覆盖 welcomeMessage / presetQueries / sidebarTabs / sidebarQuickActions / toolRenderers 标题 / approvalRules 标题与拒绝反馈 / messageExtensions 文案（label、actionPrompt、toolSettledHint 等） |
| planConfirm 触发短语 | **输出语言轴**：`patternsByOutputLocale[输出语言]`，宿主在匹配点按 `resolveOutputLocale` 实时解析（不经渲染期 localize）；prompt 需指示模型以对应短语收尾（app-general 为参照实现） |
| 插件自绘组件文案 | 自持字典 + `__GINKGO_RUNTIME__.useLocale()` / `useT(dicts)`（切换即重渲染；旧宿主探测式降级回落中文）；`AppWorkspaceProps.locale` 供非 hook 上下文 |

```ts
// 插件自绘组件模式（i18n-plan §4.3）。IIFE 仅在宿主 shim 之后运行（clientAbi
// 保证 runtime 在场），因此应用侧 hook 内可**无条件**调用——满足 rules-of-hooks；
// 极旧宿主的探测放在模块顶层，不在组件内做条件 hook 调用。
const runtime = window.__GINKGO_RUNTIME__;
const DICTS = {
  "zh-CN": { empty: "工作区为空" },
  "en-US": { empty: "Workspace is empty" },
};

// 应用侧 hook：组件内调用，语言切换即重渲染
function useAppText(): (key: string) => string {
  const { locale } = runtime.useLocale();
  return (key: string) => DICTS[locale]?.[key] ?? DICTS["zh-CN"]?.[key] ?? key;
}
```

演进项：planConfirm 的 prose 子串匹配计划演进为**语言无关的结构化标记**（模型输出 marker 优先、patterns 回落），彻底解耦输出语言轴。

### 4.2 四接缝（平台编排层 → 应用）

| 接缝 | 时机 | 应用职责 |
| --- | --- | --- |
| `resolveAppPrompt(appId, ctx)` | 每请求一次，投影前 | 返回应用 System Prompt（undefined → 平台中立兜底；平台强制追加注入防御纪律段，已含则不重复） |
| `resolveAppTools(appId, ctx)` | prompt 前 | 返回应用工具集（经遥测切面包装后挂载；数据源工具在此由应用装配） |
| `deliverable`（AppDeliverableContract） | 工厂期 | finish_task 终态语义：工具描述 / 拒绝文案 / 收尾指令 / 证据标记（如 `["```ginkgo", "PlanReviewCard"]`） |
| `onTaskFinish(event)` | onFinish 后（fire-and-forget） | 登记编排状态（analytics：plan 轮提取方法卡写 `pendingPlan`） |

**平台兜底**：未注入 prompt → 中立基础提示词 + 注入防御段；无证据标记命中且零文本 →
finish_task `completed` 被拒（空跑防护不变量）。

### 4.3 数据能力复用（requiresDataTools 类应用）

数据源管理器（`createDatasourceManager`）、查询网关（四层只读守卫）、Schema Card、
Certified Queries 是平台数据语义层，任何数据类应用可复用：

```ts
// 应用 server 入口内（依赖由应用自行装配/复用，不自建旁路配置）
export function createXxxServer(deps: { datasources: DatasourceManager; ... }) {
  return {
    async getTools(ctx) {
      const active = deps.datasources.resolveActive(ctx.enabledSources);
      // 逐源 tools(conf) → toAiTools(bindings, { sourceId })（失败源降级跳过）
    },
    async buildSystemPrompt(ctx) { /* schemaDigest + 认证口径 + 领域规则段 */ },
  };
}
```

依赖获取：当前单一应用模型下，宿主组合根不再向应用注入依赖。应用在 install/server 入口自行装配；若宿主进程存在 canonical 单例（如 `globalThis.__ginkgo_datasources__`）优先复用，独立使用/测试时按 `GINKGO_RESOLVED_HOME` / 存储根契约自建同配置实例（见 app-analytics 的 `getInstalledDatasourceManager` / `getInstalledArtifactServices`）。

**工具模式能力声明（plan 档安全边界）**：应用装配的每个工具可选带 `mutating: boolean`
标记（类型 `ToolModeCapability` 定义在 `@ginkgolab/harness-core`）——`true` 表示产生副作用
（写文件 / 改数据 / 执行命令），编排层在 plan 档一律拦截；`false` 则放行（即使工具名看起来
像写操作）；未声明时回落「工具名启发式」并打 `TOOL_MUTATING_UNDECLARED` 遥测。沙箱与数据源
工具已自带标记，应用自有工具按需标注；MCP 工具按 `readOnlyHint` / `destructiveHint` 自动映射。

权限档映射统一用 `@ginkgolab/sandbox/permission` 的 `permissionForMode(ctx.mode)`
（plan → readonly，build → full）；该子路径不含 Node 副作用，prompt 组装也可安全引用。

### 4.4 应用动作分发网关（dispatchAction）

工作台/设置分区等前端交互指令走统一网关 `POST /api/apps/[appId]/action`：宿主薄壳
完成白名单校验 → 会话归属权校验（防跨会话越权）→ 沙箱路径安全归一化 → 委托应用
`dispatchAction(action, payload, ctx: AppActionContext)`。应用侧按 action 字符串
分发（命令分发模式），返回值直接 JSON 回包；未实现该接缝的应用网关返回 501。
范例见 `app-general/src/server/index.ts` 的 `browser_status` /
`browser_capture_screenshot`。

### 4.5 会话终止钩子（onSessionEnd）

宿主删除会话（`DELETE /api/sessions/:id`）成功后触发 `onSessionEnd(sessionId)`，
应用据此释放会话级资源（浏览器实例缓存、长驻服务等）。清理失败由宿主吞错，不阻塞
删除响应；未声明该接缝的应用无需实现。约定：跨请求需要复用的资源（如同一会话的
浏览器实例）**不要**在 `getTools` 里释放，只在 `onSessionEnd` 释放。

### 4.6 底层能力声明（requiredCapabilities）

`requiredCapabilities` 声明应用依赖的平台底层能力，合法取值以 app-sdk 的
`KNOWN_APP_CAPABILITIES` 词汇表为唯一事实来源（workspace_sandbox / filesystem /
bash / browser / sql_query / chart_spec / methodology / claude_design /
claude_design_system）。组合根注册应用时逐项校验：未知能力 `console.warn`
**不拦截**——前向兼容第三方应用（新版应用可声明旧版平台不认识的能力），同时防
拼写漂移。新增底层能力时先扩充词汇表。

### 4.7 协议投影类型（跨层消息与结果契约）

- `AppWorkspaceMessage` / `AppWorkspaceToolInvocation`：宿主注入工作台插槽的
  `messages` 最小只读投影——应用侧据此解析工具调用流水（如浏览器 Tab 的操作
  时间线），禁止在应用内自行 `unknown` 窄化；
- `AppSessionDetailProjection`：宿主 `GET /api/sessions/:id` 响应形状的投影契约，
  应用经 HTTP 消费会话消息时与宿主同源标注；
- `toolFailure(toolName, message)` / `ToolFailureResult` / `isToolFailureLike`：
  「简单工具失败」结果的协议级工厂与守卫——能力包装层、编排安全切面、应用动作
  网关等生产方一律经工厂构造（error 带 `[toolName]` 前缀），宿主工具卡片经宽容
  守卫判定失败态。约定：**AbortError 必须在每层透传**，不得收敛为失败结果
  （取消语义优先于错误收敛）。命令级富结构失败（bash 的 exitCode/stdout 等）
  不适用本契约。

### 4.8 生命周期契约与健康检查（第三方应用必读）

应用可选声明安装/卸载/更新钩子与运行前健康检查。**归属原则**：凡是"这个应用依赖什么外部东西"，一律由应用自己声明或探测，平台层不做猜测。

```ts
// manifest.lifecycle（安装期钩子，服务端执行）
lifecycle: {
  onInstall?: (ctx: AppInstallContext) => Promise<{ success: boolean; message?: string }>;
  onUninstall?: (ctx: AppInstallContext) => Promise<void>;
  onUpdate?: (ctx: AppInstallContext, from: string, to: string) => Promise<void>;
}

// server.healthCheck（运行期健康检查，服务端专用）
server: {
  healthCheck: async (ctx) => ({
    healthy: false,
    status: "missing_deps",              // ready | degraded | missing_deps
    missingCapabilities: ["cli:my-cli"],
    remediationGuide: "npm install -g my-cli",
    message: "缺少 my-cli，导出功能不可用",
  }),
}
```

**为什么 `healthCheck` 放在 `server` 而不是 `manifest`**：manifest 会被客户端组件链引用，而 CLI 探测依赖 `node:child_process`；放进 manifest 会把 Node 内置模块拖进浏览器包。服务端入口才是它的归属。

#### 生命周期钩子的执行语义

- **onInstall**：安装时触发（权限握手通过、包物理落地之后）；可否决安装（返回 `{ success: false }`）。
- **onUninstall**：卸载时触发；失败不阻断卸载（宿主吞错留痕）。
- **onUpdate**：动态更新与种子升级两个通道都会触发，签名 `(ctx, fromVersion, toVersion)`。
  **幂等义务（契约级）**：更新链路在任何失败时回滚**代码树**，数据迁移不可回滚——
  `onUpdate` 必须可重入（重复执行不产生重复副作用），否则失败重试会产生脏数据。
  动态更新流程（`POST /api/apps/[appId]/update`）：stage（零插件树写入）→ 版本闸/兼容/
  权限差量握手（任何 409 盘上零变化）→ rename 事务备份旧树 → 以 **staging 新代码**执行
  `onUpdate` → 物理落地 → 提交事务。注册表在重启前保持旧定义（`GET /api/apps` 的
  `pendingRestart` 徽标由**动作驱动进程内集合**派生：更新 commit 成功才标记、卸载/
  重装清除、进程重启自然消失——不依赖版本比对，免疫「构建产物版本 vs pack 实时版本」
  的来源漂移）。种子升级通道在首启幂等预装的重装路径触发同一契约（失败不阻断预装，
  下次升级重试）。
- **onHealthCheck**：运行期探针（宿主缓存 30s）。

#### 更新与检查更新（平台侧）

- **安装/更新受三重闸门保护**（默认关闭）：`GINKGO_ALLOW_APP_INSTALL=1` 开启；
  本地路径/tarball 安装另需 `GINKGO_ALLOW_LOCAL_APP_PACKAGE=1`。CLI 形态写入
  `~/.ginkgo/.env`，仓库内开发（`pnpm dev`）写入仓库根 `.env.local`（Next dev
  自动加载），改完重启服务生效。
- `ginkgo capabilities` 查询可注入能力；`ginkgo app validate <目录>` 发布前静态预检。
- `POST /api/apps/[appId]/update`（与安装同源三重闸门）：registry 源 `@latest`/`@version`
  自动解析；本地 tarball 源显式 `packageSpec`；新增权限走差量握手（带「旧集合 ∪ 新增」
  重试）；移除权限清单视同升级为本机完整访问权（`acknowledgedFullAccess` 确认）；
  `force: true` 显式降级。
- `GET /api/apps/[appId]/update-check` / `POST /api/apps/updates/check`：只读检查
  （并发上限 + TTL 缓存 + 离线降级）。**无自动更新**——检查可自动化，更新动作永远
  由用户发起（与安装安全模型一致）。

- 宿主只判定**平台自身提供**的能力（`PLATFORM_PROVIDED_CAPABILITIES`：sandbox/filesystem/bash/browser/sql_query/chart_spec/methodology/duckdb）；
- 其余能力（外部 CLI/服务）宿主一律委托 `server.healthCheck`；若应用声明了非平台能力却没实现探测，`GET /api/apps` 会显示 `degraded` 并提示补齐——**不会由平台编造安装命令**；
- 第三方应用也支持在 `manifest.lifecycle.onHealthCheck` 实现，注册时会被适配到 `server.healthCheck`（运行时只有一条调用路径）；
- 健康检查结果在宿主侧缓存 30s，避免列表接口反复探测。

#### 4.8.1 安装期环境校验（checkEnvironment，可选）

`server.checkEnvironment` 是 healthCheck 的**安装期浅探测**前哨：应用声明探测逻辑，底座负责执行时机与守卫。一次实现两处消费——安装期浅探测（秒级、零网络）+ 运行期 healthCheck 深探测（同一探测函数，30s 缓存），文案与判定不漂移。

```ts
// server.checkEnvironment（服务端专用；浅探测约定为无副作用，违反约定由超时守卫兜底）
server: {
  checkEnvironment: async () => ({
    status: "ready",                      // ready | degraded | missing_deps（经 aggregateEnvCheckStatus 聚合）
    items: [
      // id 单次报告内必须唯一（UI 键控与审计留痕依赖，底座不去重）
      { id: "cli:my-cli", title: "My CLI", status: "ready", required: true, detail: "v1.2.0" },
      { id: "ffmpeg", title: "ffmpeg", status: "degraded", required: false,
        remediationGuide: "缺失时 CLI 将在首次使用时自动下载静态构建" },
    ],
    meta: { durationMs: 12 },             // 应用可填自耗时，底座以墙钟覆盖
  }),
}
```

**职责切分**：声明归协议（app-sdk 只提供 `EnvCheckItem`/`EnvCheckReport` 形状与聚合助手）、探测归应用（探什么、怎么探、是否 required）、执行归底座（时机、守卫、展示、留痕）。

底座执行语义（`packageManager.runEnvironmentCheck`）：

- **时机**：npm 安装主流程内、**权限握手之前**——409 权限确认弹窗与环境校验矩阵同屏下发，用户一次确认两件事；成功/失败响应同样携带；
- **守卫**：30s 超时（`Promise.race`）或探测抛错 → **非阻断降级**为单项 degraded 报告（含错误原文与「安装后可经健康状态重试」指引），安装不因校验自身失败而中断；
- **分级**：`required: true` + missing → 红色强提示（仍保留用户「仍然安装」决策权）；`required: false` 缺失/degraded → 黄色弱提示；
- **留痕**：报告写入 `config/apps.json` 的 `envCheckSnapshot`（审计用）；
- **渲染**：宿主 `EnvCheckMatrix` 纯数据驱动（icon/颜色/文案全由 item status 决定），应用零 UI 代码。

参照消费者：外仓应用（如演示/视频应用）——Node 硬门槛 + 依赖树版本验货为 required，ffmpeg/浏览器为降级项。未声明本契约的应用零回归（跳过校验）。

### 4.9 权限声明与工具门禁（权限模型 v2 · strict default-deny）

第三方应用若需要读取数据源、写工作区、执行命令等，必须显式申请权限；**运行时判定源是用户授权（grants），不是 manifest 声明**——宿主只做集合判定，不猜工具语义。

```ts
manifest: {
  permissions: ["datasources.read", "workspace.write"],   // 申请（安装期确认后物化为 grants）
},
server: {
  toolPermissions: {          // 工具 → 所需权限（宿主据此过滤）
    sql_query: "datasources.read",
    write_file: "workspace.write",
  },
},
```

规则（strict default-deny；v1 的「未声明 permissions = 平台内置放行」分支已移除）：

| 情况 | 宿主行为 |
| --- | --- |
| trust 豁免通道（platform-seed / dev-workspace / dev-link） | 豁免工具剥离（信任来自**通道身份**，manifest 自称 trusted 无效） |
| third-party：工具没写进 `toolPermissions` | **丢弃**（`policy-missing`，default deny） |
| third-party：已映射但所需权限不在 grants | **丢弃**（`permission-not-granted`） |
| grants.fullAccess = true | 全权通配（一切权限要求放行） |

**可用权限词汇（`AppPermission` 八值枚举）**——权威源 `@ginkgolab/app-sdk` `contracts/manifest.ts`；「用户侧展示名」来自 `APP_PERMISSION_LABELS`（安装确认面板与降级徽标的渲染源）：

| 枚举值 | 用户侧展示名 | 门禁的实际效果 | 写能力（F6.5） |
| --- | --- | --- | --- |
| `datasources.read` | 读取数据源（查询结果进入模型上下文） | 数据类应用查询数据源的前提；纯读面 | — |
| `workspace.read` | 读取会话工作区（只读文件列表/产物查看，无副作用） | 只读工具（`read_file`/`list_dir` 类）与只读动作的所需权限 | — |
| `workspace.write` | 写入会话工作区（创建/修改文件） | sandbox 写面工具（`write_file`/`edit_file`/编译交付类）与写动作 | ✅ |
| `shell.execute` | 在工作区执行 shell 命令 | `run_command` 类工具；内部 spawn 子进程的工具（如图源导入的 python3 增强） | ✅ |
| `network.outbound` | 发起外部网络请求 | 出网型工具/动作（外部 API、网页抓取类） | ✅ |
| `mcp.access` | 访问已配置的 MCP 服务 | **通道注入闸口**：未声明 → `ctx.mcp` 缺席（只读目录：listTools 元数据，非连接句柄） | — |
| `mcp.tools` | 消费 MCP 工具面 | **工具挂载闸口**（A3）：未声明/未授权 → 已启用 MCP 工具不挂载进该应用轮次（区别于 `mcp.access` 的只读目录）。存量第三方安装经宿主启动期 grants 物化（不含新词汇）后即按剥离判定——恢复路径 = 应用更新握手物化新授权（409 delta 确认） | ✅ |
| `app.storage` | 持久化应用私有数据（平台存储区 `data/apps/<appId>/`） | **通道注入闸口**：未声明 → `ctx.storage` 缺席；数据区落盘工具/动作（模板库等） | ✅ |

- 「写能力 ✅」= 计入 `EXECUTION_WRITE_CAPABLE_PERMISSIONS`（F6.5）：`sideEffect: "read-only"` 策略的 `requiredPermissions` 不得出现这些词，声明自相矛盾即拒绝。
- 「通道注入闸口」语义：`ctx` 可选通道按声明注入（default deny），未声明时对应字段为 `undefined`——应用侧应按可选通道防御式消费（模板的 `ctx.warn` 告警示例即此用法）。
- 运行时自查：`ginkgo capabilities`（能力目录含全部 `perm.*` 条目）。

- 判定源 = apps-state 的 `grantedPermissions` 权威字段（安装/更新握手物化，F6.1）；**grants 空集 = 全剥（fail-closed）**，绝不回落 manifest 声明。
- 拒绝原因走 `ExecutionRejectionCode` 七值枚举（F4.2，禁止自由文本）；每次剥离落 `[permissions]` 结构化遥测（appId/toolName/reason/trustClass），应用中心「能力降级」徽标与执法同一判定源。
- 发布顺序（F5.4）：宿主 strict 执法不先于声明补齐——过渡期 Build 档未声明条目放行并留 detail；Plan 档一律按 `server.actionPolicies` / grants / approval 阶梯判定（见能力矩阵 `server.actionPolicies` 条目）。

**审批前置阻断（A1，2026-12 起）**：`approvalRules` 命中的工具调用在服务端**执行前挂起**（不再「先执行后出审批卡」）——审批卡经时间线注解下发，用户批准后 AI 以**完全相同参数**重发一次（白名单单次有效即焚）；拒绝以结构化反馈注入，模型据此调整或如实收尾。规则求值异常一律 fail-closed（挂起而非放行）。平台终态与提权工具（`finish_task` / `request_human_input` / `request_build_permission`）不受审批门辖。本地开发逃生舱：`LLM_TOOL_APPROVAL=off`。

安装时是**两段握手**：首次提交返回 `409` + 权限清单，用户确认后带 `acknowledgedPermissions` 重试；确认结果**物化为 grants**（`grantedPermissions` + `grantsVersion` 与包代际配对，留痕 `config/apps.json`）。更新走 409 delta 握手：权限收缩即时 revoke 无需确认，扩权需用户确认；grants 与盘上版本失配时 fail-safe 重推导（audit 优先），绝不静默沿用失配 grants。包在确认前已下载但**不注册、不启用**。

### 4.10 出口形态（单一应用模型，2026-12 落地）

所有应用（含首批五应用）统一为 **npm 安装形态**：workspace 开发期 `exports` 指向 `./src/*.ts`（Next 按**文件级** `"use client"` 划分 RSC 边界）；发布形态 `publishConfig.exports` 指向 **install 自包含 dist**（根出口 `"."` → `dist/install.js`）。

- **根出口 `"."` 必须发布**，指向服务端安全的 install 定义（manifest + 纯数据 client 契约 + server 全量，工具装配随定义自带）——宿主安装器与 CLI 种子预装器都从 plugins 目录 `resolve(裸包名)` 加载它。exports 条件须同时声明 `"import"` 与 `"default"`（安装器用 CJS `require.resolve`）。
- **install/server 产物自包含（Tier 2 规则）**：tsup `noExternal: [/^@ginkgolab\//, "zod", "ai"]` + 入口级 **createRequire banner**——不在发布清单内的 workspace 包一律内联（不依赖 plugins 快照完整性），被内联 CJS 链（cross-spawn 等）的 builtin/external require 由 banner 解锁。**banner 与 noExternal 必须成对存在**（拆掉 banner 触发 `Dynamic require of ... is not supported`）。
- **Tier 3（已发布三方库）保持 external** 并声明在 dependencies（如 `dsh-browser-view`、pg/mysql2/@duckdb——后者含原生绑定绝不可内联）；安装形态的**可选原生依赖必须惰性导入**（静态 `import sharp` 会让缺二进制安装态的整个 install bundle 拒载）。

- **`manifest.bundledDeps`（安装态供给契约）**：枚举 server/install 产物**已内联**的依赖包名（= `dependencies` 减去产物里仍是外部 import 的包）。安装器按它判定「产物已自包含 → 零安装」。该字段由 `@ginkgolab/app-build` 在**构建期断言**锁死：`assertBundledDeps` 扫描 install/server/manifestMeta 产物的外部 import 计算实际内联面，与 `manifest.bundledDeps` 逐项比对，不一致即构建失败（`serverInstallBuild` 预设已默认注入 `onSuccess`；手写 tsup 配置请自行挂 `onSuccess: () => assertBundledDeps({ cwd: import.meta.dirname })`）。断言同时拦「产物外置了未声明的包」（phantom）。依赖归类：契约白名单包与重依赖（`dsh-browser-view` / `playwright-core`）保持 external、由 runtime 供给；其余轻量纯 JS 一律**内联**（tsup `noExternal`）并写进 `bundledDeps`。过渡提示：`ai` 仍在白名单过渡期条目内，新发版请把它内联。
- **per-app 私有依赖树**：每个应用有自己的 `plugins/apps/<enc>/node_modules`（应用本体 + 契约链接 + 该应用私有下载依赖）；卸载只删该应用自己的树，跨应用同名依赖的版本互不干扰。
- dev 源码通道（`NODE_ENV !== "production"`）：宿主 bootstrap 按 workspace 包解析应用（client 用 index 定义，server 用 install 合并定义，见 `src/lib/apps/workspaceAppsClientDev|InstallDev.ts`）；生产/CLI：plugins 快照 dist 解析。
- **安装形态：plugins 树由平台独占，npm 只做解析与取物**（平台内部不变量，改动安装链路前必读）。npm reify 与本树的语义互相矛盾（它按自己的理想树剪枝、把符号链接当 link 节点跑 `prepare`、并把 lock 写成全局绝对路径），因此安装器（`src/lib/apps/pluginTree.ts`）的职责划分是：
  1. **npm 解析**（`npm install --package-lock-only --legacy-peer-deps`，只算版本图，不建树、不跑脚本）；
  2. **npm 取物**（`npm pack` 下载 tarball，按 lock 里的 SRI 逐个校验 integrity）；
  3. **平台建树**（解包 → 原子换入 → 声明），种子预装与动态安装共用同一套物理原语。
  依赖供给顺序决定"谁能赢"：**runtime 优先**（平台固定分发的闭包是唯一被验证过的版本组合，命中即链接/落地，零下载、离线可用）→ 其余按**应用真正可达**的解析闭包取物 → **optional 依赖**（平台相关二进制）运行时没有就跳过。`@ginkgolab/*` 平台包按发布契约（Tier 2 noExternal）一律内联，安装器**连它们的依赖子树一起跳过**（唯一例外 `@ginkgolab/diagram` 的资产目录）。因此依赖必须满足：真实 external 要在 `dependencies` 里声明（内联进产物的依赖不必声明）；**发布清单由构建产物倒推**——`scripts/lib/app-runtime-deps.mjs` 扫描服务端产物（`install`/`server`/chunk）的裸 require 得到"运行期真外部依赖"，`publish-packages.mjs` 在发布那一刻把 `dependencies` 精确重写为该集合（构建期内联的声明被剥掉，漏声明的由 `pkg:verify` 提前拦住）；静态扫描看不到的运行期依赖（`createRequire` 动态加载、CLI 二进制定位、资产目录）必须登记到 `RUNTIME_EXTERNAL_ALLOWLIST` 并写明理由；**大版本**必须与平台运行时一致，否则 runtime 胜出并在日志里点名——应用若需要不同大版本，请把该依赖内联进产物。runtime 的平铺版本在 CLI 组装期被钉到**宿主解析到的版本**（`scripts/assemble-cli.mjs` 的安装后校验），所以"平台版本"不是碰运气来的：同名多版本的其它版本会按依赖边嵌进对应消费者的私有 `node_modules`。

- **服务端依赖/资产定位**：应用/能力包在服务端需要按包名定位依赖或资产时，统一使用 `@ginkgolab/app-sdk/package-resolution`（纯文件系统解析，按 `from-anchor → module-anchor → workspace → plugin-home` 策略查找）；**禁止**在服务端业务代码写 `createRequire(import.meta.url)`——Next/Turbopack 会把 chunk 内的 `import.meta.url`/静态 require 改写为内部模块锚点，导致解析失败（架构守卫已固化）。

> ⚠️ registry.ts 会被客户端组件链与服务端路由共同 import——**任何一侧的应用定义静态导入都会在另一侧炸掉**（index 定义在 server 条件触发模块级 `createContext`；install 定义把 pg/duckdb 拖进浏览器 bundle）。应用导入只允许出现在 dev 源码通道两文件（守卫断言）。

### 4.11 外仓本地开发（dev-link）

应用不必在本仓库开发：全局安装 `@ginkgolab/cli` 后，在独立仓库构建应用并以 dev-link 方式接入：

```bash
# 第一步：脚手架创建（模板已对齐当前平台契约：engines/clientAbi/deps 运行时盖章）
ginkgo create my-app && cd my-app && pnpm install

# 应用仓库：构建监听（保持运行）
pnpm dev        # tsup watch 持续产出 dist/install.js 等

# 任意目录：以 dev 模式启动平台（临时链接）
ginkgo dev ./my-app
```

- CLI 监听应用构建输出目录，产物变化自动重启平台；修改客户端组件后浏览器自动刷新；
- linked 应用要求与发布形态一致的构建产物：根出口 `publishConfig.exports["."]` 指向构建后的 install（ESM），客户端插槽经 `manifest.clientEntry` IIFE 提供；
- 构建工具链已收敛为 [`@ginkgolab/app-build`](https://github.com/HelloTomBruce/ginkgo/blob/main/packages/ginkgo-app-build/README.md)：`serverInstallBuild` / `clientRuntimeBuild` 双入口预设 + runtime shim 插件 + 脚手架模板（`ginkgo create` 生成，**不要手动复制模板目录**——token 占位符需由 create 按当前平台盖章），不要自抄 tsup/shim 配置；
- `ginkgo capabilities` 随时可查可注入的能力与可开发的扩展点（`--json` 供工具消费）；`ginkgo app validate ./my-app` 发布前静态预检（兼容声明/出口形态/产物存在性）；
- `ginkgo link/unlink/links` 管理持久链接（`<存储根>/config/dev-apps.json`）；linked 应用在平台内标识「本地开发」，启停/卸载由 CLI 管理；
- dev 模式执行本地代码，等同本机完整访问权，仅限本机开发；普通 `ginkgo start` 不加载链接；**发布前仍须真实安装验证**（应用中心或本地 tarball）。
- **样式（Tailwind 扫描面）**：宿主 CSS 只扫描 base 源码 + `packages/ginkgo-components/src`，**不扫描外仓 app 源码**——外仓组件用到、而 base/components 源码不再引用的工具类不会生成（表现为 padding/尺寸类静默失效）。修法：在 base 仓重跑 `pnpm gen:plugin-safelist`，把外仓 UI 用到的工具类登记进 `globals.css` 的 `@source inline` 安全清单（与外仓样式变更一起提交）；关键布局尺寸也可用组件内 scoped `<style>` 兜底（见 analytics `ComponentCatalogModal` 先例）。

#### 4.11.1 基座包 exports 双形态（dev-link 必读）

基座能力包（`@ginkgolab/datasources` / `sandbox` / `components` / `app-kit` 等）的 package.json 维护**两份 exports**：

| 形态 | 字段 | 指向 | 消费者 |
| --- | --- | --- | --- |
| 开发形态 | `exports` | `./src/*.ts`（TS 源码） | 本仓 Turbopack（`pnpm dev`，按文件级编译 TS） |
| 发布形态 | `publishConfig.exports` | `./dist/*.js`（扁平产物） | npm 安装（`pnpm publish` 时字段覆盖） |

**约束**：发布形态的子路径产物存在性由 `pnpm pkg:verify` 的 tarball 出口校验把关；两形态子路径集合一致性与 dev exports 目标存在性由 `src/lib/packaging-guards.test.ts` 常驻守卫。

**外仓 Node 直载限制（易踩坑）**：dev-link 宿主经原生 Node ESM 动态 import 加载应用构建产物，产物外置依赖 `@ginkgolab/<pkg>` 经 workspace `exports` 解析到 **TS 源码**——extensionless 相对导入（`'./config'`）在纯 Node 下直接 `Cannot find module`。因此**外仓应用的运行产物不要直接 import 基座包源码 exports**；如需在产物外置依赖基座包，参考 ginkgo-apps 的 `scripts/rebuild-devlink-shims.mjs` 先例：在 `node_modules/@ginkgolab/<pkg>` 落一个 exports src→dist 映射的 shim package.json + dist 实体（注意 `pnpm install` 会覆盖，需重跑）。registry 安装形态（`publishConfig.exports` → dist）无此问题。

#### 4.11.2 外仓测试的双 React 实例收敛（vitest）

dev-link 下 base 仓组件链（`@ginkgolab/components` 及 radix/lucide）解析 base 仓自己的 react，与外仓测试环境的 react 是两个实例。运行时无影响（宿主统一下发 react），但外仓 vitest 必须收敛实例，否则 `invalid hook call` / context 丢失。标准片段（外仓 `vitest.config.ts`，先例见 analytics `apps/analytics/vitest.config.ts`）：

```ts
export default defineConfig({
  test: {
    // SSR 内联优化基座组件链，避免双 React 实例
    deps: { optimizer: { ssr: { include: ["@ginkgolab/components", "@ginkgolab/app-kit"] } } },
  },
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: { react: path.resolve(__dirname, "node_modules/react"), "react-dom": path.resolve(__dirname, "node_modules/react-dom") },
  },
});
```

### 4.11 发布出口（入口约定）

| 子路径 | 内容 | 运行环境 |
| --- | --- | --- |
| `"."` | **install 定义**（npm 安装根出口，宿主 resolve 裸包名加载） | 服务端 |
| `./manifest` | 纯元数据（`AppManifest`，服务端安全） | 服务端 |
| `./server` | 运行时能力（工具装配、prompt、动作分发、`httpHandlers` 路由面） | 服务端 |
| `./install` | install 定义（与 `"."` 同源，显式子路径） | 服务端 |
| `./definition` | workspace 完整定义（manifest + client 契约 + 插槽组件，带 `"use client"`） | 客户端 |
| `./client` | 纯 UI 组件集合 | 客户端 |
| `./isomorphic/*` | 同构工具（如看板快照捕获） | 双端 |
| `./client-runtime` | 插件 IIFE（`__GINKGO_PLUGIN__`，可选——工作台组件的安装形态载体） | 浏览器 |

- install 定义的 client 契约为**纯数据**（无组件/函数引用，`GET /api/apps` 的 JSON 投影可承载）；插槽组件经 `manifest.clientEntry`（IIFE，`__GINKGO_PLUGIN__`）在浏览器加载后由 `clientRuntimeMerge` 合并（runtime 覆盖 base）。
- 工具装配、健康检查、`checkEnvironment`、`dispatchAction`、`listArtifacts`/`refreshArtifact`、`httpHandlers` **全部随 install 定义自带**——安装形态没有宿主 runtimeServers 分支，静态契约即运行时全量。
- 根出口的 RSC 安全性由「纯数据 client 契约」保证（区别于早期「根入口内联客户端组件」的 ROOTLESS 约定——该约定已随五应用 install 根出口统一而消亡）。

### 4.11.1 应用 npm 发布（write-dist-manifest → publish/，0.4.2 起）

npm publish/pack **不应用 `publishConfig`**（exports 改写是 pnpm 专属能力）——发布形态
必须由**构建产物**承载，release 管道零改动（"release 时改代码"是反模式：发布的
manifest 在构建/测试时从未存在、不可复现）：

1. **build 收尾**：应用 `build` 脚本末尾挂 `node ../../scripts/write-dist-manifest.mjs`
   （ginkgo-apps）——产出 `publish/` 暂存目录 = `package.json`（exports 保留 `./dist/…`
   形态 + dependencies registry 区间）+ `dist/`（tsup 产物原样拷入）+ LICENSE/README；
2. **发布**：`npm publish`，工作目录 = `publish/`——tarball 解开即
   `package.json + dist/`，与宿主安装器布局契约一致（宿主从
   `plugins/<pkg>/dist/install.js` 装载；**从 dist/ 直接 publish 会让包根=dist 内容，
   装上没有 dist/ 子目录**，宿主解析必失败，0.4.4 实测）；
3. **CI**：ginkgo-apps 仓 `release.yml`，push tag `app-<name>-v<version>` 触发
   （tag/版本一致性校验 → 构建 → publish/ 形态校验 → `npm publish`；
   仓库 Secret 需配 `NPM_TOKEN`）。

**engines.platform 语义**：兼容门比较基准是 `PLATFORM_APP_API_VERSION`（应用 API
契约版本，当前 `0.3.0`），**不是平台 npm 版本**——应用声明 `>=0.3.0 <0.5.0`
（0.3.0 API 的 0.4.x 平台全部满足）。声明 `>=0.4.1` 会被门正确拒绝（0.4.3 实测）。

**依赖纪律**：@types/* 不进安装闭包（纯类型 stub 运行期零消费，且老版本 tarball
成员根不满足 package/ 前缀，解包守卫会拒绝）；应用依赖一律 registry 区间
（^0.4.1 起，vendor tarball 过渡态已移除）。

### 4.12 数据源归属模型

数据源是**平台全局资产**，不属于任何应用；消费链路分三层，宿主不硬编码任何绑定：

```
数据源清单（平台全局）    config/datasources.json，设置中心全局唯一一份
   ↓ 应用声明消费        server.requiresDataTools: true → 宿主装配 SQL 工具
   ↓ 会话选择范围        会话记录的 enabledSources（undefined = 跟随全局启用项）
```

| 关注点 | 归属 |
| --- | --- |
| 配置存储 | `@ginkgolab/datasources` 的 `createDatasourceManager`（宿主只传路径） |
| 配置 UI | 宿主设置中心（平台级 Tab，对所有应用可见；表单 dbType 枚举消费能力包的 `SUPPORTED_DB_TYPES`） |
| 工具装配 | 声明了 `requiresDataTools` 的应用（在应用 server 入口装配；优先复用宿主 canonical manager 单例，独立运行按存储根自建） |
| 会话粒度 | `enabledSources`（会话记录字段） |

**未声明 `requiresDataTools` 的应用**：设置中心里配置数据源仍然可见可用（全局资产），
但该应用不会装配任何 SQL 工具——设置中心有基于此声明的提示条，用户不会疑惑"配了能不能用"。
需要更细的"按应用圈定源集合"时，使用 `permissions: ["datasources.read"]` +
`toolPermissions` 门禁（控制"能否用数据源工具"，而非"能用哪些源"）。

### 4.13 应用自治 HTTP 路由面（httpHandlers 接缝，Phase 5 新增）

应用可在 server 契约声明**领域 REST 面**，宿主单文件 catch-all（`/api/apps/[appId]/[...path]`）做门禁与分发——宿主不再为每个应用手写业务 API 路由：

```ts
// AppServerContract 增补（app-sdk）
interface AppHttpHandler {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 相对于挂载命名空间 /api/apps/`<appId>`/ 的路径（含 :param 段） */
  pattern: string;
  handler: (req: AppHttpRequest) => Promise<Response> | Response;
  /** 可用模式预留位；缺省全部模式。plan 档只读收敛语义由 handler 自担 */
  scope?: "direct" | "plan" | "execute";
}
```

- `AppHttpRequest = { raw: Request; params: Record<string, string> }`——原始请求与 `:param` 捕获（已 decode）；handler 返回标准 `Response`（状态码/响应体应用自治，厚路由编排实现零适配复用）。
- 宿主门禁三重：应用已注册 / 已启用 / method+pattern 匹配；鉴权由 proxy 统一拦截 `/api/*`；plan 档收敛由 handler 自担。
- 首个消费者：analytics 的看板/方法卡面（`dashboards` CRUD、`:id/refresh`、`save-as-template`、`preview-query`、`from-template`、`methodology`，见 `@ginkgolab/app-analytics/server/httpRoutes`）。编排实现与动作网关（dispatchAction）可复用同一份厚路由 handler。


## 5. 工作区与沙箱边界

- 会话可绑定工作区（`data/workspaces/_workspaces.json`，`session.workspaceId` →
  `WorkspaceRecord.path`）；未绑定用默认沙箱 `data/workspaces/{appId}/{sessionId}`。
- 应用文件/命令工具必须经 `resolveSafeWorkspacePath` 收敛在沙箱内（防路径穿越），
  高危命令黑名单 + 超时 + 输出上限参照 `app-general/src/server/tools.ts`。

## 6. 产物协议（平台产物体系）

| 能力 | 协议 | analytics 实现 |
| --- | --- | --- |
| 归属 | `DashboardRecord.appId`（存量读时归一 `analytics`）；列表按 `?appId=` 过滤 | 收藏/列表/刷新全链路携带 appId |
| 枚举 | `listArtifacts(ctx) → AppArtifactItem[]` | 看板收藏 → `{type: "dashboard"}` 投影 |
| 刷新 | `refreshArtifact({artifactId}) → AppArtifactRefreshVerdict`（compute-only，平台路由负责持久化） | 活看板查询重放 + transforms 重算 + SpecChart 物化（零 LLM） |

失败原因归一：`readonly`（静态快照）/ `not-found` / `unsupported`（应用未启用刷新）/
`source-unavailable` / `replay-failed` / `dsl-invalid`。HTTP 映射由 analytics 的 `httpHandlers` 提供：
`POST /api/apps/analytics/dashboards/:id/refresh`。

## 7. 注册与运行时装配

1. **新增应用**：在外仓 `ginkgo-apps/apps/<id>/` 新建应用包（或宿主 `packages/apps/` 内置形态），提供 index（dev client 完整定义）与 install（server/安装全量定义）；安装/接入流程见本指南 §3 与「探索与管理应用中心」。
2. **dev 注册**：浏览器侧 `registerWorkspaceAppsForClient` 注册 index（含真实插槽组件）；服务端 bootstrap 加载 `workspaceAppsInstallDev` 并用 install 定义富化同一 `appRegistry` 条目的 server 契约。
3. **安装态注册**：CLI/应用中心把包装进 plugins 树后，bootstrap 从包根 `"."` 加载 install 定义；插槽组件由 `clientEntry` IIFE 下发合并。
4. **查询**：`resolveRuntimeServer(appId)` 只是 `appRegistry.getEnabled(appId)?.server` 的透传，不需要、也不允许在宿主写 appId 分支。`analyze` 统一读取 `resolveAppPrompt` / `resolveAppTools` / `deliverable` / `onTaskFinish`。
5. **产物刷新**：应用实现 `refreshArtifact` 后按 `record.appId` 自动分发到对应应用；analytics 的 HTTP 路由面由应用自己的 `httpHandlers` 提供。

## 8. 测试与评测约定

- **单元/集成**：应用包自带 `vitest.config.ts`（node 环境）；prompt 快照与装配行为
  在应用包内锁定（参照 `app-analytics/src/server/analyticsServer.test.ts`：
  工具装配降级 / 跨源注册 / plan·build(+confirm) prompt / pendingPlan 与结构化载荷交接 / 认证口径注入）。
- **平台机制回归**：`packages/ginkgo-llm/src/handler.test.ts` + `evals/trajectories.test.ts`
  用 `resolveAppTools`/`resolveAppPrompt` stub 驱动（机制与领域解耦验证）。
- **真实模型评测（Tier B）**：应用包内 `evals/tier-b.real-model.test.ts`（缺 Key
  自动跳过）：在应用工程内运行其评测脚本。prompt/模型变更前后各跑一次，对比基线合规率与成本。
- few-shot 示例与组件 schema 的一致性由 `promptExamples.test.ts` 守护（createParser
  全量解析）。

## 9. 接入检查清单

- [ ] `defineApp()` 定义 workspace index（client 完整定义）与 install（server 全量）；manifest.id 匹配 `^[a-z0-9_-]{1,64}$`
- [ ] 出口按用途拆分（根出口 `"."` = install / `./manifest` 服务端安全 / `./server` 运行时 / `./install` 同源 / `./definition` 完整定义 / `./client` 纯 UI / 可选 `./client-runtime`）；根出口 `exports` 同时声明 `"import"` 与 `"default"`，tsconfig 无宿主 paths 穿透
- [ ] welcomeMessage / presetQueries 已配置；默认交互模式已声明
- [ ] 需要数据工具 → `requiresDataTools: true` + 应用 server 入口装配 resolveActive（失败源降级；优先复用宿主 canonical datasources）
- [ ] System Prompt 由 `buildSystemPrompt` 自治产出（勿依赖平台内置业务段；注入防御段
      平台会强制追加，勿重复内联）
- [ ] 交付物语义 → `AppDeliverableContract`（含证据标记）；plan→execute 状态经
      `sessions.pendingPlan` 交接（消费即清空）
- [ ] 产物（若有）→ `appId` 归属 + `listArtifacts` + （可刷新则）`refreshArtifact`
- [ ] dev 通道两文件登记（client index / server install）+ `config/apps.json` 条目；生产由 plugins 根出口装载（宿主零 appId 装配）
- [ ] 外部依赖（CLI/服务）→ `server.healthCheck` 自治探测（不要指望平台知道你的命令名）
- [ ] （可选）安装期环境校验 → `server.checkEnvironment`（浅探测声明，底座执行 + 30s 守卫 +
      非阻断降级；与 healthCheck 同源复用，见 §4.8.1）
- [ ] 需要数据/沙箱/命令能力 → `manifest.permissions` + `server.toolPermissions` 成对声明
- [ ] 需要在对话内渲染 UiSpec 组件 → 自持 `createLibrary()` 组件库（须含 Root）；
      内置应用声明 `client.uiSpecLibrary`，npm 分发应用改由 `clientRuntime` 导出
      `uiSpecLibrary` 并 shim `@openuidev/react-lang`（详见 §3.1）
- [ ] （可选但推荐）多语言：`client.messages` 提供 en 词条覆盖（首屏文案优先）+
      System Prompt 末尾追加 `outputLanguageInstruction(ctx)`（i18n-plan §4/§5）
- [ ] 服务端依赖/资产定位使用 `@ginkgolab/app-sdk/package-resolution`，不写 `createRequire(import.meta.url)`
- [ ] `pnpm verify` 全绿（lint + typecheck + test + build）；prompt 变更在应用工程内跑一次 Tier B 评测

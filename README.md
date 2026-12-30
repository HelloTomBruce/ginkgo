# Ginkgo

[![文档站](https://img.shields.io/badge/docs-GitHub%20Pages-6750a4)](https://hellotombruce.github.io/ginkgo/)

**Ginkgo 智能体应用平台**：统一对话宿主 + 可插拔应用体系 + 平台级 Agent 运行底座。

> 📖 落地页与完整文档：<https://hellotombruce.github.io/ginkgo/>

用自然语言提问，由 LLM 编排 **PostgreSQL / MySQL / SQLite / ClickHouse / GitLab / 禅道 / 文件（CSV·Excel → DuckDB）** 多路数据源取数，流式生成**看板 DSL** 声明式可视化界面（KPI 卡、漏斗、热力图、雷达图、预算模拟器等）并实时渲染。**通用助手（general）** 是随 CLI 分发的种子应用（首启物理预装，源码在本仓
`packages/apps/app-general`）；**数据分析（analytics）/ 体验设计（design）/
演示工坊（ppt）/ 视频创作工坊（video）** 已迁出至
[ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps) 单仓，经 npm
正式发布（`@ginkgolab/app-*@0.4.5+`），在应用中心安装（0.4.2 起 CLI 安装链
闭环）。新应用接入零宿主改动，见
[docs/app-integration-guide.md](docs/app-integration-guide.md)。

## 底座架构

分层与依赖方向恒为单向：**壳 → 应用 → 能力 → 协议**（逆向与跨层禁止）。

```text
┌────────────────────────────────────────────────────────────────┐
│ L4 宿主壳 src/（Next.js 16 / React 19）                        │
│  装配组合根（registry / runtimeServers 透传 / 薄壳+catch-all）  │
│  通用 UI 框架：ChatDashboard · ChatSidebar · MessageList 时间线 │
│  零应用领域语义——一切按应用声明渲染                              │
└──────────────┬─────────────────────────────────────────────────┘
               │ POST /api/analyze（Data Stream Protocol，按 appId 装配）
               ▼
┌────────────────────────────────────────────────────────────────┐
│ L3 应用包 packages/apps/*（协议：ginkgo-app-sdk）               │
│  app-general：沙箱+浏览器自动化工具 / ArtifactViewer 多维工作台  │
│  app-analytics / app-ppt / app-video / app-design：已迁出至      │
│  ginkgo-apps 单仓（npm 安装形态 / CLI 种子预装）                 │
├────────────────────────────────────────────────────────────────┤
│ L2 能力包 packages/ginkgo-*                                     │
│  sandbox（沙箱原子工具+权限档）· datasources（直连+只读网关）    │
│  browser（Playwright 浏览器自动化+权限档+会话作用域）            │
│  web（轻量网页能力）· components（看板组件库+UI 原语+主题 token）│
│  harness-core（通用 Agent 底座）                                │
│  models（零依赖同构模型与 Provider 规范契约+元数据）            │
│  diagram（架构图能力：规范/模板/提取脚本+渲染，资产随 runtime） │
│  app-kit（能力工具组合器：应用侧唯一聚合位）                     │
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

**五条底座原则**（裁决一切新代码，详见 [AGENTS.md](AGENTS.md)）：

1. **契约先行**——一切扩展点在 app-sdk 声明：client 声明 UI 能力，server 声明运行时能力；
2. **组合根唯一**——应用注册只经 bootstrap（dev 源码通道/安装解析）与种子预装；`runtimeServers` 为注册表透传（零 appId 分支，守卫断言）；
3. **语义声明化**——宿主区分应用的判断必须是应用声明的数据（布尔/枚举/子串 pattern），禁止 appId 比较、话术正则、硬编码文案；
4. **API 薄壳化**——Next.js 文件路由只做「拆包 → 委托包内 handler → 状态码映射」，业务校验与编排归包；
5. **依赖单向**——应用间、能力间互不 import（经协议层类型）。

## 包结构

| 包 | 门面 | 职责 |
| --- | --- | --- |
| `packages/ginkgo-app-sdk` | `defineApp` / `AppPackageDefinition` | **L0 协议层**：manifest、客户端插槽、服务端契约、产物协议、消息区扩展 |
| [`ginkgo-apps/apps/analytics`](https://github.com/HelloTomBruce/ginkgo-apps) | `createAnalyticsServer` | 智能数据分析师应用（深度应用，已迁出平台仓库）：三模式 prompt、schema 摘要、方法卡、跨源映射、数据源工具、**看板产物域全自持**（isomorphic 变换/捕获/快照 + server 收藏存储/SQL 物化/活看板重放/模板重绑定） |
| `ginkgo-apps/apps/design`（已迁出，见 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)） | `getDesignTools`（server 入口） | 体验设计工坊应用：基于 claude-design / claude-design-system / claude-data CLI，多端响应式视觉画板 (iframe)、设计系统 Token 大盘与样式合规审计 |
| `packages/apps/app-general` | `getGeneralTools`（server 入口） | 通用智能助手应用：沙箱原子工具（ginkgo-sandbox）+ 浏览器自动化工具（ginkgo-browser）+ 技能取用（ginkgo-skills，`~/.agents/skills` 目录段 + use_skill）、ArtifactViewer 多维工作台（文件/Git/终端/浏览器 Tab） |
| `ginkgo-apps/apps/ppt`（已迁出，见 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)） | `getPptTools`（server 入口）/ `install` 根出口 | **演示工坊**（首个 npm 安装第三方应用样本）：spec→确定性编译 PPTX+HTML（版式库/自由构图/玻璃卡片、compose 同构渲染内核——对话内预览与产物同一份实现）、12 套同构风格预设（左侧栏「风格模板」真排版预览 + 提示词一键追加/粘贴解析）、spec-first 两阶段工作流（previewDsl 机械回出、阶段机状态投影、deck_status/validate_deck 只读工具）、元素级动效、幻灯片产物工作台、客户端入口（clientEntry）全插槽加载 |
| `packages/ginkgo-skills` | `createUserSkillsResolver` / `createUseSkillTool` / `renderSkillsCatalog` | 技能包能力：`~/.agents/skills` 用户技能库统一加载（SKILL.md frontmatter + 正文，渐进披露目录段 + use_skill 按需取回组装指令）；词表过滤 / 数据源目录应用自治 |
| `packages/ginkgo-sandbox` | `createSandboxTools` | 沙箱工作区能力包：四原子工具（read/edit/write/bash）+ explorer 只读增强预设、full/readonly 权限档、run_command env 白名单、prompt 片段 |
| `packages/ginkgo-browser` | `createBrowserTools` / `buildBrowserPromptSection` | 浏览器自动化能力包：dsh-browser-view（Playwright）→ AI SDK Tool 适配、full/readonly 权限档（装配层 allowlist 裁剪）、core/all 工具集、会话作用域隔离、prompt 同源派生 |
| `packages/ginkgo-models` | `isReasoningModel` / `resolveContextWindow` / `findPreset` | **L2 契约与元数据**：零外部依赖同构模型包。统一 Provider 预设目录、模型参数归一化、深度思考/推理判定、动态 models.dev 目录合并与本地缓存、上下文容量规范 |
| `packages/ginkgo-harness-core` | `ContextEngine` / `createTerminationTool` / `MCPClientManager` | 通用 Agent Harness：上下文裁剪压缩、洋葱模型工具切面、任务生命周期断言、三维预算防跑飞、MCP 连接池、FinOps 台账 |
| `packages/ginkgo-datasources` | `createDatasourceManager` / `QueryGateway` | 结构化数据源直连 + QueryGateway 安全网关 + 只读守卫管线 + Schema Card + Certified Queries 语义层 |
| `packages/ginkgo-components` | `analyticsLibrary` | 看板规范展示组件库（24 组件）+ 渲染基建（serverLibrary schema 面 / UiSpecRenderer / DSL 校验器 / FilterBus）+ **全部**共享 UI 原语（button/dialog/dialog-plain/select/tabs/hint 等 16 个出口，宿主已不再保留 `src/components/ui/`；新增可复用 UI 组件统一在此维护）+ **看板收藏库 headless 钩子**（`dashboard-library` 子出口：`useDashboardLibrary` 依赖注入形态，宿主只做组合根胶水；声明 dashboardToolbar 的应用直接复用） |
| `packages/ginkgo-llm` | `createAnalyzeHandler` | **领域中立** LLM 编排：模型链韧性、StreamHub 流中继、三维熔断、上下文投影治理、四接缝 |

宿主 `src/` 只保留：组合根装配、通用 UI 框架（会话流/消息时间线/设置中心/应用中心）、API 薄壳路由（`analyze` / `apps/[appId]/[...path]`（catch-all → 应用 `httpHandlers`）/ `datasources` / `sessions` / `workspace` 等均为拆包转发）。

## 底座契约：插槽与能力

应用**声明**客户端插槽（宿主按声明渲染）、**实现**服务端接缝（宿主调用）、**消费**能力包工厂。完整契约见 [docs/app-integration-guide.md](docs/app-integration-guide.md)，摘要：

**客户端插槽**（`AppClientContract`）：`welcomeMessage`、`presetQueries` + `resolvePresetQueries`（运行时推荐解析）、`WorkspaceComponent` / `InputAccessoryComponent`、`sidebarTabs` / `sidebarQuickActions`（`AppQuickActionModalProps` 弹层插槽，支持 `onSelectPrompt` 与 `request` 透传）、`dashboardToolbar`（看板操作能力）、`messageExtensions`（消息区扩展：规划确认/终态总结/过渡文案）、`workspaceView` / `workspaceMount`。

**服务端接缝**（`AppServerContract`）：`buildSystemPrompt` / `getTools` / `needsWorkspace`（会话沙箱注入）/ `requiresDataTools` / `listArtifacts` / `refreshArtifact` / `dispatchAction`（应用自治动作网关）/ `onSessionEnd`（会话终止钩子）；`requiredCapabilities` 按 `KNOWN_APP_CAPABILITIES` 词汇表在组合根校验（未知告警不拦截）；`ctx.mode`（direct/plan/execute）贯穿 prompt 与工具装配——如 plan 模式沙箱与浏览器自动收敛为只读档。

**能力消费**：沙箱工具（`@ginkgolab/sandbox`）、浏览器自动化（`@ginkgolab/browser`）、轻量网页（`@ginkgolab/web`）、数据源网关（datasources）、看板渲染（components；ChartSpec 规范随 analytics 自持于外仓）、架构图（diagram）、**能力工具组合器（app-kit——应用侧唯一聚合位）**、`zodTool` 等底座设施（harness-core）。能力包不 import 应用与宿主，经协议层类型解耦；多能力包装配必须经 app-kit。

**Tier 供给格局**（0.4 起）：应用 dist 只内联**纯函数/纯 UI 包**（app-sdk/models/components/web + diagram 客户端件）；一切**有状态能力**（datasources/harness-core/sandbox/llm）对外部化，由 CLI runtime 镜像供给（零下载）——杜绝"每个应用一份能力实现"的双实例分裂。第三方应用需在 manifest 声明 `engines.platform`（平台版本范围）与 `clientAbi`（客户端 ABI）：不兼容 → 不注册；未声明 → 放行但标记"未验证"（0.4 收紧为拒绝）。

## 新应用接入质量准入清单（Checklist）

所有新应用（`packages/apps/*`）接入或架构评审时，必须满足以下七道质量门禁（完整范式详见 [docs/app-integration-guide.md](docs/app-integration-guide.md) 与 [docs/guide/quality-checklist.md](docs/guide/quality-checklist.md)）：

- [ ] **1. 交付物中心（WorkspaceView）**：右侧必须有专属的领域交付物工作台（如数据看板、代码树/Git/终端、架构拓扑等），拒绝纯单栏聊天。
- [ ] **2. 规划与执行断层隔离（Plan-first）**：实现 `Plan` 与 `Build/Execute` 模式状态隔离；规划期权限档自动收敛为只读，明确用户确认信号。
- [ ] **3. 人机审批与高危拦截（HITL）**：对具有副作用或高风险的动作（写入文件、执行 shell 命令、修改配置、写库等）声明 `approvalRules`，挂起并渲染 `ApprovalCard`。
- [ ] **4. 真实环境感知（Workspace as Ground Truth）**：严禁模型凭记忆空想；通过原子工具实时从沙箱文件系统、Git 或数据源感知真实状态，动态修剪上下文防注意力涣散。
- [ ] **5. 工具闭环与自愈指导**：工具保持高内聚原子化；执行报错返回必须具备建设性指引（带自愈线索），赋能智能体自主修复。
- [ ] **6. 架构单向依赖与语义规范**：禁止应用逆向穿透宿主（不配 `@/*` 别名）；颜色与主题 100% 消费 CSS 语义 Token，严禁硬编码色板类。
- [ ] **7. 契约声明与可发布性**：需要数据/沙箱/命令能力时成对声明 `manifest.permissions` 与 `server.toolPermissions`（default deny，未映射的工具不会被挂载）；外部依赖（CLI/服务）由 `server.healthCheck` 自治探测；发布出口按 `./manifest` / `./server` / `./definition` / `./client` 拆分，**不暴露混合根入口**，并以 `pnpm pkg:verify` + `pnpm pkg:smoke` 把关。

## 快速开始

```bash
pnpm install
pnpm dev        # http://localhost:3006
```

打开页面后，点击右上角「设置」填入 LLM API Key 即可开始（也可通过环境变量预置）。

**开发自己的应用**：CLI 提供从创建到发布的闭环——`ginkgo create my-app` 脚手架（模板按当前平台契约盖章）→ `ginkgo dev ./my-app` dev-link 热迭代 → `ginkgo app validate` 发布前预检；`ginkgo capabilities` 随时查询可注入的能力与可开发的扩展点。详见 [快速开始指南](docs/guide/getting-started.md) 与 [应用接入规范](docs/app-integration-guide.md)。

### 数据与配置存放在哪里

| 场景 | 存储根 | 说明 |
| --- | --- | --- |
| 仓库内开发（`pnpm dev` / `pnpm start`） | 当前仓库目录 | 脚本显式注入 `GINKGO_LOCAL_STORAGE=1`，沿用既有 `./config`、`./data` |
| CLI（`ginkgo start`） | `~/.ginkgo` | 可用 `--home <dir>` / `GINKGO_HOME` 覆盖；`--local` 显式改为当前目录 |
| 直接 `next start`（无上述声明） | `~/.ginkgo` | **0.3.0 起不再"看到 `./data` 就沿用它"**——旧布局会打印迁移提示 |

- `config/` 只放非敏感配置；**数据源连接串、MCP 令牌落在 `secrets/`（目录 0700 / 文件 0600）**，升级后首次启动会一次性把历史明文迁进去。
- 应用安装的可复现记录在该应用的 per-app 私有树 `plugins/apps/<enc>/.resolved.json`（实际装下的版本 + integrity + 来源）；`GINKGO_APP_INSTALL_FROZEN=1` 时版本漂移会拒绝安装。
- **保留策略**（可选）：`config/storage.json` 配置 `{"workspaces":{"maxAgeDays":90,"maxCount":200}}`，服务器启动时后台清理过期**会话沙箱目录**（默认工作区与外部挂载目录永不清）；`ginkgo doctor [--apply]` 查看占用统计与清理计划。
- **第三方应用信任边界**：安装未声明权限清单的应用时，应用中心会要求确认"本机完整访问权"；部署鉴权令牌保存在 `sessionStorage`（会话级），不再落 localStorage。
- 详见 [环境变量](docs/guide/environment-variables.md)。

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `OPENAI_API_KEY` / `LLM_API_KEY` | LLM API Key（也可在页面设置中配置） | 无 |
| `OPENAI_BASE_URL` / `LLM_BASE_URL` | OpenAI 兼容接口地址 | `https://api.openai.com/v1` |
| `OPENAI_MODEL` / `LLM_MODEL` | 模型名 | `gpt-4o-mini` |
| `LLM_TASK_TIMEOUT_MS` | 单任务 wall-clock 上限（超时自动中止） | 600000（钳 30s–60min） |
| `LLM_TASK_TOKEN_BUDGET` | 单任务累计 token 预算（超限写 `budget_exhausted` 终态并中止） | 不限制（显式给 >0 值启用，钳 10k–5M） |
| `LLM_MAX_CONCURRENT_TASKS` | 进程级同时 running 任务数上限（超限返回 429） | 8（钳 1–64） |
| `LLM_TOOL_OUTPUT_MAX_BYTES` | 单个工具结果进入模型上下文的字节上限（头尾保留截断） | 32768（钳 4KB–1MB） |
| `LLM_MAX_OUTPUT_TOKENS` | 每步输出 token 上限 | 16384（钳 1024–65536） |
| `LLM_MAX_STEPS` | 全局步数熔断上限（默认 execute 50 步 / plan 25 步） | execute 50 / plan 25（钳 1–150） |
| `LLM_BUILD_MAX_STEPS` | execute/build 模式独立步数预算 | 50 |
| `LLM_PLAN_MAX_STEPS` | plan 模式独立步数预算 | 25 |
| `PGUSER` / `PGHOST` / `PGDATABASE` / `PGPASSWORD` / `PGPORT` | 分析库连接（缺表自动建表写示例数据） | 本机 `ginkgo_analytics` 库 |
| 动态 DB 源（设置中配置） | `dbType` 四选：postgres / mysql / **sqlite** / **clickhouse**。全部只读双保险（词法守卫 + 引擎级只读） | — |
| GitLab MCP Endpoint / Token | 在页面「设置 → MCP」配置；服务端落 `config/mcp-servers.json`，**令牌单独存 `secrets/mcp/<id>.json`（0600）** | `http://127.0.0.1:5002/mcp` |
| `GINKGO_API_AUTH_TOKEN` | 部署模式 API 鉴权令牌；配置后所有 `/api/*` 须携带 `Authorization: Bearer <token>` | 无 |

禅道数据源依赖本机已登录的 `zentao` CLI（`zentao mcp --read-only`），无需额外配置。

### 自定义分析方法卡

内置方法卡资产（趋势/帕累托/漏斗/RFM/同期群/异常检测/归因/目标差距/排名/分布）已随 app-analytics 迁出至 ginkgo-apps 外仓（npm 安装形态随 CLI 种子预装）。自定义卡放入 `<存储根>/data/methodology/*.json`（仓库内开发即 `./data/methodology`，CLI 默认为 `~/.ginkgo/data/methodology`；单卡对象或卡数组，字段见 `MethodCard` 契约）即可扩展或覆盖（同 id 覆盖内置），重启生效；坏文件跳过并告警，不影响启动。

## 活看板（数据刷新）

收藏看板不只是静态快照：生成期捕获的取数查询（`queries`/`bindings`）随收藏落盘，可在**预览弹窗一键刷新数据**——服务端按序重放查询并回填组件数值，**全程零 LLM 调用**。

- **派生变换（transform）**：直取匹配失败的组件，捕获引擎把「LLM 加工」推测为**确定性变换 spec**（封闭算子）并做**一致性验证**——验证通过才绑定落盘，刷新时重放后按 spec 重算回填；验证不过维持纯快照降级（宁缺勿错）
- **SpecChart 零 LLM 物化**：图表携带声明式 `ChartSpec`（dims/meas/filters），二次交互或刷新时服务端直接按 spec 物化取数回填，换图不换绑定
- **动态时间宏**：滚动宏（如 `TODAY - 30d`）使周期性看板随时间自动前滑，避免日期死编码
- **可刷新率约束**：prompt 强制聚合下推 SQL、组件行原样复用查询结果——大多数看板直接命中直取绑定
- **安全边界**：`kind:"tool"` 查询经**只读白名单**复核后才重放，写语义工具一律拒绝；单查询失败该组件保留旧数据并标「数据过期」，全部失败则整体不落盘
- **实现**：`@ginkgolab/app-analytics/server`（`refreshDashboard` + 物化/重放引擎）+ 宿主薄壳 `POST /api/dashboards/[id]/refresh`

## 筛选联动与事件总线（FilterBus）

- **作用域事件总线**：组件间轻量发布-订阅，看板级 `scopeId` 隔离；维护当前筛选字典（`getFilterState` / `replayCurrent`），组件二次挂载无缝恢复
- **`AnalyticsFilterBar`**：声明模式（自动从 distinct 端点拉候选项）与参数演示模式
- **`DataTable`**：前端轻量分页、列排序、关键词搜索与 CSV 导出，严格空值排他匹配守卫

## 渲染性能与流式平滑

- **流式 AST 解析节流**：`useStreamingThrottled` 将流式看板 AST 重解析降频至 ~8fps，流式结束立即全量对齐
- **增量合批**：`experimental_throttle=100`（leading+trailing）对流式渲染合批
- **思考流尾部窗口**：流式期间只渲染尾部 3000 字符（每帧重排成本恒定），完成后回源全文
- **图表尺寸震荡防御**：Recharts 在 Grid 排版下的 ResizeObserver 震荡，容器全量 `minWidth={0} debounce={50}`
- **坏调用自愈三层防线**：参数校验失败/幻觉工具名 → 编排层 repair 反馈（附目标工具 schema）自我纠正；execute 异常 → 结构化 `{error, isError}` 反馈不终结流；流内 error chunk → 真实错误透出 + 遥测 + 友好降级

## 流式会话生命周期与断线重连（StreamHub）

服务端与客户端生命周期解耦：**切换/新建/刷新页面不杀任务，显式「停止」才真正终止**。

- **后台续跑**：客户端脱钩仅中止订阅并落盘进度，任务由服务端独立 Reader 继续生成并全量缓冲
- **无缝续接**：回切时探针 `GET /api/analyze?sessionId=` 返回 `running/hasTask`，命中即在终态保留窗内重放并实时续接
- **即刻中止**：显式停止经 `abortTask` 取消 provider 侧生成；任务级看门狗防挂起
- **防双消费**：「提交在途」守卫拦截重连探测窗口期的双端接入

## 运行时防护与可观测

| 防线 | 触发行为 |
| --- | --- |
| 任务看门狗 | wall-clock 超限自动中止 |
| token 预算熔断 | 超限写 `budget_exhausted` 终态并中止 provider |
| 并发准入 | running 达上限返回 429；重连不占名额 |
| 工具结果截断 | 超长结果以 `<tool_output untrusted>` 信封头尾保留 |
| 重复循环熔断 | 推理退化（同形重复 ≥15 次）自动截断并注入说明 |
| 参数死锁熔断 | 同参（toolName+签名）连续失败 2 次后，第 3 次同参调用拦截不执行，回传修正/换工具/如实收尾指引 |
| 工具 Actionable Error | 数据源工具错误翻译为 `{errorCode, remediation}` 结构化反馈（只读拦截/表列不存在/超预算/超时等 8 类），给模型「下一步怎么做」 |

- **结构化遥测**：`HarnessEvent` 事件流（run_start / step_finish / tool_result / task_finish / abort / reconnect…）NDJSON 输出，可注入 `TelemetrySink` 接 OTel；`step_finish` 携带 `cachedPromptTokens`（缓存命中观测）
- **finish_task 服务端不变量**：无实质产出时 `completed` 被拒绝（提示改用 `insufficient_data`），防模型空口宣告完成
- **Anthropic Prompt Caching**：任务循环自动打滑动 `cache_control` 断点（provider 中间件，每步落在轮次末尾 block），多步任务输入成本约 -80%；缓存命中 token 进 `context_usage` 数据块与成本台账（`computeCostUsd` 按 cacheRead 折价）
- **Anthropic Extended Thinking**：前端思考档位（低/中/高）自动映射 `thinking.budget_tokens`（1024/4096/16384），`max_tokens` 自动抬升保证 > budget；claude 3.7+/4 系自动识别为思考模型（档位开关 + 温度锁定）

## 评测体系（Evals）

- **Tier A 轨迹回归（进 CI）**：`packages/ginkgo-llm/src/evals/trajectories.test.ts` 脚本化模型剧本驱动全链路，锁定工具调用序列、终态类型、token 锚点、上下文投影、审批门与不变量门——零 LLM 成本，`pnpm verify` 必跑
- **Tier B 真实模型评估（手动/夜间）**：`packages/ginkgo-llm/src/evals/tier-b.real-model.test.ts` + `tier-b.cases.ts`（六类 23 条真实场景：工具纪律/档位/HITL/审批门/finish_task 诚实性/投影稳定性）。**prompt/模型变更前后各跑一次**，结构化指标落 `data/evals/tier-b-latest.json` 与基线对比（人工裁决）。运行条件：`LLM_TIER_B_KEY`（专用评测 Key，防 CI 误触发）+ 可选 `LLM_TIER_B_MODEL`/`LLM_TIER_B_BUDGET`；无 Key 自动跳过。命令（须在仓库根执行）：`pnpm eval:tier-b`（跑）／`pnpm eval:baseline`（固化基线）

## 会话存储与操作

会话（消息历史、数据源选择、标题）持久化在服务端**存储根**下的 `data/sessions/`（CLI 默认 `~/.ginkgo/data/sessions`；仓库内开发为 `./data/sessions`，可用 `GINKGO_HOME` 外移，见 [环境变量](docs/guide/environment-variables.md)）（单会话单 JSON，原子写入）——换浏览器、清缓存会话不丢。接口：`GET/POST/PUT /api/sessions` 与 `GET/PUT/DELETE /api/sessions/:id`；旧版 localStorage 会话首次加载一次性自动迁移。

- **分叉**：任意消息「分叉」把到此为止的对话复制为新会话（继承数据源选择），适合从中间结论探索不同方向
- **回滚重问**：用户消息「回滚重问」截断其后全部对话，内容回填输入框修订重发；token 锚点与摘要缓存随之重置

## 上下文治理（投影式压缩）

**存储层永远保存完整会话，压缩只作用于「发往模型的投影」**：

- **token 计量**：最后一步实测 `usage.promptTokens` 回写作锚点，后续消息字符启发式估算，误差逐轮自校正
- **第一道 tool-result pruning**：保留窗口外的工具结果替换为占位符；用户消息与规划卡豁免
- **第二道 LLM 摘要**：pruning 后仍超阈值，旧历史压缩为摘要注入 system prompt（增量复用）
- **用量条**：输入框上方实时显示 `实测 promptTokens / 模型窗口`（>70% 黄、>90% 红）

## 多 Provider 与模型治理体系

底座模型接入已实现同构拆包与极致交互打磨（由 `@ginkgolab/models` 全局单一真值驱动）：

- **快捷模型切换器（ModelSwitcher）**：输入框左侧支持即打即搜过滤、置顶「最近使用 (Recent Models)」、自动识别思考/推理模型徽标（⚡）、展示模型上下文容量规格，并支持单模型快捷启停过滤。
- **配置中心与连通性探针（SettingsModal）**：
  - **⚡ 测试连接**：服务端轻量探针智能多端点候选探测（优先 `/v1/models`、`/models`；404/405 时自动回退轻量对话端点探针），杜绝 Kimi Coding 等厂商返回 404 误报；
  - **凭据与容量定制**：API Key 明暗文眼睛切换，预设模型容量快捷胶囊（32k / 64k / 128k / 200k / 1M 等），单模型展示开关，支持从官方拉取最新模型与预设兜底；
  - **纯同构模型底座**：核心类型契约、预设字典与计算工具独立收敛至 `packages/ginkgo-models`（Zero-Dependency），前端客户端与服务端 Harness 调度零耦合共享真值。

## 先出思路（Plan-first，默认开启）

新问题默认先进规划：AI 只做表结构探查与小样本验证，输出 **PlanReviewCard** 思路确认卡；确认后才产出完整看板。开关逐会话持久化在服务端。**plan 模式的限制是工具层强制的**：沙箱权限档收敛为 readonly（只装配只读工具），方案经确认进入 execute 后写入与命令执行自动解锁。

## 常用命令

```bash
pnpm dev          # 开发（端口 3006）
pnpm test         # Vitest 全仓测试
pnpm lint         # ESLint
pnpm typecheck    # tsc --noEmit
pnpm build        # 生产构建
pnpm verify       # 四道门禁串联（lint → typecheck → test → build）
pnpm dev:clean    # 清掉 .next 后启动（Turbopack 缓存失效时用）
pnpm pkg:verify   # 打包校验（发布出口是否都指向真实产物）
pnpm pkg:smoke    # 用本地 tarball 模拟真实消费者安装 + 导入
pnpm docs:dev     # 文档站本地预览（VitePress）
pnpm docs:build   # 文档站构建（产物 docs/.vitepress/dist）
```

## npm 分发（`@ginkgolab/*`）

本仓 13 个包已发布到 npm 公共 registry（MIT），按依赖分五层（清单唯一事实来源 `scripts/published-packages.mjs`）；应用包（analytics / design / ppt / video）由 [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps) 外仓独立发布；种子应用 `@ginkgolab/app-general` 为 private，随 CLI 种子 tarball 分发（不进 npm）。

| 层 | 包 |
| --- | --- |
| 1 · 协议与基础 | `@ginkgolab/app-sdk` · `@ginkgolab/app-build` · `@ginkgolab/models` · `@ginkgolab/datasources` |
| 2 · 基建 | `@ginkgolab/components` · `@ginkgolab/harness-core` |
| 3 · 能力 | `@ginkgolab/sandbox` · `@ginkgolab/llm` · `@ginkgolab/diagram` · `@ginkgolab/web` |
| 4 · 聚合 | `@ginkgolab/app-kit` |
| 5 · 分发 | `@ginkgolab/cli` |

```bash
npm i @ginkgolab/app-sdk @ginkgolab/harness-core @ginkgolab/app-analytics
```

应用包**不暴露根入口**（根入口内联客户端组件，服务端 import 会踩 RSC 边界）：

| 子路径 | 用途 | 运行环境 |
| --- | --- | --- |
| `./manifest` | 纯元数据 | 服务端安全 |
| `./server` | 运行时能力（工具/prompt/动作） | 服务端 |
| `./definition` | 完整应用定义（含 client 契约与插槽组件） | 客户端 |
| `./client` | 纯 UI 组件 | 客户端 |

要求 Node ≥ 22.12（`@ginkgolab/datasources` 使用内置 `node:sqlite`）。发布流程与排障见 [docs/package-publishing.md](docs/package-publishing.md)。

## 文档站（GitHub Pages）

落地页与完整文档托管在 <https://hellotombruce.github.io/ginkgo/>，由 [docs/](docs/) 下的 VitePress 站点构建。push 到 `main` 且涉及 `docs/**` 变更时，`.github/workflows/deploy-pages.yml` 自动构建并发布。

**首次启用需在仓库设置中配置一次**：Settings → Pages → Build and deployment → Source 选择 **GitHub Actions**（非 Deploy from a branch）。

本地预览：`pnpm docs:dev`（默认 <http://localhost:5173/ginkgo/>）。

## 安全说明

- `execute_sql` 仅允许 `SELECT` / `WITH` 只读查询，禁止多语句与 DDL/DML，默认追加 `LIMIT 200`；执行层强制只读事务 + 5s `statement_timeout` 硬约束
- 沙箱 `run_command` 环境变量默认白名单（敏感变量如 API Key 不进入模型可诱导的 shell 环境），高危命令黑名单拦截 + 超时防护
- 任一 MCP 数据源加载失败自动降级为空工具集，不拖垮分析请求
- 凭证边界：客户端自定义 baseURL 时必须同时提供自己的 apiKey，服务端不会用环境变量 Key 请求客户端指定 URL；GitLab token 走自定义请求头不进 URL

### 部署注意事项

本项目默认面向本地单机使用。部署到共享环境前请务必：

1. 配置 `GINKGO_API_AUTH_TOKEN` 启用 API 鉴权；
2. 为 PostgreSQL 连接使用**只读角色**（应用层守卫之外的第二道防线）；
3. 限制可访问的 GitLab MCP endpoint 范围（SSRF 面）；
4. `data/` 目录含敏感数据副本（`data/schema-cards/`、`data/files/`、`data/dashboards/`）——请收紧目录权限，并知悉这些文件**不经过任何鉴权**即可被本机进程读取；
5. `secrets/` 存数据源连接串与 MCP 令牌（平台写入时已 `0600`/`0700`，`.env` 过宽会在 CLI 启动时自动收紧）；`config/` 里不应再出现口令——升级后首次启动会自动迁移，若看到明文请检查启动日志。

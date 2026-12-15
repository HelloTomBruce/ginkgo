# analytics 迁出设计：平台解耦 + ginkgo-apps 迁入

> 状态：✅ 已实施（2026-12，B1-B5 批次全量落地）。前置：design/ppt/video 已迁出并通过双通道验收（见
> [cli-local-dev-plan.md](cli-local-dev-plan.md) §11 与 SessionHub 迁移方法论记忆）。
> 本文是 analytics（最后一个、也是耦合最深的首带应用）迁出前的实施方案。
> 开发文档，仅中文。

## 1. 现状耦合清单（逐项核实）

### 1.1 宿主运行时耦合（必须解耦，共两类）

| # | 位置 | 耦合内容 | 性质 |
| --- | --- | --- | --- |
| C1 | `src/app/api/analyze/route.ts:14-16` | 静态 import `analyticsNoApiKeyMessage`（纯字符串文案）与 `buildAnalyticsSummaryPrompt`（会话摘要提示词构造器），注入 `createAnalyzeHandler` 的 `noApiKeyMessage` / `summaryPromptBuilder` 选项 | 运行时（服务端 bundle 内联 analytics 代码） |
| C2 | `src/components/chat/MessageList.tsx:30` | 运行时 import `captureDashboardQueries`（活看板捕获：消息流收藏看板时提取直取数查询） | 运行时（客户端 bundle 内联） |
| C3 | `src/components/chat/DashboardPreviewModal.tsx:12` + `src/hooks/useDashboardActions.ts:11-13` | 运行时 import `downloadDashboardSnapshot` / `parseDashboardSnapshot`（看板快照下载与导入解析） | 运行时 |

### 1.2 宿主类型耦合（迁移后 typecheck 必炸，共 5 处）

| # | 位置 | 引用 |
| --- | --- | --- |
| C4 | `src/hooks/useDashboards.ts:11-13,32` | `DashboardQuery` / `DashboardRecord` / `DashboardSummary` 类型 + `TransformSpec` |
| C5 | `src/hooks/useDashboardActions.ts:7-11` | `DashboardRecord` 类型 + `TransformSpec` 等 isomorphic 类型 |
| C6 | `src/components/chat/DashboardPreviewModal.tsx:9` | `DashboardRecord` 类型 |
| C7 | `src/components/chat/ChatSidebar.tsx:50` | `DashboardSummary` 类型 |
| C8 | `src/app/api/analyze/route.ts` 同 C1 | —— |

### 1.3 平台装配耦合

| # | 位置 | 内容 |
| --- | --- | --- |
| C9 | `src/lib/apps/workspaceAppsClientDev.ts` / `workspaceAppsInstallDev.ts` | dev 源码通道 analytics 映射（迁出时移除） |
| C10 | `package.json` 根依赖 | `@ginkgolab/app-analytics: workspace:*` |
| C11 | `scripts/published-packages.mjs` / `scripts/smoke-published.child.mjs`（analytics 大段断言）/ `scripts/verify-architecture.ts`（manual 脚本 import analytics prompt） | 平台发布清单与冒烟 |
| C12 | `src/lib/architecture-guards.test.ts` 守卫目标列表 | `packages/apps/app-analytics/src` |
| C13 | 测试 fixture | `bootstrap.test.ts`（analytics install 富化断言：getTools/buildSystemPrompt）、`capabilityNegotiator`、`ChatDashboard.test` mock、`src/test/mockSessionApi.ts`（/api/apps 返回 analytics/general/design 三应用） |
| C14 | `src/i18n/*` installPlaceholder 示例 | `@ginkgolab/app-design`（已过时，顺带换） |

### 1.4 非代码耦合（决策项）

| # | 事项 | 现状 |
| --- | --- | --- |
| C15 | `DEFAULT_APP_ID = "analytics"`（registry.ts） | getOrDefault 回落、artifactHost 回落、NEUTRAL_FALLBACK 语义锚点 |
| C16 | CLI 种子：`seeds/apps/` 预装 analytics tarball；`packages/ginkgo-cli/seeds/apps.json` 与 `manifest.json` 声明 | assemble-cli 从平台 workspace 打包种子（迁出后源不在平台仓） |
| C17 | 看板产物域宿主判定（artifactHost）：声明 `dashboardToolbar` 的应用 = 看板产物宿主，无声明回落 `DEFAULT_APP_ID` | 声明驱动，已解耦 ✓（无需改动） |

## 2. 解耦设计

### 2.1 C1：编排选项契约化（app-sdk 增两个字段）

`AppServerContract` 增补两个可选字段（与 `deliverable` 同模式——宿主零领域语义，文案/构造器全由应用供给）：

```ts
/** 无 API Key 降级流文案（可选；缺省由编排层供给中立文案） */
noApiKeyMessage?: string;
/**
 * 会话摘要提示词构造器（可选；缺省编排层通用摘要）。
 * 结构子集类型：app-sdk 零 ai 依赖，用最小结构（role/content）声明，
 * 与 llm 侧 LlmMessage 结构兼容（handler 已有结构化收窄先例）。
 */
summaryPromptBuilder?: (opts: {
  covered: Array<{ role: string; content: unknown }>;
  previousSummary?: string;
}) => string;
```

宿主 `analyze/route.ts` 改为**默认应用供给**（无 appId 分支，无静态导入）：

```ts
const defaultServer = resolveRuntimeServer(DEFAULT_APP_ID);
// ...createAnalyzeHandler({
//   noApiKeyMessage: defaultServer?.noApiKeyMessage,          // 缺省回落 llm 中立文案
//   summaryPromptBuilder: defaultServer?.summaryPromptBuilder, // 缺省回落通用摘要
//   ...
// })
```

语义：默认应用（现为 analytics，§4 后为 general）声明领域化的降级文案与摘要指导；
general 不声明 → 中立缺省。llm `contracts.ts` 的
`summaryPromptBuilder` 签名放宽为接受结构子集（或 handler 处一次结构收窄），
analytics 现有实现零改动（ModelMessage 结构满足 { role, content }）。

**验证**：llm handler.test 现有 noApiKey/摘要用例保持绿 + 新增「server 契约供给
noApiKeyMessage/summaryPromptBuilder」断言；analytics 包内 prompt/装配测试不动。

### 2.2 C2/C3/C4-C7：看板 isomorphic 域下沉 L2（`@ginkgolab/components/dashboard`）

看板 DSL 变换/捕获/快照的归属重新定界：这套代码操作的是 **```ginkgo 看板 DSL**，
而该 DSL 的渲染器（UiSpecRenderer）与组件库（analyticsLibrary）本就归
`@ginkgolab/components`——变换与捕获跟着渲染走，下沉为 components 的同构子出口：

```
@ginkgolab/components/dashboard            ← transforms / timeMacros / queryRows /
                                              dashboardSnapshot / dashboardTypes（纯函数，
                                              现状零 node/零 React）
@ginkgolab/components/dashboard-capture    ← dashboardCapture（依赖 react-lang 解析器 +
                                              analyticsLibrary，保持独立子出口避免
                                              server 路由链拉进 React 组件——原注释约束不变）
```

- **analytics 侧**：`src/isomorphic/*` 改为从 components 再导出（保持包内引用面
  `./isomorphic` 不变，dashboardStore/物化/重放零改动）；
- **宿主侧**：三处运行时 import 改 `@ginkgolab/components(/dashboard-capture)`；
  五处类型 import 改从 `@ginkgolab/components/dashboard` 取
  **canonical 看板产物类型**（`DashboardQuery` / `TransformSpec` / `DashboardSummary`
  / `DashboardRecord`——产物 REST 契约本就是平台级 `/api/apps/:id/dashboards` 面，
  类型升 L2 后 analytics server 的 dashboardStore 反向 import 自 L2，成为首个实现者）；
- `downloadDashboardSnapshot`（C3）随 dashboardSnapshot 下沉；
- **依赖方向核查**：components 自持 analyticsLibrary（自身包内）✓；analytics server
  import components（L3 → L2）✓ 单向；components 不新增对 app-* 的依赖 ✓。

**验证**：components 新增子出口单测（transforms/timeMacros/queryRows 测试随迁）；
宿主 MessageList/DashboardPreviewModal/useDashboards 测试零改动通过（import 路径等价替换）；
`grep -r "app-analytics" src/` 归零。

### 2.3 C15：`DEFAULT_APP_ID` 切 "general"

- 时机：**迁出同一批次**（先切默认值再迁 analytics，避免中间态默认应用缺席）；
- 连带核对：`getOrDefault` 回落、`NEUTRAL_FALLBACK_PACKAGE`（已是 general 语义）、
  `artifactHost` 回落（analytics 声明 dashboardToolbar 时仍正确指向 analytics）；
- `config/apps.json` / `defaultAppsConfig` 顺序：general 提首（目录顺序即侧栏顺序）。

### 2.4 C16：CLI 种子策略（**待拍板**）

| 方案 | 首启体验 | 成本 |
| --- | --- | --- |
| A（推荐）：analytics 保持种子，assemble 从 npm registry 取已发布 tarball（版本钉在 seeds/apps.json） | 数据分析开箱即用 | assemble-cli 增「npm 取物」一步（pluginTree 已有 npm 取物原语可复用）；analytics 必须先于 CLI 发布 |
| B：种子仅 general，analytics 改应用中心安装 | 首启极简 | 数据用户首启需手动装一次 |

推荐 A：analytics 是平台旗舰场景，首启体验值得多一步 assemble 复杂度；
pluginTree 的「npm 解析 → 取物 → 平台建树」原语直接复用（runtime 优先策略不变）。

### 2.5 平台退场清理（C9-C14，迁出后执行）

1. `workspaceAppsClientDev/InstallDev` 移除 analytics 映射（dev 通道归零，
   文件仅剩注释与 general/analytics？——不，analytics 也移除，dev 通道仅剩
   general？**不**：analytics 迁出后 dev 通道注册 general 单应用 + analytics 走
   plugins 安装版，与 design/ppt/video 同模式）；
2. 根 package.json 移除 workspace 依赖；`pnpm install`；
3. `published-packages.mjs` 移除 analytics（ginkgo-apps 自主发布）；
   `smoke-published.child.mjs` analytics 大段断言随包迁出（ginkgo-apps 仓自建
   smoke，参照 apps/video/scripts/verify-pack.mjs 模式）；
   `verify-architecture.ts` manual 脚本删除或改外仓；
4. 架构守卫目标列表移除 analytics；
5. 测试 fixture 降级：`bootstrap.test`（analytics install 富化断言 → general 或
   移除该断言段）、`mockSessionApi.ts` /api/apps mock（analytics 条目保留——
   服务端可安装 analytics，语义不变）、`ChatDashboard.test` mock 核对；
6. dev 存储根 plugins 换装 analytics tarball（先清旧目录再解包，同 design 模式）；
7. `src/i18n/*` installPlaceholder 示例更新（C14）；
8. `config/apps.json` analytics 条目保留（seeded:true 方案 A 不变）。

## 3. ginkgo-apps 迁入步骤（analytics 包）

1. `cp -R packages/apps/app-analytics → ginkgo-apps/apps/analytics`（剥离
   node_modules/dist/tsbuildinfo）；`data/`（hyperframes-home 同款运行时目录）
   核对是否有空目录残留；
2. **deps 镜像 npm 已发布形态**（`npm view @ginkgolab/app-analytics@0.3.0
   dependencies` 为准）——重数据应用闭包较重（pg / mysql2 /
   @duckdb/node-api / @clickhouse/client / exceljs / recharts / @openuidev/* +
   ai@5），`@ginkgolab/*` 与 zod 内联转 devDeps；**datasources 需保持运行时
   依赖**（createDatasourceManager 直连驱动经其 adapters 解析——对照
   `scripts/lib/app-runtime-deps.mjs` 的产物倒推口径逐包核对）；
3. tsup 改 app-build 预设（serverInstallBuild 多入口：install/server/
   manifestMeta/definition + client-runtime IIFE——analytics 已是双通道形态，
   预期零契约适配）；真实 exports 指向 dist；
4. `src/isomorphic/*` 切换为 components/dashboard 再导出（§2.2）；
   `noApiKeyMessage` / `summaryPromptBuilder` 挂上 install 定义 server 契约（§2.1）；
5. `engines.platform` / `clientAbi` / `manifest.package` 核对（analytics 已齐）；
6. 构建（hoisted 布局 + vendor overrides 已就绪）→ 全量测试 → npm pack →
   tarball 依赖集合与 npm 发布形态比对 → git 提交；
7. **ginkgo-apps 仓补 analytics 的包级 verify-pack**（video 同款
   scripts/verify-pack.mjs 模式）。

## 4. 实施顺序与批次

| 批次 | 内容 | 依赖 |
| --- | --- | --- |
| B1 | §2.1 sdk 契约字段 + analyze route 去静态导入（行为等价，analytics 仍在平台仓） | 无 |
| B2 | §2.2 isomorphic 下沉 components（analytics 切换再导出 + 宿主三处运行时/五处类型 import 改路径） | 无（可与 B1 并行） |
| B3 | §2.3 DEFAULT_APP_ID 切 general + §2.5.8 i18n 示例 + 目录顺序 | B1/B2 合入后 |
| B4 | ginkgo-apps 迁入 analytics（§3）+ analytics 改走 plugins 安装版 | B1-B3 + 平台仓发布新版平台包（或沿用 vendor overrides） |
| B5 | §2.5 平台退场清理 + 种子方案 A 的 assemble npm 取物 + 全量门禁 | B4 |

每批次独立门禁（lint/typecheck/test/build），B1/B2 合入后跑一次全量
（analytics 尚在平台仓，行为必须等价——这是解耦正确性的黄金验证点）。

## 5. 风险与已知边界

| 风险 | 缓解 |
| --- | --- |
| summaryPromptBuilder 结构类型放宽后 llm 侧类型收窄漂移 | handler 现有结构化收窄保持；llm 测试锁行为 |
| components/dashboard 下沉后 analytics server bundle 拉入 components（体积/副作用） | components 本就 isomorphic（analytics server 现依赖 chart-spec/components 同级先例）；构建后核对 server bundle 无 React 组件树（dashboardCapture 独立子出口的约束保持） |
| analytics 安装闭包重（四大 DB 驱动） | 与平台发布形态一致（非新增成本）；pluginTree runtime 优先策略照常 |
| DEFAULT_APP_ID 切 general 后存量 analytics 会话的回落语义 | getOrDefault 仅在目标应用停用时回落——analytics 已安装启用则不受影响；未安装且历史 activeAppId=analytics → 落 general，属预期（应用中心可装回） |
| 种子方案 A 依赖 npm 取物的网络可用性 | assemble 失败显式报错（种子缺失首启自愈路径已有 D1 兜底重装） |

## 6. 待拍板

1. 种子策略 A/B（推荐 A：analytics 保持种子，assemble 增 npm 取物）；
2. isomorphic 下沉目标：`@ginkgolab/components/dashboard` 子出口（推荐）vs 新建
   L2 `@ginkgolab/dashboard-kit` 包（多一包成本，仅当组件包不愿承载时选）；
3. B4 依赖策略：analytics 迁入 ginkgo-apps 时 datasources/components 等 L2 用
   vendor overrides（与 ppt/video 同款过渡）还是等平台发版后走 registry。

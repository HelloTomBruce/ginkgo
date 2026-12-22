# Grid 布局原语 P1 方案（看板构图去模板化·基座侧）

> 来源：ginkgo-apps 仓提案 `tasks/proposal-grid-layout.md`（v1）+ 基座评审结论（本文 §2）。
> 提案原件与评审镜像维护于 ginkgo-apps 仓；**本文件为权威方案**（基座 P1 实施与后续演进以本文为准）。
> 状态：已评审采纳（2026-12-21），待实施。提案方：analytics（首个消费方）。

## 1. 背景与动机（事故复盘结论）

### 1.1 事故与机理

追问轮（「换一个维度」）生成的 MonitoringLayout 看板在 400px 画布侧栏渲染错乱
（dash_93b39bb9，repro 可复现）。机理链：

- MonitoringLayout 内容区：`grid-cols-2 md:grid-cols-4 @sm:grid-cols-2 @md:grid-cols-4 min-w-0`；
- Tailwind 内建容器断点 `@sm` = 24rem = **384px** → 400px 侧栏触发 `@sm:grid-cols-2`
  → 两列各 ~190px → 7 列 DataTable 在 grid 子项（默认 `min-width:auto`）内溢出；
- 基座已做过一轮模板级 CQ 加固（Monitoring 已含 CQ 降级与容器级 `min-w-0`）仍漏
  ——**容器查询只看容器不看内容**，「模板作者预见所有容器宽度」的范式缺陷是
  架构性的，与个别模板作者无关。

### 1.2 目标与非目标

**目标**：构图正确性从「模板作者预见一切」转移到「**布局原语确定性兜底**」——
组件声明最小占用（min footprint），Grid 原语保证任何容器宽度下渲染不破版，
LLM 组合出错也被优雅吸收（降级 + 校验教学双保险）。

**非目标**：

- 不退役语义预设糖——模板承载构图知识（「周期复盘/深钻/监控」的信息架构）与
  token 效率，见 §6 终态（双入口长期共存）；
- 不覆盖 ppt/PPTX（固定画布无响应式问题）；
- 不改变数据链路（dashboardCapture 按声明式 element 树通用遍历，已核验兼容）。

## 2. 基座评审结论（对提案的修正）

### 2.1 证据表修订（替换提案 §1.2）

提案的对比表描述的是**事故时点/旧代码**。当前基座代码现状：Monitoring 与
Report 内容区起步**相同**（cols-2 + @sm/@md CQ 降级 + 容器级 min-w-0）；两模板
唯一差异是 Report detail 区有 `[&>*]:min-w-0` 子项防护、Monitoring anomalies 区
缺失。根因表述修订为：①子项级防护缺口；②CQ 断点（384px）与内容最小宽度无关联
——基座已 CQ 加固一轮仍漏，直接证明范式缺陷。

### 2.2 Required 修正：模型归一（复用 DashboardSpec 2.0 既有 Grid）

`chart-spec/dashboardSpec.ts` 已有与提案同构的 Grid 数据模型，且 components 内
无消费方（数据层先行、渲染未落地）：

| 提案节点 | DashboardSpec 2.0 既有 | 差距 |
| --- | --- | --- |
| `Grid(cols: 12, gap)` | `DashboardLayoutSchema { columns ≤24 默认 12, gap, rows }` | 无 |
| `Row` | `LayoutRowSchema { id, widgets }` | 无 |
| `Col(span: 1..cols)` | `LayoutGridItemSchema { id, colSpan 1..12, rowSpan? }` | 无 |
| min footprint 注册表 / 降级渲染器 / layoutWarnings | 不存在 | **真缺口** |

**P1 不新增 Grid/Row/Col 节点**（否则与 DashboardLayout 形成两套 Grid 事实来源，
违反契约唯一事实来源铁律）；真缺口三件在 components 落地（§3）。提案 §2/§3
示例 DSL 由提案方改写为 DashboardLayout 表达。

### 2.3 其他评审修正与确认

- 模板数量修正：基座实际 7 文件 / 10 导出（非「13 个模板」）；
- 快照矩阵基建更正：playwright-core 已随 dsh-browser 在 HEAVY_DEP 链上，
  L1 直接复用，无「引入决策」；
- capture 通用遍历主张 ✅ 核验成立；
- min footprint 落点 ✅（serverLibrary 元数据导出 + `props/layout.ts` 单源模式）。

## 3. P1 实施方案（基座侧）

### 3.1 chart-spec（模型增补）

- `DashboardLayoutSchema` 增可选降级声明位（如需）：`minFootprintRef` 引用
  组件注册表键；**不新增 Grid/Row/Col 节点**；
- 既有 `colSpan 1..12` 语义保留（意图宽度）。

### 3.2 components（真缺口三件）

1. **Grid 降级渲染器**（消费 `DashboardLayout`，客户端组件）：
   - 降级规则五条 + 第 0 步（§4），确定性顺序执行；
   - 容器宽度测量：ResizeObserver，首帧按 minPx 保守假设渲染、测量后校正
     （一帧 shift，可接受）；
   - **v1 禁止嵌套 Grid**（`Col.child` 内不再出现 Grid——隐性 bug 防线，v2 评估
     一层嵌套按独立容器降级）；
   - 流式容错：围栏流式期间 row 未闭合/字段缺失按既有容错三道防线降级；
   - 一律语义 token（gap 映射 `theme.css` spacing token），禁任意值；
2. **`componentMinFootprint` 注册表**（serverLibrary 元数据导出 + 单源文件）：
   - 静态 `minPx`（组件作者声明）+ 动态 derive（如 DataTable
     `max(320, columns*90)`）——**derive 统一在注册表管理**，组件内只留默认
     值常量；未标定组件默认 `minPx: 240`；
   - 三轨优先级：minPx（或动态推导）> `colSpan`（意图让位于正确性）；
   - **归属注记（v2 归账）**：本件与降级渲染器随 §6.1 迁 analytics
     （P2 窗口整体搬移）；
3. **layoutWarnings 校验**（编译/校验面，serverLibrary schema 同步）：
   - `[{ statementId, reason, suggestion }]`，例：`DataTable(7 列) min 480px >
   当前 span 3 预估 300px → 建议 span 12 或拆分列`；渲染期兜底 + 校验期教学。

### 3.3 双面纪律与文档

- serverLibrary schema 面与浏览器渲染面同步认 Grid（出口分层，layering-guard 盯防）；
- `docGenerator` / `componentDemos` 自动覆盖 Grid 的 Prompt 文档与 demos 测试
  （props/layout.ts 单源模式沿用）；
- `docs/ui-spec-rendering-spec.md` 增 Grid 章（渲染规范唯一事实来源）。

### 3.4 测试

- 降级规则矩阵单测：五规则 × 边界（可用列收缩/min 侵犯/span 溢出/连锁降级/
  minPxOverride 逃逸上限）；
- 渲染快照：复用 HEAVY_DEP 链上的 playwright-core——每布局 × 3 容器宽度 × 主题
  （L1 矩阵，与提案方交付的夹具集对齐）；
- dash_93b39bb9 repro 回归用例（提案方交付）。

## 4. 开放问题拍板（提案 §7，基座结论）

| # | 拍板 |
| --- | --- |
| 1 Row 等高 | 默认 `align-items: stretch`；Row 级覆写留 v2 |
| 2 gap | **主题化**：sm/md/lg 映射 theme.css spacing token |
| 3 derive 位置 | 注册表统一管理（单文件可审计）；组件内只留默认值常量 |
| 4 PPTX | deferred；触发条件 = ppt 出现多卡片响应式排版需求 |
| 5 模板退役 | 遥测驱动（使用率≈0 连续两季度）；P3 默认不排期 |

## 5. 排期与验收

- **估 3–5 天**（模型归一改动小；渲染器/注册表/校验/文档为主）；
- 验收清单：
  - [ ] 降级规则矩阵单测全绿；
  - [ ] L1 快照矩阵跑通（提案方夹具集 + dash_93b39bb9 repro 回归）；
  - [ ] serverLibrary schema 导出 + layering/主题/文档守卫全绿；
  - [ ] `ui-spec-rendering-spec.md` Grid 章落地；
- P2（analytics prompt 切换为默认构图工具）随基座 P1 交付开启，由提案方执行；
  **P2 窗口绑定 §6 归账迁移**（components analytics 半壁 + chart-spec 归属 +
  收藏库 hook/UI——analytics 本就要发版，一次窗口承载，避免两次大改版）；
  遥测观测 Grid 采用率与 layoutWarnings 收敛。

## 6. 归属定稿（v2 归账）与模板终态

> 定稿依据：「components 提供给所有应用；应用自己用的自己维护」归属原则 +
> 仓内消费面审计（2026-12-21）。本节为 v2 归账**定稿**，取代评审过程中
> 「chart-spec 留 base 作三方解耦契约」的过渡立场（渲染方本身也是 analytics 域，
> 三方解耦模型坍缩为两方）。

### 6.1 归账总表（v2 修订：收藏库编排/客户端/UI 留守 base）

| 归属 | 内容 | 依据 |
| --- | --- | --- |
| **迁 analytics**（ginkgo-apps） | `chart-spec` 整包（ChartSpec / DashboardSpec / JSON Patch 引擎）；components 的 analytics 半壁：charts / data / metrics / insight / timeline / interaction / layout / props（六件 schema 单源）/ spec（DashboardSpecRenderer + gridLayout P1 产物）/ dashboard 的 capture·queryRows·transforms·timeMacros·snapshot；analyticsLibrary + serverLibrary 聚合出口 | 唯一运行时消费者 = analytics（渲染库与数据捕获层）；「应用自己用的自己维护」 |
| **留 base**（机制面 + 宿主组合层） | components 的 `ui/*` 原语、`tools/*`、UiSpecRenderer（library 必传）、ErrorBoundary/DSL 校验器；**dashboard-library hook + useDashboards + DashboardRecord/DashboardSummary 类型 + useDashboardActions 交互编排 + 收藏库 UI（toolbar 按钮 / 侧栏 tab / 预览弹窗）** | `useDashboardActions` 是**宿主会话编排的组合层**（切会话/停流/append/画布钉选/toast 深度耦合宿主引擎，analytics 声明组件拿不到这些宿主内部）；收藏库 REST 的客户端随消费方（同 sessionApi 先例） |
| **不动** | `chart-spec` 的 npm 包名与外仓消费方式（迁移对外零感知）；`dashboardToolbar` 能力声明的过渡语义 | 兼容 |

宿主基座对 `chart-spec` **零运行时依赖**（审计实测：src/ 仅守卫测试引用其名），
迁移无基座反向依赖障碍。

> **修正记录（2026-12-21）**：v2 归账初版曾把「dashboard-library hook + 收藏库
> UI」列入迁 analytics——深读 `useDashboardActions`（373 行）后撤回：它是宿主
> 会话编排的组合层（原会话切换/停流/append 时序/画布状态/数据源选择延续），
> 不是可迁移的应用域 UI。连带撤回 §6.3 的 toolbar/tab 组件注入演进（迁移不再
> 需要该机制）。

### 6.2 两个已知解耦点（hook 留守后，迁移时按此切分）

charts/ 与 transforms.ts 整体迁 analytics 时，dashboard-library hook（留守）的
两处跨域引用需切分：

1. `charts/chartServices.setPreviewQueryUrl`（活看板预览 URL = 机制面）→
   **留守 base**（charts/ 其余迁 analytics，此文件单文件留存或移入 dashboard/）；
2. `transforms.ts` 的 `TransformSpec` 类型引用 → 类型定义抽到留守侧
   （dashboardTypes 或独立契约文件），transforms 实现迁 analytics。

### 6.3 dashboardToolbar 契约演进（v2，已撤回——终态经通用槽位实现，见 §6.6）

- 过渡：booleans 能力声明（title/pin/favorite/exportPdf）保留，宿主按声明渲染
  工具条/收藏 tab（吃 analytics 注入的收藏库客户端）；
- v2：analytics 可改声明**自定义 toolbar / dashboards tab 组件**
  （messageExtensions 同构模式），booleans 降级为兼容；挂载槽位（消息块工具条槽、
  侧栏 tab 槽、预览弹窗槽）永远归 base。

### 6.4 模板终态（双入口长期共存）

```text
LLM 围栏 DSL（双入口）
  ├─ 语义预设糖：ReportLayout(anomalies:[...]) …（构图知识载体，token 高效）
  └─ 自由构图：Grid/DashboardLayout 原语（非标准组合形态）
        ↓ 编译（语义区域 → span 映射表，落 props/layout.ts 同源模式）
DashboardLayout 唯一渲染事实（随迁 analytics）
        ↓ 降级渲染器 + min footprint（minPx > colSpan）
任何容器宽度不破版
```

- P3（模板糖化）为**必要终态**（与退役二选一；原地保留模板组件不可选——硬编码
  响应式即永续缺陷面）：模板退化为命名 Grid 预设，语义区域 DSL 保留为糖，
  模板组件文件退役；
- 退役判据：糖 vs 原生 Grid 首代警告率/返工率遥测对比（季度复盘），逐模板独立
  判定；Root（自由平铺容器）永远保留；
- prompt 指南话术（P2）：「常规场景用精选预设（模板糖），非标准组合用 Grid
  自由构图」。

### 6.5 P1 产物归宿注记

spec/gridLayout（降级计算 + footprint 注册表 + layoutWarnings）与
DashboardSpecRenderer 升级**随 §6.1 迁 analytics**（P2 窗口整体搬移，文件级
move + analytics 内 import 调整；纯计算件无 base 特有依赖，搬迁成本低）。
P1 在 base 完成的验证与降级矩阵测试随迁后重跑即绿。

### 6.6 Slice 3 终态（2026-12-22 实施定稿）：通用槽位落地 + 基座零看板语义

> 用户裁决（2026-12-21/22）：钉选机制去掉、重新分析去掉、**整个工具条
> （UI + 数据）迁 analytics**；「基座里的功能、扩展要通用，不能体现
> Dashboard 这种和 analytics 强关联的语义」。本节为 Slice 3 实施定稿，
> 覆盖 §6.1 中「收藏库 UI 留守 base」一行与 §6.3 的演进选项。

**契约层（base app-sdk）**
- 删除：`dashboardToolbar` / `dashboardToolbarTitle` / `AppCanvasData` /
  `workspaceView`（宿主内置看板外壳、画布钉选、canvas-only 视图随之移除）；
- 改名：`dashboardLibrary` → **`uiSpecLibrary`**（语义不变：应用自持 UiSpec 组件库）；
- 新增（领域中立通用槽位）：`MessageBlockExtension`
  （`MessageBlockExtensionProps`：kind/language/raw/messageId/sessionId/
  isStreaming/request/notify/onPrint/precedingPrompt/activeSources/toolCalls）
  与 `AppSidebarTabProps.request/notify`（宿主签发鉴权请求与 toast）；
- 宿主运行时桥（`__GINKGO_RUNTIME__`）补 `createParser`（可选暴露，旧宿主
  undefined——插件侧活看板捕获经它解析围栏 DSL，与渲染器同源）。

**宿主层（base src）**：ChatDashboard/ChatSidebar/MessageList 去看板专属模块
（删 `useDashboardActions`/`useDashboards`/`DashboardPreviewModal`/`artifactHost`
及 54 条 dashboard i18n 词条）；侧栏仅保留 `presets` 内置面板，`dashboards`
等 key 一律由应用 `sidebarTabs[].Component` 自治渲染。

**components**：机制件**修正回迁留守**——`createServerLibrary`/`serverRoot`/
文档生成器（`renderComponentKitDocumentation`/`extractPropsSignature`，guides
由调用方传入）归 `components/server`（ppt 同样消费；Slice 1 全量迁 analytics
曾破坏 ppt 的 server-kit 依赖）。analytics 只保留域组件 schema 与缺省指引文案
（`dashboard-lib/serverLibrary.ts` + `DEFAULT_COMPONENT_PROMPT_GUIDES`）。

**analytics（ginkgo-apps）**：工具条 = `DashboardBlockExtension`
（MessageBlockExtension 实现：收藏〔含活看板捕获〕/ 导出 PDF）；侧栏收藏面板 =
`DashboardsTab`（列表/导入/预览/重命名/删除/模板互转/用模板新建）+ 预览弹窗
`DashboardPreviewDialog`（PlainDialog，零 Radix）；`useDashboardLibrary` 支持
宿主 `request` 注入。文案走插件自持字典 + `__GINKGO_RUNTIME__.useT`（i18n §4.3）。
钉选 / 重新分析未迁移（用户裁决移除）。

**ppt / video / design**：最小契约迁移（`uiSpecLibrary` 改名、删
`workspaceView`/`dashboardToolbar` 声明与对应回归锁测试改为「不回潮」断言）。

**chart-spec 退役（2026-12-22 用户裁决）**：base `packages/ginkgo-chart-spec`
整包删除——权威副本 = 外仓 `ginkgo-apps/packages/chart-spec`（Slice 1 起逐字节
一致的 workspace 私有包，analytics 自持消费；analytics 发布版将 ChartSpec 内联，
npm 旧版本仍可安装但停止更新）。base 侧发布清单/CLI 镜像/守卫/文档引用全部摘除；
`cap.chart_spec` 平台能力（宿主侧 spec 物化）不受影响。§6.1「不动」行的
「npm 包名与外仓消费方式」过渡语义至此终结。

## 7. 演进项（v2+，不阻塞 P1）

- 自动流式 packing（Grafana 式，替代显式 Row）；
- 一层嵌套 Grid（内层按独立容器降级）；
- Col 级 `minPxOverride` 之外的意图表达（如 `preferred` 区间）；
- 遥测看板：Grid 采用率 / layoutWarnings 收敛率 / 糖 vs Grid 生成质量对比。

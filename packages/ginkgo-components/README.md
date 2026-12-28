# @ginkgolab/components

平台级组件库，三个职责面：**UiSpec 渲染**（展示组件/分析布局模板/容错基础设施，经 `createLibrary` 导出 `analyticsLibrary`，供应用端及大模型流式渲染器消费）、**UI 原语**（`./ui/*` ——宿主与应用包统一消费的通用组件，含 Radix compound 形态与自绘形态）、**主题 token**（`theme.css` 纯 CSS token，全平台唯一颜色事实来源）。

## 出口分层（强约束，layering-guard 测试固化）

| 出口 | 性质 | 允许的消费方 |
|---|---|---|
| `./`（根入口）及 `./ui/*` 等子出口 | `"use client"` 渲染面 | 客户端组件树 |
| `./server`（`src/server.ts`） | isomorphic 纯 zod/lang-core 面（无 `"use client"`，RSC 安全）：serverLibrary（组件 kit schema/文档）、DSL 解析/序列化、语法守卫 | 服务端代码（看板刷新/模板重绑定/应用 prompt 装配） |

- **带 `"use client"` 的模块禁止 import `./server` 出口内任何标识**——反向依赖会让
  isomorphic 面被拖进客户端 bundle，`src/layering-guard.test.ts` 会失败；
- 服务端代码禁止经根入口导入（根入口在 RSC 上下文会退化为客户端引用）。

## 包定位

- **纯展示与渲染层**：本包是「看板长什么样」的唯一渲染实现，涵盖展示组件、布局模板与容错兜底；不承担数据源取数与 SQL 执行职责（由数据层及服务端物化链路完成）。
- **解耦设计**：组件不直接依赖应用层全局状态（如 Toast、路由、鉴权 Session 等）。当需要触发应用层行为时，统一通过 action 流（如 `@openuidev/react-lang` 的 `useTriggerAction`）向上派发，保持高内聚与可测试性。
- **与兄弟包的依赖关系**：
  - ChartSpec / DashboardSpec 2.0 规范（v2 归账迁出 base：现随 analytics 自持于外仓 `ginkgo-apps/packages/chart-spec`，本包零依赖）；
  - 支撑 `@ginkgolab/llm`：本包组件规范与布局能力对应 LLM 侧的组件定义（`serverLibrary`）与 Prompt 知识库；
  - 依赖 `@openuidev/react-lang`：提供 `defineComponent`、`createLibrary`、`Renderer` 等解析与渲染底座。

---

## 核心架构

展示组件体系采用**分层定义 + 故障隔离 + 声明式渲染**的三层设计：

```
+------------------------------------------------------------------------+
|                          analyticsLibrary                              |
|          (统一注册表: 聚合全部布局模板、指标、图表、表格、洞察等组件)            |
+------------------------------------+-----------------------------------+
                                     |
    +--------------------------------+--------------------------------+
    |                                                                 |
    v                                                                 v
+-----------------------+                                   +-----------------------+
|  组件定义 (UiSpec Def) |                                   | 声明式看板 (Spec)      |
|  - defineComponent    |                                   | - DashboardSpecRenderer|
|  - 宽松 Props Schema   |                                   | - 栅格系统 (Grid/Rows) |
|  - 运行时类型收敛与清洗 |                                   | - QueryBinding 绑定   |
+-----------+-----------+                                   +-----------+-----------+
            |                                                           |
            v                                                           v
+-----------------------+                                   +-----------------------+
|    纯 React 组件       |                                   |  SpecChart / Registry |
|  - 独立可用 (无 DSL)   |                                   |  - 换图不换数据       |
|  - 语义 Token 样式驱动|                                   |  - Recharts 图表分发  |
+-----------------------+                                   +-----------------------+
```

### 1. 三层组件构造模式
每个展示组件均由两个同源实体构成：
- **纯 React 组件**：可脱离 UiSpec DSL 直接作为普通 UI 组件在前端引入并使用；
- **UiSpec 定义（`defineComponent`）**：定义组件元数据、描述文本、对 LLM 容错的 Props Schema，以及负责将不可预期的模型输出安全转换为强类型 React Props 的收敛函数；
- **聚合出口**：按分类归集全部组件定义，生成用于解析 UiSpec DSL 的渲染库实例与组件目录。

**props 的单一事实来源**：每个组件的 props / description 抽在 `src/props/<域>.ts`
（React 面与 Schema 面共用同一份定义，引用相等而非同构复制）。改字段只需改一处，
Prompt 组件文档、AST 校验与浏览器渲染同时跟随；`src/props/consistency.test.ts`
用引用相等断言守护，防止再次漂移（历史上 `DataTable.pageSize` 只在 React 面存在过）。

### 2. 细粒度单组件故障隔离（ErrorBoundary）
每个组件定义统一由安全外层包裹。当单一组件因非法数据结构或解析异常触发错误时，就地降级为告警占位卡，绝不击穿整个看板。结合内容签名变化触发自动复位，流式输出过程中因中间半成品语法错误导致的异常，会在完整 Token 到达时自愈。

### 3. 安全插槽机制（layoutZone）
针对复合布局模板，采用安全区块解析器处理各个命名插槽（Zone）。插槽负责严格判空、安全执行子组件 AST 的物化转换，并捕获单个 Zone 的解析异常进行局部降级，防止由于局部参数缺失导致整页白屏。

### 4. 声明式看板渲染器（DashboardSpecRenderer）
针对 DashboardSpec 2.0 打造的状态树物化容器。接收声明式规范与外部数据字典，按照行与网格配置将各部件分派到对应展示组件，支持在无需全量重载的情况下通过 JSON Patch 进行增量刷新与部件微调。

---

## 共享 UI 原语（ui/）

`src/ui/*`（经包导出 `@ginkgolab/components/ui/<name>`）：平台级 shadcn 风格基础
原语（原宿主 `src/components/ui/*` 已**全部**下沉至此，宿主不再保留 ui 目录）。
宿主与应用包一律直连包出口消费。

**维护规则**：后续新增的**可复用 UI 组件统一在本包维护**——组件实现、测试
（`src/ui/*.test.tsx`）与出口三件套（`exports` / `publishConfig.exports` /
tsup `entry`）同步登记；宿主与应用包不得自持拷贝、不得绕过包另起炉灶。

| 原语 | 说明 |
| --- | --- |
| `button` / `copy-button` / `dialog` / `tooltip` / `hover-tooltip` | 交互基础件 |
| `checkbox` / `radio-group` / `slider` / `collapsible` / `skeleton` | 表单与展示件 |
| `hint` | 图标等无文字元素的悬浮提示封装（title 替代），基于 `tooltip` |
| `select` / `tabs` | **自绘实现**（零 Radix/Portal，in-place 渲染）——插件 IIFE 安全 |
| `select-radix` / `tabs-radix` | **Radix compound 形态**（Portal/完整 react-dom 上下文）——仅限宿主等非 IIFE 场景，支持 Group/popper 定位、line variant、垂直取向等富能力 |
| `dialog-plain` | **零 Radix 依赖模态**（react-dom portal）——插件 IIFE 安全的弹层：Escape/点击遮罩/焦点陷阱/初始焦点/body 滚动锁/焦点归还内置，scrim 默认 `bg-black/25` 与 Radix 版一致；宿主环境优先用 `dialog`（Radix 版） |

两套 select/tabs 按运行环境取舍：插件 IIFE 用自绘版，宿主富交互用 `-radix` 版；
不要在 IIFE 环境引用 `-radix` 版（会因 Portal 机制崩溃）。模态弹层同理：
插件插槽用 `dialog-plain`，宿主用 `dialog`。

### 与 Radix overlay 的组合契约（重要）

自绘弹层类原语（面板响应 Escape 关闭的）必须经 `src/ui/overlayDismiss.ts`
的 `attachOverlayEsc` 挂 Escape 监听——它把监听放在 **window 捕获层**，早于
Radix DismissableLayer 的 document 捕获层，保证嵌入 Dialog/Popover 等外层
overlay 时「只关自己、不连坐宿主」。禁止直接在 document 冒泡层挂 Escape
（捕获层先执行，冒泡层补 preventDefault/stopPropagation 都来不及）。
回归防护：`select.test.tsx` 的「嵌入外层 Radix Dialog 时 Escape 只关自己」用例。

## 领域中立渲染原语（primitives/）

> UiSpec 渲染的完整架构与设计规范见
> [docs/ui-spec-rendering-spec.md](../../docs/ui-spec-rendering-spec.md)。

`src/primitives/` 放**不属于任何应用组件库**的通用渲染原语。它们不进
`CATALOG_GROUPS`（不构成 analyticsLibrary 的一部分），而是供具体应用 import 后
注册进**自持**的组件库——目录语义即声明：这里是原语，不是开箱组件。

| 原语 | 用途 | 消费方 |
| --- | --- | --- |
| `SlideThumbnails` | 把「画布尺寸 + 设计 token（字阶表/调色板）+ 绝对定位元素数组」渲成一排缩略画布 | app-ppt（版式预览） |

原语按**双面**组织（`slideThumbnailsProps.ts` 共享 props，React 面与 Schema 面各取所需）：

| 文件 | 依赖 | 用途 |
| --- | --- | --- |
| `primitives/slideThumbnailsProps.ts` | 仅 zod | props / 名称 / 描述的**单一事实来源** |
| `primitives/SlideThumbnails.tsx` | react-lang + JSX | React 面（浏览器渲染） |
| `primitives/slideThumbnailsServer.ts` | lang-core（无 React） | Schema 面（Prompt 文档 / AST 校验） |

Schema 面经 `@ginkgolab/components/server` 导出（连同 `createServerLibrary` /
`serverRoot` 等），应用组装自己的 `xxxServerLibrary` 即可获得自动跟随的
Prompt 组件文档。

设计约束（新增原语时请遵守）：

- **零领域语义**：原语只做 token 查表渲染，不能内置任何应用 schema 概念；
- **token 由调用方注入**：`typeScale` / `palette` 是 props，不是内置常量——应用的
  设计语言差异留在应用侧（如 app-ppt 从 `STYLE_PROFILES` 动态生成参数表）；
- **必须有兜底**：应用注入不全时不能产出非法样式（`SlideThumbnails` 用
  `FALLBACK_PALETTE` + `colorOf()` 保证任何缺 key 都能落到合法色值）；
- **复杂 props 自行容错解析**：`parseArrayProp` 只收对象数组，嵌套数组（如
  `slides: Element[][]`）需要 `filter(Array.isArray)` 单独处理。

原语经子路径导出（如 `@ginkgolab/components/primitives/SlideThumbnails`），
应用在自己的 `createLibrary()` 里注册。

## 核心功能

### 1. 分析布局模板
针对典型报表与信息聚合场景提供即开即用的高阶布局模板：
- **综合报表（ReportLayout）**：页头 + 全局控制栏 + 顶部统计卡横排网格 + 双列图表区 + 全宽明细表格 + 结论区，适用于周期性数据复盘。
- **焦点深钻（FocusLayout）**：核心主图区（占 2/3 宽）+ 侧边紧凑信息栏（占 1/3 宽）+ 底部明细，针对单一数据主题的下钻排查。
- **双栏对比（ComparisonLayout）**：带对比对象标签的左右分栏面板（A/B 测试或两实体对比）+ 底部裁决结论区。
- **监控巡检（MonitoringLayout）**：系统健康状态标识（正常/警告/严重）+ 状态横幅 + 异动指标网格 + 异常明细列表 + 应急行动处置区。
- **留存队列（CohortRetentionLayout）**：留存核心指标 + 队列留存热力矩阵 + 衰减趋势曲线 + 留存归因分析。

### 2. 图表与可视化体系
- **统计图表系列**：基于 Recharts 封装，涵盖折线图、面积图、柱状图、双 Y 轴复合图（ComboChart）、漏斗图（FunnelChart）、雷达图（RadarChart）与热力图（ContributionHeatmap）。
- **语义图表契约（SpecChart）**：接收维度、指标、过滤器声明，由注册表动态路由至真实图表渲染器，支持“换图不换数据”。
- **双 Y 轴刻度对齐算法**：内置刻度优化算法，确保左轴与右轴在不同极值区间下刻度线数量保持一致，网格线严格对齐。

### 3. 指标、明细与洞察呈现
- **核心指标卡（MetricCard / GaugeProgress）**：支持环比/同比趋势呈现、目标完成度仪表盘、状态色点与紧凑栅格布局。
- **明细与排行榜（DataTable / RankingList）**：支持结构化数据表格展示、字段语义格式化、指标条形图内嵌与 CSV 安全导出。
- **结论与行动卡（InsightBox / ActionPlanCard / ActivityTimeline）**：结构化展示分析结论、后续建议、责任人分派与阶段时间线。

### 4. 交互控件与筛选总线
- **控制与筛选组件（AnalyticsFilterBar）**：提供时间范围、维度下拉单选与多选交互控件。
- **事件与行动按钮（ActionButton / ReactiveSimulator）**：支持指标参数微调与预测模拟，通过事件流与宿主环境通信。

---

## 业务逻辑与流转机制

### 1. 宽进严出的双层校验策略
- **流式半成品容错**：在组件库侧，由于 LLM 采用逐 Token 流式输出，中间态常伴随截断的 JSON、非标准数组或非强类型数据。因此渲染侧采用宽松 Schema 接收，并在组件内部使用收敛函数统一清洗（如安全解析字符串化数组、枚举白名单校验、数值兜底）。
- **服务端强 Schema 约束**：真正的强类型约束部署在 `@ginkgolab/llm` 端，用于指导大模型生成标准结构。此策略既保障了模型推理规范，又避免了流式渲染在接收过程中高频抛错。

### 2. 筛选联动总线（FilterBus）
- **发布-订阅模型**：通过全局或作用域总线解耦筛选栏与展示图表。`AnalyticsFilterBar` 产生交互时广播筛选变更事件；`SpecChart`、`AnalyticsChart` 及 `DataTable` 订阅该事件并在内部对当前数据进行动态过滤切片，或触发重物化流程。
- **作用域隔离（ScopeProvider）**：支持为不同看板容器划分独立作用域，防止同一页面内多块看板之间的筛选条件交叉串扰。

### 3. 设计系统与主题 Token 映射
- **零硬编码色板类**：组件禁止硬编码任何固定颜色类名（如 `bg-blue-500`），必须使用语义化 Token（如 `bg-card`、`text-foreground-subtle`、`bg-info-soft`）。
- **动态图表颜色**：图表调色板全部基于 CSS 变量引用（`var(--chart-1..6)`），由客户端根据当前系统色彩模式（亮色/暗色）自动计算并渲染至 SVG，无需 SSR 端额外转换。
- **阈值条件着色**：根据指标值与预设阈值的关系，自动匹配对应的语义色状态（成功/警告/危险/信息）。

### 4. 数据导出安全与规范
- 明细导出严格遵循 RFC 4180 标准进行 CSV 字段转义与换行包装，同时内置针对公式注入（Formula Injection）的前缀转义防护，防止生成的表格在办公软件打开时触发恶意脚本。

---

## 扩展指南

- **新增展示组件**：
  1. 编写独立纯 React 组件与对应的 `defineComponent` 包装；
  2. 使用安全外层包裹以确保故障隔离，Props Schema 保持容错收敛风格；
  3. 在包入口的分类注册表中登记，组件库清单与实况预览目录将自动同步；
  4. 同步更新 `@ginkgolab/llm` 服务端组件定义与 Few-Shot 示例。
- **新增图表渲染器**：
  在图表注册表中按图表类型枚举增加分支并对接组件，确保与 ChartSpec 图表词汇表（外仓 `ginkgo-apps/packages/chart-spec`）完全闭合。


## 应用契约与发布形态

本包是平台能力包（领域中立）。契约（manifest / client 插槽 / server 契约 / 权限 / 健康检查）
统一在 [`@ginkgolab/app-sdk`](https://www.npmjs.com/package/@ginkgolab/app-sdk) 声明；
应用接入规范见仓库 `docs/app-integration-guide.md`。

- 开发期消费源码（`exports` → `src`）；发布期为 ESM + `.d.ts`（`main → dist`），`engines.node >= 22.12`
- 内部依赖按正常 npm 依赖解析（不再内联）；多入口包开启代码分割
- 含客户端组件 → 根入口带 `"use client"`；服务端请用 `@ginkgolab/components/server`。


## License

MIT © 2026 Ginkgo contributors — 完整条款见包内 `LICENSE`（或仓库根 `LICENSE`）。

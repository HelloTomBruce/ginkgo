# UiSpec 组件渲染：架构与设计规范

> 状态：**生效中**（平台机制 v1）
> 适用范围：所有需要"在对话内把结构化结果渲染成 UI"的应用（内置与 npm 分发）
> 本文是这条能力的**唯一事实来源**；其他文档引用本文，不重复规则（避免规则漂移）。

---

## 1. 这套机制解决什么问题

模型输出的是文本，应用的产出往往需要"看"而不是"读"——看板、图表、版式预览。
UiSpec 机制让模型在回复里写一段受约束的 DSL，平台把它渲染成**真实 React 组件**，
用户直接看到效果并在对话里提修改意见。

它不是通用的 Markdown 增强，而是**应用声明的渲染能力**：应用决定能渲染哪些组件，
平台只提供渲染机制。

---

## 2. 架构：四段链路

```
模型输出 ```ginkgo 围栏 DSL
     │
① 提取  extractUiSpec()            宿主：src/lib/extractUiSpec.ts
     │   仅认 ```ginkgo；取最后一个块；从正文彻底剥离；识别围栏是否闭合
     │
② 门控  supportsUiSpec = Boolean(uiSpecLibrary)
     │   应用未声明组件库 → 提取完全跳过，代码块按 Markdown 正文渲染
     │
③ 渲染  <UiSpecRenderer library>   底座：@ginkgolab/components
     │   流式节流 / 错误边界自愈 / 客户端工具注入
     │   应用可在块旁自绘操作条（MessageBlockExtension 槽位，v0.5：
     │   旧宿主看板工具条 dashboardToolbar 已移除，收藏/导出等归应用自持）
     │
④ 组件库 应用自持 createLibrary() 实例
         内置应用 ← manifest.client.uiSpecLibrary
         npm 分发 ← clientEntry 的 IIFE 导出 uiSpecLibrary
```

### 2.1 职责边界

| 层 | 归属 | 负责 | 不负责 |
| --- | --- | --- | --- |
| 提取与门控 | 宿主（L4） | 认围栏、切分正文、判能力开关 | 不理解 DSL 内容 |
| 渲染引擎 | L2 `@ginkgolab/components` | 解析、流式、错误隔离、工具通道 | 不认识任何具体组件 |
| 组件库 | 应用包（L3） | 组件 Def、props schema、渲染实现 | 不关心提取与门控 |
| 下发通道 | 宿主 | 把组件库搬给渲染器 | **不解释**其内容（`unknown`） |

**红线**：宿主代码不得出现任何应用领域语义（组件名、业务字段名）。架构守卫测试
`src/lib/architecture-guards.test.ts` 会拦截。

### 2.2 提取规则（宿主）

| 规则 | 实现细节 |
| --- | --- |
| 围栏识别 | `/```ginkgo[ \t]*\r?\n?([\s\S]*?)(?:```|$)/gi` —— **只有显式 `ginkgo`** |
| 其他围栏 | `json` / `jsonc` / `sql` / 裸围栏 → 一律按普通代码文本渲染，不提取 |
| 多块处理 | 取**最后一个** ginkgo 块（最新/最终交付版本），并从正文中剥离**全部** ginkgo 块 |
| 截断识别 | 围栏未闭合（`isClosed === false`）→ 宿主渲染「输出已截断」+ 一键续写按钮 |
| 流式 | 未闭合不视为失败——流式中间态正常表现 |

### 2.3 渲染引擎接口

```ts
interface UiSpecRendererProps {
  content: string;                 // 提取出的 DSL（不含围栏）
  isStreaming?: boolean;
  // 结构化动作：prompt 为要发送的文案，type 为动作类型（不再压平成字符串）
  onAction?: (action: { prompt: string; type?: string }) => void;
  toolProvider?: UiSpecToolMap;    // 客户端工具；缺省取 UiSpecToolProviderContext
  library?: unknown;               // 应用组件库；缺省兜底 analyticsLibrary
}
```

**动作类型与模式语义**：组件的 `triggerAction(prompt, formName?, { type, params })` 第三参会把
`type` 与结构化载荷 `params` 带到宿主。**载荷只随确认类动作上行**（≤32KB、不持久化），
普通动作的 `params` 不进入请求体；且应用必须按不可信数据消费它（可能源自模型生成的 DSL）。仅 `ginkgo.confirm-plan`（规划确认卡）与 `ginkgo.approve-build`
（模式提权批准）两个保留类型具备语义——宿主据此把会话档位切到 Build 并以确认语义
发起本轮；其余 `type`（含模型经 DSL 给 `ActionButton` 传入的自定义值）一律视为普通消息，
不产生任何副作用。常量定义见 `@ginkgolab/app-sdk` 的 `action.ts`。

两处内部的性能与稳定性设计（新增引擎时值得沿用）：

- **流式节流**：`useStreamingThrottled(content, isStreaming, 120)` —— 流式期间把 AST
  重解析限到 ~8fps，结束瞬间同步 100% 内容。含多图表的复杂报表不做节流会卡死主线程。
- **错误自愈**：`<ErrorBoundary resetKey={renderContent}>` —— 流式中途的半成品语法错误
  触发的降级，在完整 token 到达后因 resetKey 变化自动复位重试。

---

## 3. 组件库的双面构造

UiSpec 的组件通常被构造为**两个同源实体**：

| 面 | 实体 | 特征 | 消费方 |
| --- | --- | --- | --- |
| **React 面** | `defineComponent({ component: (props) => <JSX/> })` | 含 React，只在浏览器可用 | 渲染 |
| **Schema 面** | `defineComponent({ component: () => null })` + 同一份 zod props | 无 React，服务端可 import | Prompt 组装、AST 校验、DSL 序列化 |

```ts
// serverLibrary.ts 中每个定义的形态
export const serverMetricCard = defineComponent({
  name: "MetricCard",
  description: "...",
  props: z.object({ /* 与 React 面同源的 zod schema */ }),
  component: () => null,        // 服务端只要 schema，不要 React
});
```

**为什么必须分两面**：服务端组装 System Prompt 与校验 DSL 时不能 import React。
Schema 面经 `renderComponentKitDocumentation(serverLibrary)` 自动生成 Prompt 里的
组件文档——**改组件 props，Prompt 文档自动跟随**。

### 3.1 当前采用情况

| 应用 | React 面 | Schema 面 | Prompt 组件文档 |
| --- | --- | --- | --- |
| analytics | `analyticsLibrary` | `serverLibrary` | ✅ 自动生成 |
| ppt | `pptLibrary` | `pptServerLibrary` | ✅ 自动生成 |

### 3.2 两面如何真正同源

把 props 抽成**零 React 依赖的共享模块**，两面引用同一份定义。两种组织方式：

**① 单组件原语**——一个 props 文件

```
primitives/
├── slideThumbnailsProps.ts      props/描述 单一事实来源（只 import zod）
├── SlideThumbnails.tsx          React 面：react-lang + 共享 props
└── slideThumbnailsServer.ts     Schema 面：lang-core + 共享 props + component: () => null
```

**② 多组件应用/组件集**——按域分组的 `props/` 目录

```
src/props/
├── layout.ts        Root / ReportLayout / FocusLayout / ComparisonLayout /
│                    MonitoringLayout / CohortRetentionLayout / MetricGrid
├── charts.ts        AnalyticsChart / SpecChart / ComboChart / FunnelChart / RadarChart / ContributionHeatmap
├── data.ts          DataTable / RankingList
├── metrics.ts       MetricCard / GaugeProgress
├── insight.ts       InsightBox / ActionPlanCard / ActivityTimeline
└── interaction.ts   AnalyticsFilterBar / ActionButton / ReactiveSimulator / PlanReviewCard
```

每个组件导出 `xxxProps`（zod schema）与 `xxxDescription`（字符串）。两侧薄壳：

```ts
// React 面（组件文件）
export const DataTableDef = defineComponent({
  name: "DataTable",
  description: dataTableDescription,
  props: dataTableProps,          // ← 同一引用
  component: (…) => <DataTable … />,
});

// Schema 面（serverLibrary.ts）
export const serverDataTable = defineComponent({
  name: "DataTable",
  description: dataTableDescription,
  props: dataTableProps,          // ← 同一引用
  component: () => null,
});
```

应用侧组装自己的 Schema 库（构造器经服务端出口提供，无需直依赖 `@openuidev/lang-core`）：

```ts
// app-ppt/src/server/pptServerLibrary.ts
export const pptServerLibrary = createServerLibrary({
  components: [serverRoot, serverSlideThumbnails],
  root: "Root",
});
```

服务端出口 `@ginkgolab/components/server` 提供 `createServerLibrary` /
`serverRoot` / `serverSlideThumbnails`（isomorphic 纯实现，**无 React**）。

> 出口**不**提供 `defineComponent`：目前所有 Schema 组件都由组件包提供，应用只需组装。
> 若确需自定义 Schema 面组件，再从 `@openuidev/lang-core` 引入——避免预置空转 API。

**一致性由测试守护**——不是靠自觉：

| 测试 | 断言 |
| --- | --- |
| `components/src/props/consistency.test.ts` | 两面组件名集合相等；**同一组件的 props 是同一对象引用**（非同构复制）；doc 覆盖全部组件且签名含全部字段 |
| `app-ppt/src/server/pptServerLibrary.test.ts` | 同上四条，针对 ppt 的库 |

> `props === props` 的引用相等断言是关键——它比"字段相同"更强，能抓出"两份内容一样但
> 各自定义"的假同源。

> **props 类型策略**：结构化的必需输入用具体类型（`z.object` / `z.record` / `z.array`），
> 元素内部结构用 `z.any()`。原因：`z.any()` 在 zod 中视为 optional，若把必需参数也写成
> `z.any()`，生成的签名会全部带 `?`，模型便以为都能省略。

---

## 4. 容错三道防线

UiSpec 的输入是不可靠的模型输出。**宽进严出**是硬规范，不是可选优化。

| # | 防线 | 做法 | 位置 |
| --- | --- | --- | --- |
| 1 | **props 宽松** | 除少量关键必填字段外，一律 `z.any().describe("...")`——让解析器不因类型不符而丢弃组件 | 各 Def 的 `props` |
| 2 | **收敛函数** | 组件内把 `Record<string, unknown>` 归一为强类型：容错 JSON 字符串、缺字段、多余字段 | 组件函数体 |
| 3 | **单组件隔离** | `ComponentSafeWrapper` 包住每个 Def 的 component，单组件异常就地降级为告警卡，绝不击穿整块 | `internal/ComponentSafeWrapper` |

```tsx
// 合规范例
props: z.object({
  steps: z.any().describe("有序步骤 [{title, detail?}]"),   // 1. 宽松接收
}),
component: ({ props }) => (
  <ComponentSafeWrapper name="YourComponent">              {/* 3. 隔离 */}
    <YourComponent steps={coerceSteps(props?.steps)} />     {/* 2. 收敛 */}
  </ComponentSafeWrapper>
)
```

### 4.1 集合解析规范

`parseArrayProp(value)` 只接受**对象数组**，数组项会被过滤掉。

| 期望类型 | 正确做法 |
| --- | --- |
| `Obj[]` | `parseArrayProp(raw)` |
| `Obj[][]`（嵌套数组） | 自行解析：`raw.filter(Array.isArray).map(els => els.filter(isObject))` |

`SlideThumbnails` 的 `slides` 就是嵌套数组——曾因误用 `parseArrayProp` 渲染成空白。

---

## 5. 设计规范

### 5.1 分层归属（必须）

| 规则 | 依据 |
| --- | --- |
| 渲染引擎留在 L2，**组件库必须归应用** | 平台给机制，应用给内容 |
| 通用原语放 `primitives/`，**不注册进任何应用组件库** | 目录语义即声明；首个原语 `SlideThumbnails` |
| 原语**零领域语义**：不含任何应用 schema 概念 | 否则无法跨应用复用 |
| 原语的设计 token（字阶/调色板）由 **props 注入** | 各应用设计语言差异留在应用侧 |
| 原语**必须有兜底** | 应用注入不全时不得产出非法样式（`SlideThumbnails` 的 `FALLBACK_PALETTE`） |
| 宿主只搬运组件库，类型为 `unknown` | 保持零应用领域语义 |
| **渲染同源优先于组件复用**：应用可提供**同名同签名**的自持实现（props 定义仍复用 L2 一份） | 当「预览与产物一致」是硬性要求时（ppt 版式预览与编译产物共用同构内核 `compose/renderHtml.ts`，golden 测试逐字节钉死）；L2 原语保留给无产物对齐诉求的轻量场景 |

### 5.2 组件定义（必须）

| 规则 | 说明 |
| --- | --- |
| 组件库必须注册 `Root` | 解析器以 `Root` 为根节点 |
| 每个 Def 必须有 `description` | 它进入 DSL 语法提示，模型据此选择组件 |
| **`props` 声明顺序 = DSL 位置参数顺序** | 模型按位置传参，顺序错则字段错配 |
| 必填字段用非 optional | `z.any()` 默认必填；`z.any().optional()` 才是可选 |
| 复杂 props 用 `z.any()` + 运行时容错 | 见 §4 |

### 5.3 DSL 语法约束（禁止，均有踩坑记录）

| 约束 | 违反后果 | 正确写法 |
| --- | --- | --- |
| 围栏语言必须是 `ginkgo` | 按普通代码文本显示——"写对了但不显示"的最主要原因 | ` ```ginkgo ` |
| **对象字面量不能作调用参数** | **静默解析为空 props，不报错** | `Comp(a1, a2, a3)` |
| 一条回复只输出一个 ginkgo 块 | 渲染器只取最后一个，前面被丢弃 | 合并或分批 |
| 对象字面量**作为数组项**允许 | — | `[{ "title": "x" }]` ✅ |

```
✅ root = Root([Comp(canvas, typeScale, palette, slides, titles, scale)])
❌ root = Root([Comp({ canvas: {...}, typeScale: {...} })])   ← 空 props，无报错
```

> 第 2 条是本机制最危险的陷阱：失败是**静默的**（区块显示"已就绪"但无内容）。
> 新应用接入时必须在 Prompt 里写正反例，并用测试固化。

### 5.4 校验

`UiSpecDslValidator` 是工厂式校验器，不绑定具体组件集：

```ts
const validator = createUiSpecDslValidator(yourLibrary);
validator.validate(content);   // 预检 ```ginkgo 块是否符合 AST Schema
```

未命中 `ginkgo` 围栏时直接返回 `ok: true`（不阻断普通内容）。

---

## 6. 分发形态差异

| 形态 | 组件库声明位置 | 额外要求 |
| --- | --- | --- |
| **内置**（registry 注册） | `manifest.client.uiSpecLibrary = yourLibrary` | 无 |
| **npm 分发** | 不可用（见下） | 两条必做，见 §6.1 |

`uiSpecLibrary`（v0.5 前名 `dashboardLibrary`）是**含函数的运行时对象**，`buildClientProjection` 在
`GET /api/apps` 投影时会丢弃它——npm 分发应用**必须**走客户端 bundle。

### 6.1 npm 分发应用的两条必做

**① 组件库随 IIFE 导出**（与 `WorkspaceComponent` 同通道）

```ts
// src/clientRuntime.ts
export { YourWorkspace as WorkspaceComponent } from "./client/YourWorkspace";
export { yourLibrary as uiSpecLibrary } from "./client/yourLibrary";
```

**② 构建期 shim UI 运行时**

```ts
// tsup.config.ts（IIFE 配置的 esbuildPlugins）
build.onResolve({ filter: /^@openuidev\/react-lang$/ }, () => ({
  path: path.join(shims, "reactLang.ts"),
}));
```

```ts
// src/shims/reactLang.ts（官方分发版 = @ginkgolab/app-build/shims，勿自持副本）
const rt = (globalThis as any).__GINKGO_RUNTIME__;
export const createLibrary = rt.createLibrary;
export const defineComponent = rt.defineComponent;
// 同文件还带可选拓展导出（旧宿主 undefined，消费方需容错）：
// useTriggerAction / useSetFieldValue / createParser（活看板捕获解析用）
```

两个原因，缺一不可：

1. **体积**：不 shim 会把整个 UI 运行时打进插件（实测 2.2MB → 852KB）；
2. **同源**：解析器与渲染器若来自两份实现，schema 校验行为会漂移——这类问题极难排查。

`react` / `react/jsx-runtime` 的同款 shim 是既有要求（否则 hooks 报 Invalid hook call）。

---

## 7. 新增渲染组件的检查清单

- [ ] 组件是**应用领域内容**（进应用组件库）还是**通用原语**（进 `primitives/`）？
- [ ] 组件 Def 已注册进组件库，且组件库含 `Root`
- [ ] `description` 写清楚"什么时候用这个组件"
- [ ] `props` 声明顺序已确认（它就是 DSL 位置参数顺序）
- [ ] 必填/可选区分正确（`z.any()` vs `z.any().optional()`）
- [ ] 组件体用 `ComponentSafeWrapper` 包裹
- [ ] 复杂 props 有收敛函数；嵌套数组未误用 `parseArrayProp`
- [ ] 组件库已声明：内置走 `client.uiSpecLibrary`，npm 分发走 `clientRuntime` 导出
- [ ] （npm 分发）`@openuidev/react-lang` shim 已配置
- [ ] Prompt 里给了 DSL 正反例，特别是"对象字面量不能作参数"
- [ ] 有测试覆盖：DSL 可解析 + 生产渲染路径（`<Renderer library>`）能出内容
- [ ] 块旁操作条（收藏/导出等）如需保留：应用声明 `MessageBlockExtension` 自绘（v0.5 起宿主内置看板工具条/标题壳已移除）

---

## 8. Grid 降级原语（P1：容器自适应的确定性兜底）

**背景**：语义模板（ReportLayout/MonitoringLayout 等）各自硬编码响应式网格，
「模板作者预见所有容器宽度」不可行（MonitoringLayout 400px 侧栏事故复盘）。
Grid 原语把构图正确性转移到**确定性兜底**：组件声明最小占用（min footprint），
渲染期任何容器宽度下不破版。

### 8.1 数据模型（零新增节点）

复用 chart-spec 既有 `DashboardLayout`（现随 analytics 自持于外仓 `ginkgo-apps/packages/chart-spec`；columns/gap/rows →
widgets colSpan）——**不新增 Grid/Row/Col 节点**（契约唯一事实来源）。
增量：`LayoutGridItem.minPxOverride`（专家逃逸，规则 5）。

### 8.2 min footprint 注册表（`spec/gridLayout.ts`）

| 轨 | 来源 | 例 |
| --- | --- | --- |
| 静态 | `componentMinFootprint[type].minPx` | MetricCard 160 / AnalyticsChart 320 / DataTable 480 |
| 动态 | `derive(widget)`（注册表统一管理） | DataTable ≈ max(320, 列数×90) |
| 逃逸 | `colSpan` 上的 `minPxOverride` | 可低于默认，**不低于 120px 可读极限** |

未标定类型默认 `minPx: 240`。三轨优先级：**minPx（或 derive）> colSpan**。

### 8.3 降级规则（确定性顺序）

- **第 0 步**：`useLayoutEffect` + ResizeObserver 保证首帧绘制前测得容器宽度；
  无测量环境（jsdom/极旧宿主）→ **passthrough**（按声明布局渲染，旧行为零破坏）
- **规则 1**：列宽收缩（列数不变列变窄）
- **规则 2**：min 侵犯（预估宽 < minPx）→ 该件**独占整行**，同行后续顺延换行
- **规则 3**：行内累计 span 溢出 → 换行
- **规则 4**：连锁 min 侵犯 → 各自独占整行堆叠（结构上不可能破版）
- 声明行 = 硬边界（新 Row 从新线开始）；`data-grid-mode` / `data-grid-degraded`
  属性供测试与遥测

### 8.4 校验教学（layoutWarnings）

`computeLayoutWarnings(layout, widgets, { containerPx })`（serverLibrary 导出）返回
`[{ id, widgetType, reason, suggestion }]`——渲染期兜底 + 校验期教育双保险，
LLM 下一轮自修。例：`DataTable 最小宽 630px > 当前 span 3 预估 289px → 建议
colSpan 提升至 7 或拆分为独立整行`。

### 8.5 边界

- v1 **禁止嵌套 Grid**（Col 内不再出现 Grid）；
- 「发送后切输出配置」类时序边界与 prose 匹配无关——Grid 为纯声明计算，
  无语言轴交互。

---

## 9. 已知限制与待办
| 项 | 影响 | 建议 |
| --- | --- | --- |
| 对象字面量参数**静默失败** | 排查成本极高 | 向上游 `@openuidev/lang-core` 提 issue：解析失败应进 `meta.errors` |
| `primitives/` 仅一个原语 | 缺"如何新增原语"的分步流程 | 待第二个原语出现时补，避免臆测规范 |
| 无 DSL 版本号 | 组件 props 破坏性变更时，历史消息可能渲染异常 | 变更时优先"加字段"而非"改字段" |

---

## 10. 相关文档

| 文档 | 内容 |
| --- | --- |
| [app-integration-guide.md](./app-integration-guide.md) | 应用接入全景（契约表、服务端接缝、检查清单） |
| [theme-tokens.md](./theme-tokens.md) | 颜色/动效 token（组件取色规范） |
| `packages/ginkgo-components/README.md` | 引擎实现细节、共享 UI 原语、`primitives/` 约束 |
| `packages/ginkgo-app-sdk/README.md` | `uiSpecLibrary` / `clientEntry` 契约定义 |
| `packages/apps/app-ppt/README.md` | 首个完整消费案例（版式预览） |

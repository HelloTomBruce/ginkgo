# @ginkgolab/app-ppt 演示工坊

把传统演示文稿应用（PowerPoint/Keynote）改造为 **agent 应用**，运行于 [Ginkgo 智能体应用平台](https://github.com/ginkgo-ai/ginkgo)。

**核心叙事**：人不再拖文本框排版，而是说意图——agent 规划叙事、逐页设计、编排动效、创建配图，产出原生可编辑的 `.pptx`（PowerPoint / WPS / Keynote 可开可续编）与可放映单文件网页版。**界面只是沙箱产物的只读投影**，写操作永远走「对话 → agent」。

---

## 一、架构

### 1.1 三层职责分离

```
agent（LLM）          叙事与内容 —— 说「讲什么」
   │ 写
   ▼
slide-spec（JSON）    结构化模型 —— agent 的唯一写作面，页级 diff 修订
   │ compile_deck（确定性编译器，零 LLM）
   ▼
产物三件套            decks/xxx.spec.json + xxx.html（放映）+ xxx.pptx（主交付物）
```

- **agent 只写 spec，不直接产 HTML/PPTX**——布局一致性、主题映射、字号层级由确定性编译器保证，不靠模型每次手搓的随机性；
- **修订纪律（编译分层）**：改某一页用 `edit_file` 页级替换，禁全档重写；spec 变更后调 `validate_deck` 自修（确定性、零产物成本），**编译只在交付时执行一次**（页面全部完成、或用户明确要求导出/预览产物）——忘编译由阶段机 fresh 判定兜底（产物早于 spec → 阶段回 `filling` → nextAction 提示）；
- spec 是可 diff 的语义模型：「第 3 页拆成两页」这类修订在这层天然成立。

### 1.2 模块结构

```
src/
├── pptSpec.ts            slide-spec 模型：类型 / 13 布局 / 版式库 / card / 设计 token 覆盖 / 展开与校验
├── prompt.ts             系统提示词：sections-as-data（模式矩阵断言 + 外部/粘贴风格提示词解析）+ 工作流速查由阶段机生成
├── compose/
│   ├── renderHtml.ts     compose 渲染同构内核（纯 TS 零 Node/React）：产物与预览共用，预览 = 产物
│   └── stylePresets.ts   同构风格预设库（12 套主题预设：基底引擎 / 9 色调色板 / 卡片质感 / 提示词片段 / 预览样张）
├── manifest.ts           完整客户端契约（工作台插槽 + 侧栏风格入口 + UiSpec 组件库 + 工具渲染器）
├── manifestMeta.ts       纯元数据（服务端安全出口）
├── clientContract.ts     纯数据客户端契约（npm 安装形态消费）
├── deliverable.ts        交付物契约（finish_task 终态语义 + 证据标记）
├── clientRuntime.ts      插件 IIFE 入口（导出 WorkspaceComponent + dashboardLibrary + sidebarQuickActions）
├── install.ts            npm 安装根出口（服务端安全定义，工具随定义自带）
├── index.ts              内置形态静态定义（defineApp）
├── shims/                插件运行时 shim（react / jsxRuntime / reactLang → 宿主实例）
├── client/
│   ├── pptLibrary.ts     UiSpec 组件库 React 面（Root + SlideThumbnails，应用自持）
│   ├── SlideThumbnails.tsx 版式预览组件（同签名自持实现，注入同构内核产物）
│   ├── PptWorkspace.tsx  工作台薄壳：工具栏 + 产物面板
│   ├── DeckArtifactsPanel.tsx  产物清单 + iframe 放映（纯展示）
│   ├── StyleLibraryModal.tsx   左侧栏快捷入口：风格模板库弹窗
│   ├── StyleCatalogView.tsx    风格目录视图：分类筛选 + 关键词检索 + 卡片网格调度
│   ├── StylePreviewCard.tsx    真排版微缩幻灯片卡片（同构内核 16:9 缩放）
│   ├── StyleDetailDialog.tsx   风格详情弹层（亮暗切换 + 9 色板 + 提示词原文）
│   ├── composeStyleDom.ts      客户端 compose CSS 一次性文档头注入
│   ├── usePptWorkspaceData.ts  数据层：deck_status / HTML 读取 / pptx 下载
│   └── styleLibrary.ts   风格展示标签与工具映射（零 React）
└── server/
    ├── index.ts          工具装配：sandbox(explorer) + compile_deck + generate_image + deck_status/validate_deck + diagram_*(能力包)
    ├── compileDeck.ts    门面：沙箱落盘编译 + 配图资产解析（含 compose 元素）+ 版式预览兜底 + previewDsl + workflow 投影
    ├── previewDsl.ts     版式预览 DSL 机械生成器（token 取编译生效值——预览永远是 spec 的投影）
    ├── deckWorkflow.ts   阶段机词汇层（六态 / 双权限档 nextAction / 速查表生成——零 fs）
    ├── deckStage.ts      状态投影：从沙箱事实（spec + 产物 freshness）推导阶段 + 编辑期校验
    ├── pptServerLibrary.ts UiSpec 组件库 Schema 面（Prompt 组件文档自动生成，无 React）
    ├── deckStyles.ts     风格档单一事实来源（四档：调色板/字阶/motion/imagery）
    ├── deckHtml.ts       HTML 渲染器（消费同构内核；风格档 CSS 变量、横向翻页、演讲备注）
    ├── deckPptx.ts       PPTX 构建（pptxgenjs，风格几何参数化；card → roundRect 矢量）
    ├── slideMotion.ts    动效后处理（切页 transition + 元素 timing 树注入）
    ├── imageGen.ts       generate_image：SVG 矢量描述 → sharp 栅格化 PNG
    └── dispatchAction.ts 动作网关：deck_status 三件套状态聚合
```

### 1.3 关键设计原则

| 原则 | 含义 |
| --- | --- |
| **确定性编译** | agent 出语义，编译器出视图——布局/主题/动效一致性不依赖模型随机性 |
| **预览 = 产物（结构保证）** | compose 渲染只有一份实现（`compose/renderHtml.ts` 同构内核）：HTML 产物与对话内预览共用，色值走同一组 `var(--deck-*)` 变量（定义侧 `paletteToCssVars` 同源）；golden 测试逐字节钉死，改渲染语义只有内核一处可改 |
| **确认即固化（spec-first）** | 版式预览由编译器从 spec 机械生成（`previewDsl`，token 取编译生效值），模型只许原样粘贴、禁止手写——用户确认的对象是磁盘上的 spec，转录漂移结构性消除 |
| **状态投影而非对话记忆** | 工作流阶段从沙箱事实推导（`inspectDeckStage`：spec 存在性/校验/模板页启发式/产物 freshness）——上下文压缩、会话分叉、隔天续聊零损耗；只声称磁盘能证明的事（HITL 确认刻意不机械化，歧义交还模型） |
| **同源纪律（双腿）** | prompt 侧：工作流速查由阶段机生成，readonly 文案零执行工具名（生成层保证）；工具结果侧：`deck_status` 的 nextAction 按请求权限档取文案——两条腿都有测试锚定 |
| **能力裁剪而非话术约束** | Plan 档写工具物理不存在（readonly 装配），安全不靠提示词 |
| **创建自治 / 使用一等公民** | 配图由 agent 自由创建（SVG 栅格化或 Python 高级路线），spec 只声明引用；编译器统一内联 |
| **执行路径唯一入口** | 服务端执行一律 `getEnabled(id)`（停用即不可达）；浏览器侧第三方定义经 `registerProjection`（无服务端运行时） |

---

## 二、功能

<!-- BEGIN:auto:layout-contract（scripts/gen-docs.ts 从 pptSpec/chartSpec 常量生成；手工编辑会红 docsContract.test） -->
### 2.1 布局（13 种，其中 `template` 由版式库驱动）

| 布局 | 用途 | 关键字段 |
| --- | --- | --- |
| `compose` | **自由构图**（设计质量核心杠杆） | compose[]（card 玻璃卡片 / text / divider / image / chip，坐标 1280×720 px，字号引用风格字阶表、颜色引用调色板 token；card 为容器原语——圆角/半透明填充/描边，HTML 渲染 rgba、PPTX 渲染 roundRect 可编辑矢量，玻璃拟态一等公民） |
| `title` | 封面 | title / subtitle |
| `section` | 章节隔页（叙事呼吸点） | kicker（章节眉标）/ title / subtitle |
| `bullets` | 要点页（≤5 条） | title / bullets |
| `two-col` | 双栏对比 | columns[2]（heading + bullets） |
| `quote` | 金句页 | quote / attribution |
| `big-number` | 大字数据页（节奏呼吸点） | number / caption |
| `stat-grid` | 指标网格（2-4 格） | stats[{value, label}] |
| `chart` | 图表页 | chart{type: bar/stacked-bar/line/area/combo/pie/donut/scatter/gauge/heatmap/table}——类目族单序列 `{labels, values}` 或多序列 `series`；scatter.points、gauge.value/min/max、heatmap.rows/columns/matrix、table.tableColumns/tableRows（行 ≤12、列 ≤12；combo 双轴、stacked-bar 值非负） |
| `diagram` | **示意图页**（出版级架构/流程/时序图，@ginkgolab/diagram 能力） | diagram{src, caption?, preferDark?}——src 为沙箱内 diagram 工具产出的自包含 .html（diagram_check 通过后引用）；deck HTML 矢量内联展平 SVG，PPTX 光栅化高清位图嵌图（可整体缩放、不可逐节点编辑，改图重编译）；preferDark 缺省跟随 deck theme |
| `closing` | 收尾 / CTA | title / subtitle / cta[] |
| `image` | 配图页（文左图右 / 全幅） | image{src, caption, position} |
| `template` | **版式页**：引用 deck.layouts 中的版式并按槽位填充 | template（版式 id）/ params{槽位: 值} |
<!-- END:auto:layout-contract -->

### 2.1.1 版式库（两阶段工作流）

绝大多数 deck 的页面结构只有 3-5 种。与其每页手写构图，不如**先设计版式系统，
经用户确认后再批量填充**——这是设计质量与效率的关键杠杆。

**deck 级声明版式库**（3-5 个）：

```jsonc
{
  "layouts": [
    { "id": "cover", "name": "封面", "compose": [
      { "type": "text", "x": 64, "y": 150, "w": 1152, "h": 100,
        "slot": "hero", "text": "默认标题", "scale": "hero", "color": "fg", "weight": "bold" },
      { "type": "divider", "x": 64, "y": 420, "w": 1152, "color": "border" },
      { "type": "chip",  "x": 64, "y": 452, "w": 216, "slot": "tag",
        "text": "默认标签", "color": "brand" }
    ]}
  ]
}
```

**页面按槽位填充**：

```jsonc
{ "layout": "template", "template": "cover",
  "params": { "hero": "演示工坊", "tag": "spec 驱动" }, "notes": "…" }
```

实现要点：

| 关注点 | 做法 |
| --- | --- |
| 展开时机 | `expandTemplates()` 在校验后、资产收集前把 template 页展开为等价的 compose 页 |
| 槽位语义 | 元素上的 `slot` 字段 + `params` 键值做**结构化替换**（text/chip → text，image → src），不用字符串插值——无注入面，且能静态校验槽位完整性 |
| 装饰件 | `divider` 无槽位，原样保留（版式的视觉骨架复用） |
| 渲染零新增 | 展开结果就是 `ComposeElement[]`，走既有 compose 管线（护栏/图片去重/背景层/动效全部免费复用） |
| 校验 | 版式 id 唯一、引用存在、槽位齐全；元素级护栏与 compose 页共用 `validateComposeElementList` |

**流程分流**：≥8 页 deck 走两阶段（设计版式 → 预览确认 → 逐页填充）；<8 页直接一步
到位——两段流对轻量需求是流程税。

### 2.1.2 版式对话内预览（双通道：草稿 + 权威）

**草稿通道（任意模式可用，含只读规划阶段）**：agent 在回复中输出 ` ```ginkgo ` 围栏的
DSL，对话内**直接渲染**成缩略画布——版式讨论不等写盘权限。渲染组件是 **ppt 自持实现**
（与 L2 原语同名同签名，DSL 调用形态零变化），但内部不再走 React 元素树，而是注入
`compose/renderHtml.ts` 同构内核的产物——**对话内预览与编译产物消费同一份渲染代码**，
组件 SSR 输出与 deckHtml compose 段逐字节一致（golden 测试钉死）。

**权威通道（execute 档）**：`compile_deck` 从磁盘 spec 机械生成 `previewDsl`（含 ginkgo
围栏，typeScale/palette 取 `applyDeckOverrides` 合并后的编译生效值）——模型只许**原样
粘贴**、禁止手写改动。用户确认的对象是磁盘上的 spec；`validate_deck` 响应也附刷新的
previewDsl（版式微调零产物成本）。

组件库双面组织——React 面给渲染，Schema 面给 Prompt 文档生成：

| 面 | 文件 | 依赖 | 用途 |
| --- | --- | --- | --- |
| React | `client/pptLibrary.ts` + `client/SlideThumbnails.tsx` | react-lang | 浏览器渲染（自持实现，内核渲染） |
| Schema | `server/pptServerLibrary.ts` | lang-core（无 React） | `renderComponentKitDocumentation()` 生成 Prompt 里的组件签名与说明 |

两面共用 L2 的 `@ginkgolab/components/primitives/slideThumbnailsProps` 同一份 props 定义
（改 props，Prompt 文档自动跟随）；渲染实现归应用自持——L2 保留领域中立原语，应用按需
提供同名同签名实现（渲染同源优先于组件复用）。

> 架构与规范：[docs/ui-spec-rendering-spec.md](../../../docs/ui-spec-rendering-spec.md)

**双通道兜底**：`compile_deck` 检测到 `deck.layouts` 时还会自动产出
`decks/<deckId>-layouts-preview.html`（结果带 `layoutsPreviewPath`）——即使模型没输出
合规的 ginkgo 围栏，工作台预览通道也确定可用。

> **DSL 语法约束**：对象字面量不能作为调用参数。必须 `SlideThumbnails(canvas, typeScale,
> palette, slides, titles, scale)` 按位置传参；写成 `SlideThumbnails({...})` 或
> `{"type": "SlideThumbnails"}` JSON 形态都不会被渲染（后者显示为普通代码文本）。该约束
> 由 `pptLibrary.test.ts` 固化，prompt 亦明示。

### 2.1.3 设计 token 覆盖（预览 = 产物的数据通道）

风格档提供缺省设计语言，**自定义设计（如品牌色）经 spec 的 deck 级覆盖字段固化**：

```jsonc
{
  "style": "dark-tech",
  "palette":   { "brand": "#2f9dff", "gold": "#f5b942", "bg": "#0b1020" },  // 键白名单 + hex 校验
  "typeScale": { "hero": 88 }                                               // px 数值校验
}
```

`applyDeckOverrides` 是唯一合并函数：亮暗双底稿同键覆盖、不污染原档，HTML/PPTX/
previewDsl/prompt 参数表四面同源消费。**不写进 spec 的自定义在产物中不存在**——草稿
预览里用过的每个自定义 token 值，执行阶段必须原值落盘。

### 2.2 风格系统（4 个编译引擎 × 12 套主题预设）

底层保留 **4 套结构编译引擎**（`STYLE_PROFILES`，负责 CSS 结构规则、`pptx` 几何参数、默认动效与字阶表）：

| style | 设计语言 | 动效性格 | 配图气质 | 适合 |
| --- | --- | --- | --- | --- |
| `classic`（缺省） | 青玉×秋金经典，亮暗双主题 | 克制淡入 | 清爽扁平（青玉+秋金） | 通用汇报 |
| `swiss` | 瑞士国际主义：红黑栅格、无圆角、粗黑标题 | 精确干脆（推/擦除） | 几何红黑大色块 | 数据 / 技术叙事 |
| `editorial` | 杂志编辑：暖纸衬线标题、圆点装饰 | 舒缓优雅（长淡入） | 暖纸手绘感（勃艮第+赭金） | 品牌 / 故事 |
| `dark-tech` | 恒暗科技：青紫霓虹、等宽点缀（无视系统亮暗） | 渐显发光 | 深空霓虹（青紫线条） | 产品发布 |

在此之上，同构模块 [stylePresets.ts](src/compose/stylePresets.ts) 扩展了 **12 套主题风格预设**（商务汇报 / 科技发布 / 品牌故事 / 极简学术四大场景各 3 套）：每套预设携带基底引擎 `baseStyle`、9 色调色板、卡片圆角/透明度倾向、配图气质、真排版缩略图样张及精炼 `promptSnippet`（【视觉风格：…】）。

- **左侧栏入口联动**：点击「风格模板」可浏览与检索全量预设，支持「复制提示词」或一键「应用风格」（追加/就地替换到左侧输入框，保留已有业务主题）；
- **粘贴提示词闭环**：无论源自预设带入还是用户外部粘贴的自然语言风格描述，[prompt.ts](src/prompt.ts) 的外部风格解析契约都会指导 agent 在 Plan 阶段显式固化为 `baseStyle + palette + typeScale + decor/卡片参数`，并在执行阶段原值写入 `deck.spec.json`。

风格引擎还内建 **motion**（缺省切页动效 + 布局级入场编排覆盖——spec 未声明 animations 时编译器按风格性格生成）、**imagery**（配图气质描述 + 推荐色板——agent 画 SVG 用 deck 同源色保持一致性）与 **字阶表 typeScale**（compose 元素的唯一合法字号来源：hero/display/title/heading/body/small/tiny，四档各自数值）+ **栅格边距**（gridMargin），基础调色板与 `stylePresets.ts` 同源共享。

**compose 设计护栏**（校验强制）：坐标画布 1280×720 越界即错；字阶/色彩白名单外即错；文本溢出估算/重叠/边距为警告（不阻断）。空间构图决策归还 agent，设计语言由系统强制——一致性与每页变化兼得。

### 2.3 动效

| 维度 | 取值 | 实现 |
| --- | --- | --- |
| 切页（deck 级，页级可覆盖） | fade（缺省）/ push / wipe / none | OOXML `<p:transition>` + HTML CSS 动画 |
| 元素入场（页级编排，≤6 条） | appear / fade / wipe×4 / fly×4 × onClick / withPrevious / afterPrevious | OOXML `<p:timing>` 行为树 + HTML 子元素交错入场 |
| 缺省编排 | **未声明时编译器按布局自动生成**（bullets 标题先出→要点擦除；two-col 双栏对飞…） | 布局感知 `defaultAnimationsFor` |

> 动效由编译器做标准 OOXML 注入（pptxgenjs 无动效 API），WPS / PowerPoint / Keynote 均认。

### 2.4 配图

- **创建自治**：`generate_image` 工具（SVG 矢量描述 → sharp 栅格化 PNG，零外部环境依赖）或 `run_command` + Python PIL/matplotlib（高级路线）；
- **使用一等公民**：spec 声明 `image: { src, caption, position: "right"|"full" }`，编译时内联进产物（HTML base64 dataURI 保持单文件自包含；PPTX media 嵌入）；
- 缺失 / 超限（≤8MB）/ 路径越界 → 编译报错并给出可自修提示。

### 2.4.1 示意图（@ginkgolab/diagram 能力）

架构 / 流程 / 时序 / 关系 / 路线图类页面用 `diagram` 布局接入平台的出版级示意图能力包（54 种图型目录，LLM 按规范手写自包含 HTML+内联 SVG）：

- **工具面**：`diagram_list_types`（选型）→ `diagram_get_spec`（拉图型排版规范）→ `write_file` 写到 `diagrams/<名称>.html` → `diagram_check` 校验到 `ok:true`（对话流内嵌「示意图设计预览」卡片）；`diagram_import`（Mermaid/draw.io/PlantUML 导入）依赖运行时 python3，自动探测装配；
- **spec 引用**：`{ "layout": "diagram", "title": "…", "diagram": { "src": "diagrams/arch.html", "caption": "可选图注", "preferDark": "缺省跟随 deck theme" } }`；
- **双端产物**：编译器经能力包 `exportSvgDocument` 提取展平 SVG——deck HTML 矢量内联（缩放不糊）；PPTX 端 sharp 以 3× 密度光栅化 PNG 嵌页（可整体移动缩放，不可逐节点编辑——改图回沙箱改源后重编译）；
- **安全防线**：展平产物经能力包活动内容剥离（`<script>` 元素、`on*` 事件属性、`javascript:` URI 一律移除）——工作区内容不落地执行是平台红线，deck.html 被下载直接打开时同样成立；
- **主题烘焙（已知取舍）**：diagram SVG 在编译期按 `preferDark`（缺省跟随 deck theme，auto → 亮）烘焙**单一主题**——deck HTML 的亮暗随系统切换时示意图不随动（原生图表经 CSS 变量随动，diagram 展平后做不到）。暗色场景建议显式 `theme: "dark"` 或页面级 `preferDark: true`；
- **健康上报**：`checkPptHealth` 探测 python3/sharp 就绪度（缺 python 只降级导入，healthy 不变；sharp 是 compile_deck 硬依赖，缺失按 `missing_deps` 上报）。

### 2.5 工作台（只读投影）

三件套清单（html / pptx 徽标、「待重编译」标记）→ 多 deck 切换 → HTML iframe 放映（横向翻页、演讲备注）→ pptx 下载、新窗口放映。

左侧栏底部提供**「风格模板」**预览入口：12 套同构预设支持场景筛选、真实排版微缩预览、亮/暗细节查看，以及「复制提示词」和「应用风格」（保留既有主题追加带入输入框）。

---

## 三、业务流程（Plan → Build 双模式）

### 3.1 全流程

```
用户意图（一句话）
   │
   ▼ ◈ Plan 模式（只读沙箱：read_file / list_dir）
 agent 产出叙事大纲（受众假设 → 章节幕 → 每页布局意图）
   │
   ▼ [确认大纲并开始逐页设计]（planConfirm 确认卡，自动切 Build）
   │
   ▼ ◈ Execute 模式（全量沙箱：read/edit/write/bash/list_dir + compile_deck + generate_image + diagram_*）
 agent 逐页写 slide-spec ──▶ compile_deck 编译 ──▶ 产物三件套落盘
   │
   ▼ finish_task（终态门槛：无 .pptx 证据标记不允许宣告完成）
工作台投影 + 用户下载 / 对话式修订（页级 diff → 重编译）
```

### 3.2 模式 = 能力裁剪 + 提示词 + 交互三层同源

| 维度 | Plan 档 | Execute/Direct 档 |
| --- | --- | --- |
| 沙箱工具 | read_file / list_dir / request_build_permission | + write_file / edit_file / run_command |
| 领域工具 | **只读两只**：`deck_status`（阶段投影）/ `validate_deck`（草稿校验） | + compile_deck / generate_image（写面与编译） |
| prompt 宣称 | 工作流速查由阶段机生成（readonly 文案零执行工具名——生成层保证）；不存在的工具绝不许诺 | 工具说明段完整；nextAction 按档位指引 |
| 产出 | 叙事大纲文本（可附草稿版式预览） | spec 落盘 → 版式确认 → 逐页填充 → 交付编译 |

### 3.3 人机协同的三条路径

1. **planConfirm 确认卡**（声明式兜底）：Plan 轮输出命中声明 patterns（「请确认大纲」）→ 渲染确认按钮 → 点击后**自动切 Build + 启动执行**（`awaitingPlanConfirm` 状态机）；
2. **request_build_permission 提权卡**：模型在只读档主动申请写权限 → 审批卡批准后自动切 Build 无缝执行；
3. **UI 手动切换**：顶部 Plan/Build 随时切换（切换后在途流脱钩后台续跑，回切无缝续接）。

### 3.4 修订流（剧本 B）

对已生成 deck 说「第 3 页拆成两页」→ agent `edit_file` 页级替换 spec（diff 卡可见）→ `validate_deck` 自修 → 交付时重调 `compile_deck` → 工作台预览即时更新。

### 3.5 工作流阶段机（状态在磁盘，不在对话）

`deck_status` 从沙箱事实推导六态（empty / invalid / drafting / preview_ready / filling /
deliverable）——判定只用机械事实：spec 存在性与校验结果、layouts 与模板页启发式、
产物 freshness（html+pptx mtime ≥ spec mtime）。阶段判定不依赖对话记忆：上下文压缩、
会话分叉、隔天续聊都零损耗，`nextAction` 就是确定性下一步。

**单轮时长与看门狗**：单任务 wall-clock 受 `LLM_TASK_TIMEOUT_MS`（平台缺省 10 分钟）
约束，填充阶段按批推进（每批 4-6 页后结束回复简报进度）；已填内容随时落盘在 spec，
用户说「继续」后模型调 `deck_status` 接续——中途被看门狗中止也零丢失。

---

## 四、slide-spec 速览

```jsonc
{
  "version": 1,
  "deckId": "launch-2026",
  "meta": { "title": "…", "author": "…", "audience": "…" },
  "theme": "auto",              // auto | light | dark（三面同规则：dark 强制暗色根变量）
  "style": "swiss",             // classic（缺省）| swiss | editorial | dark-tech
  "palette":   { "brand": "#2f9dff" },   // deck 级调色板覆盖（键白名单 + hex；预览确认色固化处）
  "typeScale": { "hero": 88 },           // deck 级字阶覆盖（px）
  "layouts": [ … ],             // 版式库（3-5 个，见 §2.1.1）
  "transition": "fade",         // fade（缺省）| push | wipe | none
  "pages": [
    { "layout": "title", "title": "…", "subtitle": "…", "notes": "…" },
    { "layout": "bullets", "title": "…", "bullets": ["…"], "notes": "…",
      "animations": [           // 可选；未声明时按布局自动编排
        { "target": "title", "effect": "fade", "trigger": "onClick" },
        { "target": "content", "effect": "wipeUp", "trigger": "afterPrevious", "delayMs": 150 }
      ] },
    { "layout": "compose", "notes": "…",     // 自由构图：card 玻璃卡片 + text/divider/chip/image
      "compose": [
        { "type": "card", "x": 40, "y": 40, "w": 584, "h": 300,
          "radius": 24, "fill": "card", "opacity": 0.6, "border": true, "borderColor": "border" },
        { "type": "text", "x": 64, "y": 64, "w": 500, "h": 60,
          "text": "…", "scale": "heading", "color": "fg" }
      ] },
    { "layout": "template", "template": "cover", "params": { "hero": "…" }, "notes": "…" },
    { "layout": "image", "title": "…", "notes": "…",
      "image": { "src": "assets/arch.png", "caption": "架构", "position": "right" } }
    // … 全部布局见 pptSpec.ts；每页 notes 必配
  ]
}
```

完整字段与校验规则见 [`src/pptSpec.ts`](src/pptSpec.ts)（校验错误为清单式，直接告诉 agent 怎么改）。

---

## 五、工具清单

| 工具 | Plan | Execute | 说明 |
| --- | :-: | :-: | --- |
| `read_file` / `list_dir` | ✓ | ✓ | 沙箱只读（ginkgo-sandbox readonly 档） |
| `request_build_permission` | ✓ | — | 只读→全量的提权申请 |
| `deck_status` | ✓ | ✓ | 工作流阶段投影（stage/产物 freshness/issues/nextAction）——状态在磁盘，不依赖对话记忆 |
| `validate_deck` | ✓ | ✓ | spec 结构校验（确定性、零产物）+ 刷新 previewDsl——编辑期自修，无需编译 |
| `write_file` / `edit_file` | — | ✓ | spec 写作与页级修订 |
| `run_command` | — | ✓ | 生成配图（Python 等）等高级操作 |
| `compile_deck` | — | ✓ | spec → html + pptx 确定性编译（**交付时一次性**；返回 previewDsl + workflow 投影） |
| `generate_image` | — | ✓ | SVG 矢量描述 → PNG（零外部环境依赖） |
| `diagram_list_types` / `diagram_get_spec` | ✓ | ✓ | 示意图图型目录与排版规范（@ginkgolab/diagram 能力包） |
| `diagram_check` | ✓ | ✓ | 示意图自包含 HTML 校验（对话流内嵌预览卡） |
| `diagram_import` | ✓ | ✓ | Mermaid/draw.io/PlantUML 导入（依赖 python3，自动探测装配） |
| `diagram_export` | — | ✓ | 导出独立 SVG/PNG 文件（仅用户明确要求；编译管线直接消费 HTML） |

---

## 六、安装（第三方应用形态）

本包**不走宿主内置注册**，以 npm 包分发、经平台应用中心或配置安装：

```jsonc
// config/apps.json（package 指向本包，非 builtin）
{
  "apps": [
    { "id": "ppt", "name": "演示工坊", "package": "@ginkgolab/app-ppt", "enabled": true, "builtin": false }
  ]
}
```

安装器从 plugins 目录 `resolve(裸包名)` 加载根出口 `.`（服务端安全的 install 定义，工具装配随定义自带）。工作台（`clientEntry` 插件组件）由宿主运行时桥加载，npm 安装形态与内置形态同等体验。第三方条目属于本地运行态：**不会进入 CLI seeds**（assemble-cli 拷贝时投影为仅内置条目）。

---

## 七、出口

| 子路径 | 内容 | 运行环境 |
| --- | --- | --- |
| `.` | **npm 安装入口**（install 定义：manifest + 纯数据 client + server 全量，工具随定义自带） | 服务端 |
| `./install` | 同 `.`（显式别名） | 服务端 |
| `./definition` | 完整定义（含工作台插槽组件） | 客户端 |
| `./client` | 幻灯片预览工作台组件 | 客户端 |
| `./manifest` | 纯元数据 | 服务端安全 |
| `./server` | 工具装配 / 动作分发 / 交付物契约 | 服务端 |

> 与 analytics / design 的 rootless 惯例不同，本包**发布根出口 `.`**——第三方安装器从 plugins 目录 `resolve(裸包名)` 加载根入口（服务端安全定义）。详见 [docs/app-integration-guide.md](../../../docs/app-integration-guide.md) §4.11 例外说明。

---

## 八、许可

MIT

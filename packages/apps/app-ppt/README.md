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
- **修订纪律**：改某一页用 `edit_file` 页级替换，禁全档重写；spec 变更后必须重调 `compile_deck`；
- spec 是可 diff 的语义模型：「第 3 页拆成两页」这类修订在这层天然成立。

### 1.2 模块结构

```
src/
├── pptSpec.ts            slide-spec 模型：类型 / 9 布局 / 校验（错误清单式）
├── prompt.ts             系统提示词：方法论 + spec 规范 + 模式段（装配同源拼接）
├── manifest.ts           完整客户端契约（工作台插槽组件 + 工具渲染器）
├── manifestMeta.ts       纯元数据（服务端安全出口）
├── clientContract.ts     纯数据客户端契约（npm 安装形态消费）
├── deliverable.ts        交付物契约（finish_task 终态语义 + 证据标记）
├── clientRuntime.ts      插件 IIFE 入口（npm 安装形态浏览器加载）
├── install.ts            npm 安装根出口（服务端安全定义，工具随定义自带）
├── index.ts              内置形态静态定义（defineApp）
├── client/PptWorkspace   工作台：三件套清单 + 多 deck 切换 + HTML 放映
└── server/
    ├── index.ts          工具装配：sandbox(explorer) + compile_deck + generate_image
    ├── compileDeck.ts    门面：沙箱落盘编译 + 配图资产解析
    ├── deckHtml.ts       HTML 渲染器（风格档 CSS 变量、横向翻页、演讲备注）
    ├── deckPptx.ts       PPTX 构建（pptxgenjs，风格几何参数化）
    ├── slideMotion.ts    动效后处理（切页 transition + 元素 timing 树注入）
    ├── imageGen.ts       generate_image：SVG 矢量描述 → sharp 栅格化 PNG
    └── dispatchAction.ts 动作网关：deck_status 三件套状态投影
```

### 1.3 关键设计原则

| 原则 | 含义 |
| --- | --- |
| **确定性编译** | agent 出语义，编译器出视图——布局/主题/动效一致性不依赖模型随机性 |
| **同源纪律** | 工具装配与 prompt 宣称由同一 `mode`/`permission` 参数派生：plan 档不装配的工具，prompt 零宣称（测试锁定） |
| **能力裁剪而非话术约束** | Plan 档写工具物理不存在（readonly 装配），安全不靠提示词 |
| **创建自治 / 使用一等公民** | 配图由 agent 自由创建（SVG 栅格化或 Python 高级路线），spec 只声明引用；编译器统一内联 |
| **执行路径唯一入口** | 服务端执行一律 `getEnabled(id)`（停用即不可达）；浏览器侧第三方定义经 `registerProjection`（无服务端运行时） |

---

## 二、功能

### 2.1 布局（10 种）

| 布局 | 用途 | 关键字段 |
| --- | --- | --- |
| `compose` | **自由构图**（设计质量核心杠杆） | compose[]（text/divider/image/chip，坐标 1280×720 px，字号引用风格字阶表、颜色引用调色板 token） |
| `title` | 封面 | title / subtitle |
| `section` | 章节隔页（叙事呼吸点） | kicker（章节眉标）/ title / subtitle |
| `bullets` | 要点页（≤5 条） | title / bullets |
| `two-col` | 双栏对比 | columns[2]（heading + bullets） |
| `quote` | 金句页 | quote / attribution |
| `big-number` | 大字数据页（节奏呼吸点） | number / caption |
| `stat-grid` | 指标网格（2-4 格） | stats[{value, label}] |
| `chart` | 图表页 | chart{type: bar/line/pie, labels, values} |
| `closing` | 收尾 / CTA | title / subtitle / cta[] |
| `image` | 配图页（文左图右 / 全幅） | image{src, caption, position} |

### 2.2 风格档（4 种设计语言，deck 级声明 + 页级覆盖）

| style | 设计语言 | 动效性格 | 配图气质 | 适合 |
| --- | --- | --- | --- | --- |
| `classic`（缺省） | 青玉×秋金经典，亮暗双主题 | 克制淡入 | 清爽扁平（青玉+秋金） | 通用汇报 |
| `swiss` | 瑞士国际主义：红黑栅格、无圆角、粗黑标题 | 精确干脆（推/擦除） | 几何红黑大色块 | 数据 / 技术叙事 |
| `editorial` | 杂志编辑：暖纸衬线标题、圆点装饰 | 舒缓优雅（长淡入） | 暖纸手绘感（勃艮第+赭金） | 品牌 / 故事 |
| `dark-tech` | 恒暗科技：青紫霓虹、等宽点缀（无视系统亮暗） | 渐显发光 | 深空霓虹（青紫线条） | 产品发布 |

风格档还内建 **motion**（缺省切页动效 + 布局级入场编排覆盖——spec 未声明 animations 时编译器按风格性格生成）、**imagery**（配图气质描述 + 推荐色板——agent 画 SVG 用 deck 同源色保持一致性）与 **字阶表 typeScale**（compose 元素的唯一合法字号来源：hero/display/title/heading/body/small/tiny，四档各自数值）+ **栅格边距**（gridMargin）。全部同住 `deckStyles.ts` 单一事实来源。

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

### 2.5 工作台（只读投影）

三件套清单（html / pptx 徽标、「待重编译」标记）→ 多 deck 切换 → HTML iframe 放映（横向翻页、演讲备注）→ pptx 下载、新窗口放映。

工作台顶部可切换**「风格库」视图**：4 个风格档以**卡片网格**展示（迷你幻灯片预览 + 风格名），**点击卡片弹出详情弹窗**——大预览、动效性格（缺省切页/节奏/定制编排布局）、配图气质与推荐色板、亮暗双调色板 9 键明细。风格数据来自服务端 STYLE_PROFILES 单一事实来源（`style_list` 动作投影）。风格设计维护（改调色板/自定义风格）为后续版本演进。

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
   ▼ ◈ Execute 模式（全量沙箱：read/edit/write/bash/list_dir + compile_deck + generate_image）
 agent 逐页写 slide-spec ──▶ compile_deck 编译 ──▶ 产物三件套落盘
   │
   ▼ finish_task（终态门槛：无 .pptx 证据标记不允许宣告完成）
工作台投影 + 用户下载 / 对话式修订（页级 diff → 重编译）
```

### 3.2 模式 = 能力裁剪 + 提示词 + 交互三层同源

| 维度 | Plan 档 | Execute/Direct 档 |
| --- | --- | --- |
| 沙箱工具 | read_file / list_dir / request_build_permission（**精确三件套，测试锁定**） | + write_file / edit_file / run_command |
| 领域工具 | **不装配** compile_deck / generate_image | 装配 |
| prompt 宣称 | 零工具宣称（不存在的工具绝不许诺） | 工具说明段完整 |
| 产出 | 叙事大纲文本 | spec 落盘 → 编译 → 收尾 |

### 3.3 人机协同的三条路径

1. **planConfirm 确认卡**（声明式兜底）：Plan 轮输出命中声明 patterns（「请确认大纲」）→ 渲染确认按钮 → 点击后**自动切 Build + 启动执行**（`awaitingPlanConfirm` 状态机）；
2. **request_build_permission 提权卡**：模型在只读档主动申请写权限 → 审批卡批准后自动切 Build 无缝执行；
3. **UI 手动切换**：顶部 Plan/Build 随时切换（切换后在途流脱钩后台续跑，回切无缝续接）。

### 3.4 修订流（剧本 B）

对已生成 deck 说「第 3 页拆成两页」→ agent `edit_file` 页级替换 spec（diff 卡可见）→ 重调 `compile_deck` → 工作台预览即时更新。

---

## 四、slide-spec 速览

```jsonc
{
  "version": 1,
  "deckId": "launch-2026",
  "meta": { "title": "…", "author": "…", "audience": "…" },
  "theme": "auto",              // auto | light | dark
  "style": "swiss",             // classic（缺省）| swiss | editorial | dark-tech
  "transition": "fade",         // fade（缺省）| push | wipe | none
  "pages": [
    { "layout": "title", "title": "…", "subtitle": "…", "notes": "…" },
    { "layout": "bullets", "title": "…", "bullets": ["…"], "notes": "…",
      "animations": [           // 可选；未声明时按布局自动编排
        { "target": "title", "effect": "fade", "trigger": "onClick" },
        { "target": "content", "effect": "wipeUp", "trigger": "afterPrevious", "delayMs": 150 }
      ] },
    { "layout": "image", "title": "…", "notes": "…",
      "image": { "src": "assets/arch.png", "caption": "架构", "position": "right" } }
    // … 全部 10 布局见 pptSpec.ts；每页 notes 必配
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
| `write_file` / `edit_file` | — | ✓ | spec 写作与页级修订 |
| `run_command` | — | ✓ | 生成配图（Python 等）等高级操作 |
| `compile_deck` | — | ✓ | spec → html + pptx 确定性编译 |
| `generate_image` | — | ✓ | SVG 矢量描述 → PNG（零外部环境依赖） |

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

> 与 analytics / design 的 rootless 惯例不同，本包**发布根出口 `.`**——第三方安装器从 plugins 目录 `resolve(裸包名)` 加载根入口（服务端安全定义）。详见 [docs/app-integration-guide.md](../../docs/app-integration-guide.md) §4.11 例外说明。

---

## 八、目录结构

```
src/
├── pptSpec.ts            slide-spec 模型：类型 / 10 布局 / 清单式校验
├── prompt.ts             系统提示词：方法论 + spec 规范 + 风格节奏指引（装配同源拼接）
├── manifest.ts           完整客户端契约（工作台插槽 + 工具渲染器 + planConfirm）
├── manifestMeta.ts       纯元数据（服务端安全出口）
├── clientContract.ts     纯数据客户端契约（npm 安装形态消费）
├── deliverable.ts        交付物契约（finish_task 终态语义 + 证据标记）
├── clientRuntime.ts      插件 IIFE 入口（clientEntry 声明的浏览器入口）
├── install.ts            npm 安装根出口（服务端安全定义，工具随定义自带）
├── index.ts              内置形态静态定义（defineApp）
├── client/PptWorkspace   工作台：deck 列表 + 多 deck 切换 + HTML 放映 + pptx 下载
├── shims/                react / jsx-runtime 运行时桥（与宿主共用同一 React 实例）
└── server/
    ├── index.ts          工具装配（同源判定的 readonly/full 双档）
    ├── compileDeck.ts    门面：沙箱落盘编译 + 配图资产解析
    ├── deckHtml.ts       HTML 渲染器（风格档 CSS 变量、横向翻页、演讲备注）
    ├── deckPptx.ts       PPTX 构建（pptxgenjs，风格几何参数化）
    ├── slideMotion.ts    动效后处理（切页 transition + 元素 timing 树注入）
    ├── imageGen.ts       generate_image：SVG 矢量描述 → sharp 栅格化 PNG
    └── dispatchAction.ts 动作网关：deck_status 三件套状态投影
```

---

## 九、许可

MIT

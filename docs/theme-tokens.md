# 主题 Token 体系与迁移映射表

## 事实来源在哪

| 层 | 文件 | 职责 |
|---|---|---|
| **契约（唯一事实来源）** | `packages/ginkgo-components/src/styles/theme.css` | 全部颜色 / 动效 / 微光 token，亮暗双套 + **打印纸张主题**，keyframes。**纯 CSS，零 Tailwind 依赖** |
| **Tailwind 适配层** | `packages/ginkgo-components/src/styles/tailwind.css` | 把 token 登记进 Tailwind 命名空间（`@theme inline`），产出 `bg-brand-solid`、`duration-panel`、`shadow-glow-gold` 等类名 |
| **宿主装配** | `src/app/globals.css` | 只做装配：`@import` 上面两个 + `@custom-variant dark` + 打印导出 + 滚动条等壳层专属样式。**不含任何颜色字面量** |

> 为什么契约不在宿主：应用包（`packages/apps/*`）与能力包（`packages/ginkgo-components`）都要消费同一套语义 token，而依赖方向是「壳 → 应用 → 能力 → 协议」。契约住在能力包，宿主与应用包都只是消费者。VitePress 文档站、第三方宿主、非 React 页面同样可以直接 `@import "@ginkgolab/components/styles/theme.css"` 复用同一套皮肤。

业务代码**禁止**出现 `bg-slate-50` / `text-blue-600` 这类具体色板类（eslint `no-restricted-syntax` 会直接报错），一律使用下表 token 类。

暗色模式跟随系统 `prefers-color-scheme`（无手动开关），亮暗两套值都在 `theme.css` 里。

---

## 定调由来

三个候选方向（A 青玉点墨 / B 秋金徽记 / C 金绿共生）的完整视觉对照、亮暗双模预览与动效试验台，
见归档页 [主题定调对照](/design/theme-directions.html)（评审存档，非现行规范）。
最终落地为 C，并按 A→B 两步实施：先换青玉结构色，再叠金色签名层。

> 一句话结论：**金不能当结构色**（亮金白底对比度仅 ~1.9:1，且与 warning 抢语义），
> **绿必须沉到墨玉**（否则读成运维监控绿）。二者分工后才是完整品牌语言。

## 色彩角色：谁承担什么

这是整套主题的核心约定，**改主题前先读这一节**。

| 角色 | 色相 | 承载 | 绝不用于 |
|---|---|---|---|
| **品牌层 `brand`** | 青玉 jade（oklch hue 172） | 主按钮、选中态、焦点环、链接、激活页签、图表主序列 | 大面积装饰底纹 |
| **签名层 `gold`** | 秋金（oklch hue 78） | logo、成就徽章、活跃指示条、CTA 悬停微光、思考态流光 | **主按钮底、正文文字、错误/警示** |
| **状态层** | info 245 / success 152 / warning 85 / danger 22 | 提示条、成功失败警告、数据源类型区分 | 交互强调（那是 brand 的活） |
| **中性层** | 微暖石墨（hue 100~170，chroma ≤0.015） | 表面、墨色、边框 | 承载语义 |

两条硬约束（写在这里是为了防止下次又被"顺手"破掉）：

1. **金色永不做结构色。** 亮金（oklch 74%）在白底对比度仅约 1.9:1，既不能当正文也不能当按钮底配白字。它只做徽章、渐变、高光、微光。
2. **绿色不许发荧光。** 品牌青玉固定 `oklch(42% 0.072 172)`（暗色 `oklch(64% 0.072 172)`）：明度压到 42% 才能承载白字（对比度约 7:1），chroma 压到 0.072 才不会读成"运维监控绿"。

`success` 特意从 emerald(165) 挪到草绿(152)，与青玉(172) 拉开 20°，靠**色相 + 明度**双重区分：成功是"亮草绿"，品牌是"深青玉"。

---

## 中性阶梯

| 场景 | token 类 |
|---|---|
| 应用画布 | `bg-surface-page` |
| 卡片 / 侧栏 / 弹窗 | `bg-card` |
| 内嵌凹槽井 / 表头 | `bg-surface-sunken` |
| 微填充 hover | `bg-surface-subtle` / `hover:bg-muted` |
| 浮起层 / 进度槽 / 气泡底 | `bg-surface-raised` |
| 激活态页签 | `bg-surface-active` |
| 常暗面板（DevTools 等） | `bg-surface-inverse text-surface-inverse-foreground` |
| 默认边框 | `border-border` |
| 更弱分隔 | `border-border-subtle` |
| 更强边框 / 虚线框 | `border-border-strong` |
| 主文字 | `text-foreground` |
| 次级强调 | `text-foreground-strong` |
| 次级说明 | `text-foreground-subtle` |
| 辅助文字 | `text-muted-foreground` |
| 占位 / 图标 / 时间戳 | `text-foreground-faint` |
| 焦点环 | `focus:ring-ring` |

## 品牌层（青玉）

| 档位 | 类名 | 典型用法 |
|---|---|---|
| 浅底 | `bg-brand-soft` | 选中行底色 |
| 浅底 hover | `hover:bg-brand-soft-hover` | |
| 浅底强 | `bg-brand-soft-strong` | 徽章、强调块 |
| 边框 | `border-brand-border` | |
| 边框强 | `border-brand-border-strong` | 输入框聚焦、当前项描边 |
| 文字 | `text-brand-fg` | 链接、激活文字、图标 |
| 文字强 | `text-brand-fg-strong` | |
| 实心 | `bg-brand-solid` | **主按钮、发送键** |
| 实心 hover | `hover:bg-brand-solid-hover` | |
| 实心文字 | `text-brand-on-solid` | 搭实心底 |
| 连续刻度 | `bg-brand-scale-1..4` | 热力图 |

## 签名层（秋金）

| 档位 | 类名 | 典型用法 |
|---|---|---|
| 浅底 | `bg-gold-soft` | 成就徽章底 |
| 边框 | `border-gold-border` | 徽章描边、思考态徽章 |
| 文字 | `text-gold-fg` | 成就文字（深琥珀金，白底可读） |
| 实心 | `bg-gold-solid` | 活跃指示点、迷你标记 |
| 实心文字 | `text-gold-on-solid` | |
| 连续刻度 | `bg-gold-scale-1..4` | 金牌梯队 |

金色当前只有**三个**真实消费者，这是刻意的：活跃指示条（会话选中）、思考态流光、金牌徽章（`rank-1` 直接别名到 gold）。
新增金色用法前先问：它是「签名」还是只是「想加点颜色」？

## 状态色

每个色相十档（以 `info` 为例，替换前缀即可）：`*-soft` / `*-soft-hover` / `*-soft-strong` / `*-border` / `*-border-strong` / `*-fg` / `*-fg-strong` / `*-solid` / `*-solid-hover` / `*-on-solid`。

色相前缀：`info`（灰蓝，**纯信息提示专用**）、`success`（草绿）、`warning`（琥珀）、`danger`（砖红）、`indigo` / `sky` / `violet`（数据源类型等区分色）。

**实心底文字一律配对 `*-on-solid`，禁止 `text-white`**（`src/lib/ui-contract.test.ts` 拦截；黑场 `bg-black` / `bg-surface-inverse` 豁免）。on-solid 亮暗双套自适应：
`brand` 亮白字/暗深字自动翻转；`success` / `warning` 亮暗均为深字（58~64% 明度的实心底压不住白字——亮色 warning 白字仅 3.70:1）；
`danger` / `info` 亮暗保持白字（≥4.5:1）。调整实心底明度时跑 `src/lib/theme-contrast.test.ts` 验证。

> **迁移说明**：历史上 `info` 被借来当交互强调色（发送键、激活页签、选中项、链接全用它）。定调后这些位置全部归还给 `brand`，`info` 只保留给真正的中性信息提示（如 `Toaster` 的 info 类型）。新增交互强调请直接用 `brand-*`。

## 竞技排行/梯队色阶（Rank Tiers）

| 梯队 | soft | border | fg | solid |
|---|---|---|---|---|
| 第 1 名 / 金牌 (`rank-1`) | `bg-rank-1-soft` | `border-rank-1-border` | `text-rank-1-fg` | `bg-rank-1-solid` |
| 第 2 名 / 银牌 (`rank-2`) | `bg-rank-2-soft` | `border-rank-2-border` | `text-rank-2-fg` | `bg-rank-2-solid` |
| 第 3 名 / 铜牌 (`rank-3`) | `bg-rank-3-soft` | `border-rank-3-border` | `text-rank-3-fg` | `bg-rank-3-solid` |

`rank-1` 是 `gold` 的**别名**（`--rank-1-*: var(--gold-*)`）——金牌就是金色，
不在调色板里存第二份副本。改金色即改金牌。

## 图表色板

`--chart-1` ~ `--chart-6`（亮暗同值），图表组件通过 CSS 变量读取，禁止再硬编码十六进制。

序列为**青玉 → 靛墨 → 秋金 → 苔绿 → 砖红 → 冷青灰**：冷（1/2）暖（3/5）交替，保证 6 序列在灰度打印下也能区分。

---

## 动效体系

全站时长只有四档，缓动只有两条。**不要在组件里写裸 ms 值**（`src/lib/ui-contract.test.ts` 会拦 `duration-150` 这类数字档）。

| token | 值 | Tailwind 类 | 用在哪 |
|---|---|---|---|
| `--dur-1` | 120ms | `duration-quick` | 按压 scale、勾选、开关 |
| `--dur-2` | 200ms | `duration-base` | hover 底色/边框/文字色 |
| `--dur-3` | 280ms | `duration-panel` | 卡片面板入场、滑块位移、展开收起 |
| `--dur-4` | 460ms | `duration-brand` | 品牌级慢过渡（叶脉生长、首屏序列这类一次性的仪式感） |
| `--motion-ease-out-quint` | `cubic-bezier(.22,1,.36,1)` | `ease-out-quint` | 全部位移与出场 |
| `--motion-ease-inout` | `cubic-bezier(.4,0,.2,1)` | `ease-inout` | 双向过渡：滑块、光带、颜色往返 |

`transition` 不带时长时的默认值已被校准为 **200ms + quintic**，所以组件里写 `transition-colors` 就已经在体系内，不必逐个补 `duration-*`。

### 现成动效类

| 类名 | 效果 |
|---|---|
| `animate-surface-appear` | 卡片/消息/弹层入场：translateY 6px + scale .993 → 1，280ms |
| `animate-sheen` | 思考态流光：金色光带 2.1s 斜向扫过（套在胶囊/条形上即可） |
| `stream-caret` | 流式文字光标：1.05s 步进闪烁，品牌青玉 |

### 微光（直接加光，不改变布局）

| 类名 | token | 当前消费者 |
|---|---|---|
| `glow-brand` / `shadow-glow-brand` | `--glow-brand` | 主 CTA hover、发送键 |
| `glow-gold` / `shadow-glow-gold` | `--glow-gold` | 排行榜金牌徽章 |

微光全部用 `oklch(... / alpha)` 写成，随主题色自动变化——**禁止在组件里写死 `rgba(0,0,0,.2)`**。
`logo-glow` 用 `color-mix(in oklch, var(--gold-solid) 22%, transparent)` 派生，同样不写死金色。

> **只保留有消费者的档位**。上一版曾提供 strong 档与 `--glow-focus`，长期零引用；
> 按「第三个用例出现前不要泛化」删掉了——需要时再加，别预置空转的 API。

`prefers-reduced-motion: reduce` 时全站动画/过渡被压到 0.01ms，已在 `theme.css` 兜底。

---

## 投影与层级（elevation & z-index）

### 投影阶梯

`theme.css` 定义五档投影（亮暗双套：暗色黑底吃阴影，各档加深），`tailwind.css`
适配层**覆写 Tailwind 默认** `shadow-xs..xl` —— 组件里写 `shadow-md` 就在消费
token，主题想整体换阴影风格（如弹层带品牌色温）只改 theme.css 一处：

| token | 用在哪 |
|---|---|
| `--shadow-elev-xs` | input/textarea/switch 滑块等轻件 |
| `--shadow-elev-sm` | hover 浮起的小卡 |
| `--shadow-elev-md` | 自绘浮层面板（select/dropdown/popover） |
| `--shadow-elev-lg` | toast 轻提示 |
| `--shadow-elev-xl` | 模态（dialog/dialog-plain/drawer） |

微光（`--glow-*`）不在投影阶梯内——那是签名层的「加光」，语义不同。

### z-index 层级表（三档，禁止裸数字）

| token | 值 | 用在哪 |
|---|---|---|
| `--z-panel` | 20 | in-place 浮层面板（select/dropdown-menu/popover） |
| `--z-modal` | 50 | 模态层（dialog/dialog-plain/drawer 的 portal 与 overlay）；**portal 化弹层也归此档**（select-radix/tooltip 内容经 Portal 挂 body，须压过模态） |
| `--z-toast` | 60 | Toaster 轻提示（浮于模态之上） |

判据：**in-place 面板 → panel；Portal 到 body 的浮层 → modal**（Portal 脱离了
宿主 stacking context，必须用 modal 档才能压过模态层）。

组件一律写 `z-[var(--z-panel)]` 形式（`ui-contract` 守卫拦裸数字）；新增层级
先进本表再消费，别在组件里发明第四档。

### 焦点环（两档宽度，单一色源）

色源统一走 `--ring`（品牌焦点环青玉）：标准控件（input/checkbox/switch/button）
用 `focus-visible:ring-3 focus-visible:ring-ring/50`，小控件与触发器
（select 触发器 h-7、dropdown/popover/pagination/accordion 行）用
`focus-visible:ring-2 focus-visible:ring-ring/50`。`ring-brand-fg/*` 旁路已由
守卫拦截——别再加。

---

## 微字号档（排印）

全站微字号只有两档，**禁止再写 `text-[Npx]` 定值**——px 不随用户浏览器字号缩放，
且 <10px 低于桌面文字下限（`src/lib/ui-contract.test.ts` 拦截）：

| token 类 | 值 | 用在哪 |
|---|---|---|
| `text-2xs` | 0.625rem（10px） | 徽章、元数据（时间戳/消息数/模型计数）——文字下限 |
| `text-11` | 0.6875rem（11px） | 现有密度档，仅 px→rem 换单位 |

10px 以下的视觉降级用**降低对比**表达（`text-foreground-faint` 起步即 4.5:1），
不再靠缩小字号。

---

## 应用包如何用主题（以及如何换肤）

应用包**不需要 import 任何东西**——颜色是运行期自定义属性，天然从宿主继承。三条扩展路径，从轻到重：

### A. 级联覆盖（局部换肤）

在任意容器上重写 token，子树自动继承：

```tsx
<div style={{ "--brand-solid": "oklch(52% 0.12 265)" } as React.CSSProperties}>
  …这片区域内的 bg-brand-solid 全变
</div>
```

### B. 强调色别名（推荐给应用包）

应用包只依赖 `--app-accent-*` 这一层，不直接绑死 `brand`：

```tsx
<div data-app-accent="gold">   {/* 或 info | violet | danger */}
  <button className="bg-app-accent text-app-accent-fg">主操作</button>
  <span className="text-app-accent-text">链接</span>
</div>
```

可用的别名：`app-accent` / `-hover` / `-fg` / `-soft` / `-soft-hover` / `-border` / `-text`。

### C. 整主题替换（第三方宿主）

在引入契约之后覆盖 `:root` 即可，不必改 `theme.css` 里的任何一行——契约是纯运行期变量，不参与构建期计算。

---

## 迁移映射表（旧硬编码 → token）

| 旧写法（亮 / 暗） | token 类 |
|---|---|
| `bg-slate-50 dark:bg-slate-950`（画布） | `bg-surface-page` |
| `bg-white dark:bg-slate-900` | `bg-card` |
| `bg-slate-50 dark:bg-slate-950`（输入框/凹陷井） | `bg-surface-sunken` |
| `bg-white dark:bg-slate-950`（激活页签） | `bg-surface-active` |
| `bg-slate-100 dark:bg-slate-800` | `bg-muted` / `hover:bg-muted` |
| `bg-slate-200 dark:bg-slate-700` | `bg-surface-raised` |
| `bg-slate-950 text-slate-100`（常暗面板） | `bg-surface-inverse text-surface-inverse-foreground` |
| `border-slate-200 dark:border-slate-800` | `border-border` |
| `border-slate-100 dark:border-slate-800` | `border-border-subtle` |
| `border-slate-300 dark:border-slate-700` | `border-border-strong` |
| `text-slate-900 dark:text-slate-100` | `text-foreground` |
| `text-slate-800 dark:text-slate-200` | `text-foreground-strong` |
| `text-slate-700/600 dark:text-slate-300` | `text-foreground-subtle` |
| `text-slate-500 dark:text-slate-400` | `text-muted-foreground` |
| `text-slate-400 dark:text-slate-500/600` | `text-foreground-faint` |
| `bg-blue-600 hover:bg-blue-700 text-white`（主按钮） | `bg-brand-solid hover:bg-brand-solid-hover text-brand-on-solid` |
| `bg-blue-50 dark:bg-blue-950/40` | `bg-info-soft`（若为交互强调则用 `bg-brand-soft`） |
| `text-blue-600 dark:text-blue-400` | `text-info-fg`（若为交互强调则用 `text-brand-fg`） |
| `focus:ring-blue-500` | `focus:ring-ring` |

## 打印导出

打印/导出 PDF 是**另一套 token 取值**，住在 `theme.css` 的 `@media print` 块里（不是宿主）：
纸张一律亮色、文字整体压深一档（灰度与喷墨会损失浅色），配色由 `--paper-bg / --paper-fg / --paper-border` 驱动。

宿主 `globals.css` 的 `@media print` 只承担版式：解除高度约束、只保留目标看板、防跨页断裂。

> 为什么强制这条边界：历史上这段 token 重置曾写在宿主里，迁移主题时**漏改**，
> 导致打印稿一直用着上一版冷灰调色板。`src/lib/theme-contract.test.ts` 现在断言
> 宿主 CSS **零颜色字面量**（含打印块），这类漂移不会再发生。

主题相关守卫现有三道（`pnpm test` 常驻）：

| 守卫 | 拦什么 |
|---|---|
| `theme-contract.test.ts` | 契约结构：宿主零颜色字面量、亮暗双套、应用包取色路径 |
| `theme-contrast.test.ts` | token 对比度回归：亮暗 34 个文字/表面组合 ≥4.5:1（oklch→WCAG 精确换算，改 token 即时验证） |
| `ui-contract.test.ts` | 源码扫描：实心语义底禁 `text-white`、禁 <10px 定值字号、禁裸 ms 时长（黑场豁免） |

# 界面设计评审修复方案（Apple HIG 视角）

> 依据：2026-12-09 两轮设计评审（宿主壳 + 子包/弹层族）。
> 对比度数字均由 `theme.css` 的 oklch token 经 OKLab → sRGB → WCAG 公式精确换算，非截图估算。
> 评审限制：暗色态基于 token 值核算（浏览器无法模拟 `prefers-color-scheme`），亮色态有实拍截图。

## 总览

| 批次 | 编号 | 问题 | 严重度 | 预估 | 依赖 |
|---|---|---|---|---|---|
| P0 无障碍硬伤 | F1 | 会话行键盘不可达 | Critical | 0.5h | 无 |
| P0 | F2 | 悬浮按钮 hover 独占显形 + 16px 命中区 | Critical | 1h | 无 |
| P1 token 级修复 | F3 | `foreground-faint` 3.4:1 用于 10px 小字 | High | 0.5h | 无 |
| P1 | F4 | `text-[9px]` ×6 低于下限 | High | 0.5h | F6（用新档位） |
| P1 | F5 | `text-white` 配 `bg-brand-solid` ×12（暗色 3.25:1） | High | 1h | 无 |
| P1 | F6 | px 定值微字号不随用户字号缩放（431 处） | High | 2h | 无 |
| P2 弹层族收拢 | F7 | 手搓弹层缺焦点陷阱/初始焦点/滚动锁 | High | 4h | 新原语 |
| P2 | F8 | lightbox 族无障碍不一致 | Medium | 1h | 无 |
| P2 | F9 | 破坏性确认双轨制（`window.confirm`） | Medium | 1h | 无 |
| P3 版式与文案 | F10 | Markdown 标题尺度倒挂 | Medium | 0.5h | 无 |
| P3 | F11 | 裸 ms 时长 ×11 | Low | 0.5h | 无 |
| P3 | F12 | 双预算指示去重 | Low | 0.5h | 无 |
| 护栏 | G1 | token 对比度回归测试 | — | 1h | F3 后 |
| 护栏 | G2 | 源码扫描测试（text-white/9px/裸 ms） | — | 1h | F4/F5/F11 后 |

总计约 **3.5~4 人日**。P0+P1 修完即可解除 Critical 评级；P2 完成后弹层族收敛为两种受控形态。

---

## P0 无障碍硬伤

### F1 · 会话行键盘不可达（Critical）

**证据**：`src/components/chat/SessionListItem.tsx:64-68` — 整行 `div onClick`，无 `role`/`tabIndex`/键盘处理。键盘用户无法切换会话（核心导航），读屏用户听到的是无语义文本堆。
**依据**：HIG `accessibility.md › Speech`「让用户仅用键盘即可导航与操作应用」。

**修复**（SessionListItem.tsx）：

```tsx
<div
  role="button"
  tabIndex={0}
  onClick={() => onSelect(session.id)}
  onKeyDown={(e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(session.id);
    }
  }}
  aria-current={isActive ? "true" : undefined}
  data-streaming={...}
  className={...}
>
```

要点：
- `aria-current="true"` 替代纯视觉选中态，读屏可感知当前会话；
- 行内已有嵌套按钮（置顶/重命名/删除），`role="button"` 包嵌套控件是务实的过渡方案——若后续重构列表，升级为 `role="listbox"` / `role="option"` + `aria-selected` 的标准组合；
- 编辑态 `input` 已有独立焦点行为，不受影响。

**验证**：Tab 逐行聚焦 → Enter 切换会话；读屏（VoiceOver）朗读会话标题与「当前」状态。

### F2 · 悬浮按钮 hover 独占显形 + 16px 命中区（Critical）

**证据**：`SessionListItem.tsx:155-178` — 置顶/重命名/删除按钮均为 `opacity-0 group-hover:opacity-100`，键盘聚焦时仍不可见（无 `group-focus-within`）；`p-0.5` + 12px 图标 = 16px 命中区，低于桌面最低 20×20pt。全库同模式共 8 处。
**依据**：HIG `accessibility.md › Mobility` 控件尺寸表「macOS 最低 20×20 pt」；`accessibility.md › Vision`「不依赖任何单一方式传递信息」。

**修复**（类名三件套，8 处统一套用）：

```tsx
// 1) 显形：hover 之外补键盘路径
className={`p-1.5 -m-1 rounded transition-opacity
  ${isPinned ? "opacity-90 group-hover:opacity-100 ..."
    : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring ..."}
`}
```

- `p-0.5 → p-1.5 -m-1`：命中区 12+12=24px（≥20px 达标），负外边距抵消布局位移；
- `group-focus-within:opacity-100 focus-visible:opacity-100`：Tab 进入行内即显形；
- `focus-visible:ring-2 ring-ring`：键盘焦点环（桌面必备，HIG `color.md › Desktop` keyboardFocusIndicatorColor 语义的 web 对应物）。

其余 7 处同模式位置（执行时用 `grep -rn "opacity-0 group-hover:opacity-100" src packages/apps --include="*.tsx"` 全量枚举，排除纯装饰元素后逐一处理）。

**验证**：纯键盘走查——Tab 到会话行 → 行内按钮显形且可见焦点环 → Enter/Space 触发；触屏无回归（点击区变大只会更好）。

---

## P1 token 级修复（一处改，全站生效）

### F3 · `foreground-faint` 对比度不足 AA（High）

**证据**：`packages/ginkgo-components/src/styles/theme.css:53`（亮 `oklch(62.8% 0.014 150)` = **3.43:1**）、`:331`（暗 `oklch(50.7% 0.014 150)` = **3.42:1**）。token 注释自认 3.43:1，却被用于 67 处 `text-[10px] text-foreground-faint`（时间戳/消息数/模型计数）——「小字 + 低对比」叠加。HIG 门槛：≤17pt 文字需 4.5:1。

**修复**（theme.css 两行 + 注释）：

```css
/* 亮色（:53） */
--foreground-faint: oklch(56% 0.014 150);   /* 4.52:1，占位/辅助图标/时间戳 */
/* 暗色（:331） */
--foreground-faint: oklch(60% 0.014 150);   /* 5.04:1 */
```

- 已验证：56%/60% 两值分别对亮画布（99.2%）与暗画布（14.5%）过 4.5:1；
- 打印块的 faint（52%）已达标，不动；
- 视觉影响：侧栏时间戳、消息计数会略微变深——这是**修正**而非劣化，截图前后对比确认即可。

**验证**：G1 护栏测试（见下）+ 亮暗双模截图对比。

### F4 · `text-[9px]` 低于一切平台下限（High）

**证据**：6 处 — `ModelSwitcher.tsx:295,336,373,379`、`SettingsModal.tsx:1263,1268`。桌面最低 10px。

**修复**：
- `text-[9px]` → `text-2xs`（F6 新档位，10px）；
- 顺带修正徽章上的 `py-0.2`（非标间距 0.05rem）→ `py-0.5`；
- 「思考」「自定义」「Nk」等徽章语义靠文字 + 图标（Sparkles）承载，字号提升不会破版式，逐个截图确认。

### F5 · `text-white` 配 `bg-brand-solid` ×12，暗色失效（High）

**证据**：亮色 brand-solid（oklch 42%）+ 白字 = 8.0:1 ✓；**暗色 brand-solid 是亮青玉（oklch 64%），白字只剩 3.25:1 ✗**。token 体系备有 `text-brand-on-solid`（暗色自动改深字，6.11:1 ✓），应用包未用别名。
**依据**：HIG `dark-mode.md › Dark Mode colors`「拥抱随外观适配的颜色……避免硬编码色值」。

**修复**（12 处机械替换 `text-white` → `text-brand-on-solid`）：

| 文件 | 行 |
|---|---|
| `packages/apps/app-analytics/src/client/ComponentCatalogModal.tsx` | 54 |
| `packages/apps/app-analytics/src/client/CrossSourceSettings.tsx` | 277, 315, 523 |
| `packages/apps/app-analytics/src/client/MethodologyModal.tsx` | 105, 137 |
| `packages/apps/app-general/src/client/browser/BrowserView.tsx` | 503 |
| `packages/apps/app-ppt/src/client/StyleLibraryModal.tsx` | 45 |
| `packages/apps/app-ppt/src/client/StyleCatalogView.tsx` | 102 |
| `packages/apps/app-ppt/src/client/StylePreviewCard.tsx` | 168 |
| `packages/apps/app-ppt/src/client/StyleDetailDialog.tsx` | 191 |
| `packages/apps/app-video/src/client/panels/VariablesPanel.tsx` | 29 |

同时扫一遍宿主 src 是否有同模式（执行时 grep）。lightbox 黑底白字是豁免场景，加注释说明（见 F8）。

**验证**：暗色模式下打开模型选择器/组件目录/风格库截图，按钮文字清晰；G2 护栏防回潮。

### F6 · px 定值微字号不随用户字号缩放（High）

**证据**：`text-[9px]`(6) / `text-[10px]`(259) / `text-[11px]`(322) 共 431 处为固定 px——用户调大浏览器字号（`html` 根字号）时这些字纹丝不动；`text-xs` 等 rem 档会正常跟随。
**依据**：HIG `layout.md › Adaptability`「Be prepared for text-size changes」；`accessibility.md › Vision › Support larger text sizes`。

**修复**（两阶段）：

阶段一（机械替换，零视觉变化，恢复可缩放性）：
1. 在能力包 `tailwind.css` 的 `@theme inline` 登记两个新字号档：

```css
--text-2xs: 0.625rem;            /* 10px：徽章/元数据下限 */
--text-2xs--line-height: 1rem;
--text-11: 0.6875rem;            /* 11px：现有密度档，仅换单位 */
--text-11--line-height: 1.0625rem;
```

2. codemod 映射：`text-[9px]→text-2xs`、`text-[10px]→text-2xs`、`text-[11px]→text-11`。

阶段二（可选，收敛微字号刻度 9/10/11 → 10/12 两档）：
- `text-11` 的 322 处逐步并入 `text-xs`（12px），只在空间确实受限处保留。阶段二改动可见，需逐屏截图评审，不与本方案强绑定。

**验证**：浏览器字号调到 20px，界面全部文字等比放大、无溢出断裂；`grep -rn "text-\[[0-9]px\]"` 归零（阶段一后）。

---

## P2 弹层族收拢

现状盘点：Radix `Dialog` 原语（宿主 6 处 + analytics 2 处，质量好）｜手搓遮罩（ppt ×2）｜lightbox（video ×1、general ×1）｜全屏面板（AnalysisCanvas）。**没有抽屉形态**；若日后引入（如数据源设置侧滑化），必须先在能力包建原语，禁止应用包手搓。

### F7 · 手搓弹层缺焦点陷阱 / 初始焦点 / 滚动锁（High）

**证据**：`StyleLibraryModal.tsx` / `StyleDetailDialog.tsx`（app-ppt）有 Escape、`aria-modal`、`aria-label`、点外关闭（基础分拿到），但 Tab 会穿透到遮罩后的背景内容、打开时焦点不移入（读屏感知不到弹层打开）、背景可滚动。手搓原因是插件 IIFE 约束（不能依赖 Radix compound 形态）——约束成立，手搓也要做全。
**依据**：HIG `modality.md`：模态视图将交互限制在单一任务内。

**修复**：在 `@ginkgolab/components` 新增**零 Radix 依赖**的 `dialog-plain` 原语：

```tsx
// packages/ginkgo-components/src/ui/dialog-plain.tsx（约 80 行）
// 职责：overlay + focus trap（Tab 循环）+ 初始焦点（[data-autofocus] 或面板）
//      + body scroll lock（记录并还原 overflow）+ Escape + 点击遮罩关闭
// API：<PlainDialog open onClose label scrimClassName?> {children}
```

- 登记三件套：`exports` / `publishConfig.exports` / tsup entry（对齐 AGENTS.md 组件包规约）；
- 配 `dialog-plain.test.tsx`：焦点循环、Esc 关闭、滚动锁还原、aria 断言；
- StyleLibraryModal / StyleDetailDialog 换用，删除各自的手写 Esc effect 与遮罩 div；
- 遮罩浓度借此统一：对话框默认 `bg-black/25`（与 Radix 原语一致）；lightbox 例外保持 `/80`（媒体观看场景）。

**验证**：打开风格库 → 连按 Tab 焦点不逃逸 → Esc 关闭后焦点回到触发按钮；背景滚动被锁。

### F8 · lightbox 族无障碍不一致（Medium）

**证据**：
- `SnapshotLightbox.tsx`（app-video）：有 Esc + ←/→（全族最佳）但无 `role="dialog"`/`aria-modal`；控件硬编码 `text-white/80` / `hover:bg-white/10`；
- `BrowserView.tsx:578-585`（app-general）：无 Esc，关闭按钮无 `aria-label`。

**修复**：
- 两处补 `role="dialog" aria-modal="true" aria-label="截图预览"`；
- BrowserView 补 Escape 监听 + 关闭按钮 `aria-label="关闭大图"`；
- 配色 token 化：`bg-black/80 → bg-surface-inverse/85`、`text-white/80 → text-surface-inverse-foreground`（`surface-inverse` 本就是「常暗面板」语义，亮暗自动适配）；媒体区的黑底白字如保留，加一行注释声明豁免理由（黑场看图，对比 21:1）。

### F9 · 破坏性确认双轨制（Medium）

**证据**：工作区删除用原生 `window.confirm`（`ChatSidebar.tsx:300`），会话删除用带 destructive 样式的 Dialog（`ChatSidebar.tsx:855-893`）。同屏两种模态语言。

**修复**：把现有「待删除会话」Dialog 状态机泛化：

```tsx
const [pendingDelete, setPendingDelete] = useState<
  { kind: "session"; id: string; title: string } | { kind: "workspace"; id: string; name: string } | null
>(null);
```

一个 Dialog 按 `kind` 切换标题/正文/确认回调，`handleConfirmDelete` 分发到两个删除动作。文案保持现状（含「删除后无法恢复」）。若后续还有第三处破坏性确认，再把 Dialog 抽成 `ConfirmDialog` 进组件包。

**验证**：删除工作区走样式化弹窗；Esc/取消不删；确认才删。

---

## P3 版式与文案打磨

### F10 · Markdown 标题尺度倒挂（Medium）

**证据**：`MarkdownContent.tsx:78-94` — 正文 14px（`text-sm`），h3/h4 却是 12px（`text-xs`）：字号说「从属」、字重说「统领」，信号打架。

**修复**（rem 值，随 F6 体系可缩放）：

| 级别 | 现状 | 改为 |
|---|---|---|
| h1 | text-base(16) bold | 不动 |
| h2 | text-sm(14) bold | `text-[0.9375rem]`(15px) font-bold |
| h3 | text-xs(12) semibold | `text-sm`(14px) font-semibold |
| h4 | text-xs(12) medium | `text-sm`(14px) font-medium |

### F11 · 裸 ms 时长 ×11（Low）

违反自家「不要写裸 ms」动效规约。映射规则：`150→duration-base`（弹层入场）、`200→duration-base`、`300→duration-panel`（面板/宽度过渡）。

| 文件:行 | 现值 | 改为 |
|---|---|---|
| `MessageList.tsx:1270` | duration-150 | duration-base |
| `ContextUsageIndicator.tsx:95` | duration-300 | duration-base |
| `AppSwitcher.tsx:99` | duration-200 | duration-base |
| `AppSwitcher.tsx:109` | duration-150 | duration-base |
| `ChatSidebar.tsx:429` | duration-200 | duration-base |
| `AppStoreModal.tsx:634` | duration-150 | duration-base |
| `ChatDashboard.tsx:413,526` | duration-300 | duration-panel |
| `AnalysisCanvas.tsx:55` | duration-300 | duration-panel |
| `DesignStudioViewer.tsx:468,749` | duration-300 | duration-panel |

### F12 · 双预算指示去重（Low）

**证据**：输入栏同时呈现「14% 上下文」与「消耗 5624.6k tokens」（`ContextUsageIndicator.tsx:95-107`）——同一事实两种度量。

**修复**：进度条 + 百分比留在栏内；「消耗 N tokens」移入 `Hint` tooltip（该组件已具备 tooltip 文案通道，`:54` 的提示串里已有累计值，栏内 `<span>消耗</span>` 一段删除即可）。

---

## 防回归护栏

### G1 · token 对比度回归测试（新建 `src/lib/theme-contrast.test.ts`）

把评审用的 OKLab → sRGB → WCAG 换算移植成测试：

```ts
// 解析 theme.css 的 --foreground* / --brand-fg / --gold-fg / --muted-foreground 等 token，
// 对各自典型表面（background/card/soft）断言 ≥ 4.5:1；
// faint 允许 ≥ 4.5:1（本方案后它就是文字档）。
// 亮色取 :root 块，暗色取 @media (prefers-color-scheme: dark) 块。
```

价值：以后任何调 token 的人，改坏对比度会在 `pnpm test` 当场红，而不是上线后才发现。

### G2 · `theme-contract.test.ts` 扩展三条源码扫描

1. **text-white 回潮**：className 字符串内 `bg-brand-solid|bg-app-accent|bg-primary` 与 `text-white` 共现 → fail（`bg-black`、`bg-surface-inverse` 场景豁免）；
2. **9px 回潮**：`text-[9px]`（及任何 <10px 的 `text-[Npx]`）→ fail；
3. **裸 ms 回潮**：`duration-150|duration-200|duration-300|duration-500` → fail（引导到 `duration-quick|base|panel|brand`）。

---

## 验证清单

1. `pnpm verify`（lint → typecheck → test → build）全绿；
2. 键盘走查：Tab 逐行聚焦会话 → 行内操作显形且有焦点环 → Enter 切换 → 删除弹窗 Esc 可退；
3. 亮/暗双模截图对比（F3/F5/F6 改动面：侧栏、模型选择器、风格库、跨源设置）；浏览器字号 20px 下无断裂（F6）；
4. 读屏抽查（VoiceOver）：会话行朗读「标题 + 当前」；风格库打开可被感知、焦点被捕获；
5. 打印导出一页看板确认 `@media print` token 未受 F3 影响；
6. G1/G2 测试随 `pnpm test` 常驻。

## 执行顺序

```
F1+F2（同文件一次改完）→ F3 → F5（codemod）→ F6 阶段一 → F4（依赖 F6 档位）
→ G1+G2（护栏先行生效，锁住以上成果）
→ F7（原语 + 迁移）→ F8 → F9
→ F10 → F11 → F12
```

P0/P1 全部无跨包依赖，theme.css 改动经 workspace 内联对宿主与应用包即时生效，无需发包。

## 明确不做的事（防止把个性磨平）

- 不动「青玉=结构色 / 秋金=签名色」角色分工与金色三消费者约定；
- 不加暗色手动开关（继续跟随系统，HIG `dark-mode.md` 明确反对 app 级开关）；
- 不为「模板感」加装饰——本设计的安静本身就是论点；
- 微字号密度取向（10/11px 大量使用）是刻意的桌面信息密度选择，只修可缩放性与下限，不做激进合并（阶段二另行评审）。

---

## 执行记录（2026-12-09 实施完毕）

全部 13 项 + 2 道护栏已落地，`pnpm verify`（lint → typecheck → test → build）通过。与方案的差异（执行中发现的新事实）：

| 项 | 实际执行 |
|---|---|
| F5 | 实际修复 **21 处**（方案列 12 处）：新增宿主 7 处（SettingsModal/DatasourceSettings/ChatInput/DashboardPreviewModal 的 brand/danger 实心底）、能力包 6 处（ActionButton 原语三变体、AnalyticsFilterBar、PlanReviewCard ×3、ReactiveSimulator）；另修 FunnelChart 百分比标签压在图表色渐变条上的白字（改 inverse 小胶囊）、ContributionHeatmap tooltip 换配对 token |
| 新增 | 守卫 G1 首跑抓出**存量违规**：亮色 `warning-solid`（62% 琥珀）+ 白字仅 3.70:1 → `--warning-on-solid` 亮色改深字 `oklch(22% 0.05 75)`（4.5:1+），暗色已在本方案内加覆写 |
| F11 | 裸 ms 实际 13 文件 21 处（方案列 11 处）：守卫扫出 duration-500/700（MetricCard/RankingList/GaugeProgress/FunnelChart），映射 `500→brand`、`700→brand` |
| F7 | `dialog-plain` 原语 + 8 个行为测试全绿；app-ppt 补声明 `@ginkgolab/components: workspace:*` 依赖；components 包补 `react-dom` peer |
| F12 | 可见微标移除，累计值保留在 tooltip + sr-only（读屏信息不丢失），测试同步改写 |

验证证据：护栏测试 5/5 绿；受影响组件测试 86/86 绿；浏览器活体验证（7 个会话行 role=button/tabIndex=0/可聚焦、行内聚焦后悬浮按钮 opacity 0→1、侧栏时间戳对比度提升可见、底栏仅剩百分比指示）。

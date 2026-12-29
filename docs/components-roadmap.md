# UI 基座组件规划（@ginkgolab/components）

> 面向「应用平台」定位的组件基座扩容规划。读者为本仓库开发者，中文单份。
> 背景：宿主与应用包一律直连 `@ginkgolab/components/ui/*`，新增可复用 UI 组件统一在该包维护（实现 + 测试 + exports/publishConfig/tsup 三件套同步登记），宿主与应用包不得自持同名实现。

## 现状盘点（2026-12）

| 层 | 现有内容 |
|---|---|
| UI 原语 `src/ui/`（17 个出口） | button、checkbox、radio-group、select / select-radix、slider、tabs / tabs-radix、dialog / dialog-plain、tooltip、hover-tooltip、collapsible、copy-button、hint、skeleton、overlayDismiss（工具） |
| 工具卡 `src/tools/` | ApprovalCard、ModeApprovalCard、DiffViewer、JsonViewer、TerminalViewer |
| 原语 / 布局 | primitives/SlideThumbnails、layout/Root |
| 渲染器 | UiSpecRenderer + UiSpec DSL 校验器 |

**主要缺口**：
- 表单输入类几乎没有（无 input / textarea / switch / 表单字段包装）；
- 反馈类只有 skeleton（无 toast / alert / badge / spinner / progress）；
- 导航与数据展示类空白（无 dropdown-menu / popover / card / table / empty-state）；
- 应用包已出现本可下沉的复合件（如 app-general 的 MarkdownPreview / ArtifactViewer）。

## 组件规划

### P0 — 表单与反馈地基

应用做任何设置页 / 表单 / 操作反馈都绕不开，优先补齐。

| 组件 | 说明 | 备注 |
|---|---|---|
| `input` / `textarea` | 受控文本输入，语义 token 上色，含 disabled / error 态 | 零 Radix 依赖，天然插件可用 |
| `form-field` | label + 控件 + description + error 的包装槽，统一表单排印 | 与 input/textarea 同批落地 |
| `switch` | 开关 | 插件场景需自绘（参考 select 双形态先例） |
| `toast` | 全局轻提示（成功 / 失败 / 信息），应用反馈的标准出口 | 需含宿主挂载点约定 |
| `alert-dialog` | 确认型对话框（删除 / 不可逆操作） | 基于 dialog 复合 |
| `spinner` / `progress` | 加载与进度，补 skeleton 覆盖不了的「进行中」语义 | |
| `badge` | 状态标签（成功 / 警告 / 危险 / 中性） | 纯展示，消费语义 token |

### P1 — 结构与导航

应用页骨架常用件。

- `card`：内容容器（header / body / footer 槽位）
- `separator`：分隔线
- `empty-state`：空态（图标 + 标题 + 引导动作），列表 / 搜索场景刚需
- `dropdown-menu`：动作菜单
- `popover`：可交互浮层（与 tooltip 分工：tooltip 纯展示，popover 可交互）
- `avatar`：用户 / 实体头像
- `alert` / `banner`：页内常驻提示条

### P2 — 数据展示与高级件

**有真实消费者再建**（遵守「别预置空转 API」原则）。

- `table`：轻量数据表（排序 / 空态 / 加载态）
- `accordion`：基于 collapsible 的复合
- `scroll-area`、`kbd`、`breadcrumb`、`pagination`
- `drawer`：侧滑面板（宿主设置中心若复用可下沉）

### P3 — 观察区（暂不建）

日历 / 日期选择器、command palette、resizable panels、carousel、chart 包装。
图表已有 `--chart-*` token 约定，等出现第二个消费者再抽象。

## 配套工程

1. **双形态规矩成文**：涉及 portal / 焦点管理的组件（menu、popover、tooltip 类）必须明确「Radix 版（宿主）+ 自绘版（插件 IIFE）」取舍，写进 `docs/app-integration-guide.md`，不再逐组件临时裁决。
2. **三件套登记守卫**：新增组件同步登记 `exports` / `publishConfig.exports` / tsup entry，`exports-consistency.test.ts` 兜底；新增出口形态时确认守卫覆盖。
3. **组件目录**：本文档维护组件状态清单（稳定 / 实验 / 计划中），供第三方应用接入按图索骥。
4. **下沉回收**：盘点 app-general 的 ArtifactViewer / MarkdownPreview，通用部分（代码块、markdown 渲染）抽到基座。

## 组件示例页

宿主 `/components` 路由（`src/app/components/page.dev.tsx`）分区展示全部原语
（按钮/表单/反馈/浮层/结构/数据），`pnpm dev` 后打开
`http://localhost:3006/components` 目检；该页自身即主题契约的活样例。
**仅 dev 暴露，不发布**：文件名 page.dev.tsx 只在 next dev 计入
pageExtensions（见 next.config.ts），生产构建与 CLI runtime 不生成该路由；
页面内另有 NODE_ENV → notFound() 守卫作纵深。跑过 next dev 后再 build
需先清 `.next`（dev 工件里的过期路由类型会引用旧文件名）。

## 组件状态清单

| 组件 | 状态 | 所在层 |
|---|---|---|
| button / checkbox / radio-group / slider | 稳定 | ui |
| select / tabs（自绘，插件可用） | 稳定 | ui |
| select-radix / tabs-radix（宿主专用） | 稳定 | ui |
| dialog / dialog-plain | 稳定 | ui |
| tooltip / hover-tooltip / collapsible / copy-button / hint / skeleton | 稳定 | ui |
| input / textarea / form-field / switch / toast / alert-dialog / spinner / progress / badge | 稳定（P0 已落地，2026-12-29，TASK-138~142） | ui |
| card / separator / empty-state / dropdown-menu / popover / avatar / alert | 稳定（P1 已落地，2026-12-29，TASK-143~144） | ui |
| table / accordion / scroll-area / kbd / breadcrumb / pagination / drawer | 稳定（P2 已落地，2026-12-29，TASK-145） | ui |

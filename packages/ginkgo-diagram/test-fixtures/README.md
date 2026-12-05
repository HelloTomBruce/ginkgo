# geometry 校验器 & export 基础层 parity 用例

这些文件是 `src/validators/geometry.ts`、`src/exporter/xml.ts`、`src/exporter/css.ts`
与上游 `scripts/verify_geometry.py` / `scripts/export_svg.py` 的**差分测试语料**。
Python 版只作为参考实现参与比对（经 `test-fixtures/export/helpers_ref.py` 驱动），运行时不调用。

## 目录

| 目录 | 用途 | 防的是什么 |
| :--- | :--- | :--- |
| `geometry/` | 手工构造的 8 个单缺陷用例，每个只命中一个检查分支 | **假阴性**：移植漏判、文案不一致、坐标/行号不一致 |
| `upstream/` | 上游 gallery 真实示例（defs / marker / 贝塞尔 / translate / 上百元素） | **假阳性**：正则移植在复杂真实图上误报 |
| `export/cases/` | 手工构造的 CSS 承载边界用例（见下表） | CSS 绑定 / 改名 / 拒绝路径的行为漂移 |
| 随机 80 组（测试内生成，不落盘） | 确定性 PRNG 生成的重叠与穿框布局 | 只对样例过拟合 |

## `geometry/` 用例分支覆盖

| 文件 | 命中的分支 |
| :--- | :--- |
| `overlap-move.html` | 重叠 → 最短脱离方向 `down` |
| `overlap-move-left.html` | 重叠 → 最短脱离方向 `left` |
| `overlap-in-translate.html` | 重叠发生在 `translate()` 组内（canvas 比较 / 文件坐标报错） |
| `zone-stickout.html` | 小节点探出 zone → 「stick out」分支 |
| `crossing-horizontal.html` | 箭头横向穿框 → `above/below` 绕行建议 |
| `crossing-vertical.html` | 箭头纵向穿框 → `left/right` 绕行建议 |
| `crossing-curve.html` | 三次贝塞尔展平后探入节点 |
| `clean-nested.html` | 合法嵌套 + 端口留白 → 必须 0 报错 |

## `export/cases/` 用例分支覆盖

| 文件 | 命中的分支 |
| :--- | :--- |
| `case-chrome-inherited.html` | 页面 chrome 剔除 + `body` 的 color/font-family 迁移到 SVG 根 |
| `case-root-svg-scoping.html` | `:root` 重绑、`svg .zone` 前缀重写、混合列表丢弃裸 `svg`、既有 ID 选择器保持、根 id 重定向 |
| `case-keyframes.html` | `@keyframes`（含 `-webkit-`）改名 + `animation`/`animation-name` 声明同步 + `animation: none` 跳过 + 自定义属性花括号值 |
| `case-nested-groups.html` | `@media`/`@supports` 条件组保留 + `@layer` 语句 + `@layer` 块 |
| `case-animation-var-refusal.html` | `var()` 包裹的动画名 → 上游刻意拒绝，两版必须报同一错误消息 |

## `upstream/` 来源与许可

取自 `github:cathrynlavery/diagram-design` `main` 分支
`skills/diagram-design/assets/example-*.html`（MIT License）。
与本包 `LICENSE` / `THIRD_PARTY_LICENSES.md` 中的上游归属一致。
仅用于测试，不进 `package.json#files`，不随 npm 包分发。

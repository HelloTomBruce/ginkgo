import DefaultTheme from "vitepress/theme";
import type { Theme } from "vitepress";
// 平台主题契约（唯一颜色事实来源）：注入后 --gold-* / --surface-* / --foreground-* /
// --motion-* 等运行期 token 全站可用，亮暗随 prefers-color-scheme 自动切换。
// 落地页（HomePage.vue）与 custom.css 的品牌变量全部别名到这层——产品换肤文档站自动归队。
import "../../../packages/ginkgo-components/src/styles/theme.css";
// 暗色桥接：契约暗色块（media query）→ VitePress .dark class 投影，单源见 theme.css
import "./contract-dark-bridge.css";
import "./custom.css";

export default {
  extends: DefaultTheme,
} satisfies Theme;

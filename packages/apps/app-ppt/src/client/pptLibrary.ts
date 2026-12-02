import { createLibrary } from "@openuidev/react-lang";
import { RootComponent } from "@ginkgolab/components/layout/Root";
import { SlideThumbnailsDef } from "@ginkgolab/components/primitives/SlideThumbnails";

/**
 * ppt 自持 UiSpec 组件库（与 analytics 同构：dashboardLibrary 声明注入）。
 *
 * 底座通用能力（UiSpecRenderer 渲染引擎）在 L2 ginkgo-components；
 * 组件归应用维护——ppt 只注册自己的版式预览组件，不污染 analytics 组件库。
 */
export const pptLibrary = createLibrary({
  components: [RootComponent, SlideThumbnailsDef],
  root: "Root",
});

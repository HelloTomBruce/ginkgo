import { createLibrary } from "@openuidev/react-lang";
import { RootComponent } from "@ginkgolab/components/layout/Root";
import { SlideThumbnailsDef } from "./SlideThumbnails";

/**
 * ppt 自持 UiSpec 组件库（与 analytics 同构：dashboardLibrary 声明注入）。
 *
 * 底座通用能力（UiSpecRenderer 渲染引擎）在 L2 ginkgo-components；
 * 组件归应用维护——SlideThumbnails 为 ppt 自持实现（同签名），内部调用
 * ../compose/renderHtml 同构内核（与服务端编译器同一实现），
 * 对话内版式预览与编译产物结构同源（预览 = 产物）。
 */
export const pptLibrary = createLibrary({
  components: [RootComponent, SlideThumbnailsDef],
  root: "Root",
});

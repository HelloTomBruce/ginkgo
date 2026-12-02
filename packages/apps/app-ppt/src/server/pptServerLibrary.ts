/**
 * ppt 的 UiSpec 组件库 **Schema 面**（服务端安全，无 React）。
 *
 * 与 `client/pptLibrary.ts`（React 面）构成双面：
 * - React 面：`pptLibrary`，给浏览器渲染用；
 * - Schema 面：本文件，给 System Prompt 的组件文档生成与 DSL AST 校验用。
 *
 * 两面共用 `@ginkgolab/components/server` 导出的 `serverSlideThumbnails`
 * （其 props 又源自 React 面同一份 `slideThumbnailsProps`）——所以改组件 props 时，
 * Prompt 文档自动跟随，不存在手抄漂移。
 *
 * `serverRoot` 直接复用组件的导出，不在此重复定义（Root 的 props 属通用能力，
 * 各应用不应各抄一份）。
 */
import {
  createServerLibrary,
  serverRoot,
  serverSlideThumbnails,
} from "@ginkgolab/components/server";

export const pptServerLibrary = createServerLibrary({
  components: [serverRoot, serverSlideThumbnails],
  root: "Root",
});

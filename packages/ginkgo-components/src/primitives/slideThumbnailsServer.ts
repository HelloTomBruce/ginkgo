/**
 * SlideThumbnails 的 Schema 面（服务端安全，无 React）。
 *
 * 与 `SlideThumbnails.tsx`（React 面）共用 `slideThumbnailsProps` 同一份 schema，
 * 因此改 props 时 Prompt 组件文档与 DSL AST 校验**自动跟随**，不存在两处手抄的漂移。
 *
 * 用 `@openuidev/lang-core`（isomorphic 纯实现）而非 `react-lang`：后者会拖入 React，
 * 服务端组装 Prompt 时无法使用。
 */
import { defineComponent } from "@openuidev/lang-core";
import {
  SLIDE_THUMBNAILS_COMPONENT_NAME,
  SLIDE_THUMBNAILS_DESCRIPTION,
  slideThumbnailsProps,
} from "./slideThumbnailsProps";

export const serverSlideThumbnails = defineComponent({
  name: SLIDE_THUMBNAILS_COMPONENT_NAME,
  description: SLIDE_THUMBNAILS_DESCRIPTION,
  props: slideThumbnailsProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

/**
 * 服务端安全出口（RSC/API Route 专用）：
 * UiSpec DSL 解析器/序列化、语法守卫与 slideThumbnails primitives 的 Schema 面
 * ——全部 isomorphic 纯 lang-core 实现，无 "use client" 指令。
 *
 * v2 归账（2026-12-21）与 §6 修正：analytics 域组件的 Schema 面迁 ginkgo-apps
 * （analytics 自持 dashboard-lib/serverLibrary.ts）；**机制件留守本包**——
 * createServerLibrary/serverRoot/文档生成器是跨应用 server-kit 基建
 * （ppt 同样消费），留守面 = 通用渲染基建 + slideThumbnails Schema 面 +
 * server-kit 机制件。
 */
import { defineComponent } from "@openuidev/lang-core";

export { serverSlideThumbnails } from "./primitives/slideThumbnailsServer";
export {
  slideThumbnailsProps,
  SLIDE_THUMBNAILS_COMPONENT_NAME,
  SLIDE_THUMBNAILS_DESCRIPTION,
} from "./primitives/slideThumbnailsProps";
// UiSpec 库构造器与解析器（isomorphic）：应用构建自己的 Schema 面时无需直依赖 lang-core。
// 注：不导出 defineComponent——目前所有 Schema 面组件都由本包提供（见 serverSlideThumbnails）；
// 应用若确需自定义，再从 lang-core 引入，避免预置空转 API。
export {
  createParser,
  createLibrary as createServerLibrary,
  jsonToOpenUI as jsonToUiSpec,
} from "@openuidev/lang-core";
export {
  UiSpecDslValidator,
  createUiSpecDslValidator,
  type ValidationResult as DslValidationResult,
  type StructureValidator as DslStructureValidator,
} from "./uiSpecDslValidator";
import { rootProps, rootDescription } from "./props/layout";

// ===== 通用 server-kit 基建（v2 归账 §6 修正回迁留守：ppt 等应用同样消费）=====
// Root 根容器 Schema 面：props 与 React 面（./layout/Root → ./props/layout）同一份
// 单一事实来源，各应用经 createServerLibrary 组装自己的 Schema kit 时复用。
export const serverRoot = defineComponent({
  name: "Root",
  description: rootDescription,
  props: rootProps,
  // 服务端只要 schema：不渲染，故无 JSX
  component: () => null,
});

// 组件 kit 文档生成机制件（领域指引文案由调用方传入，见 ./docGenerator 头注释）
export {
  renderComponentKitDocumentation,
  extractPropsSignature,
} from "./docGenerator";

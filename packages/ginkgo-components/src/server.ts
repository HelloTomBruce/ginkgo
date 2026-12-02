/**
 * 服务端安全出口（RSC/API Route 专用）：
 * serverLibrary（组件 kit schema 面）、DSL 解析器/序列化、kit 文档生成器与
 * 语法守卫——全部为 isomorphic 纯 zod/lang-core 实现，无 "use client" 指令。
 * 服务端代码（看板刷新/模板重绑定/应用 prompt 装配）必须从本子路径导入，
 * 不得经根入口（根入口带 "use client"，在 RSC 上下文会退化为客户端引用）。
 */
export {
  serverLibrary,
  serverRoot,
  serverReportLayout,
  serverFocusLayout,
  serverComparisonLayout,
  serverMonitoringLayout,
  serverCohortRetentionLayout,
  serverMetricCard,
  serverAnalyticsChart,
  serverSpecChart,
  serverComboChart,
  serverDataTable,
  serverRankingList,
  serverInsightBox,
  serverMetricGrid,
  serverAnalyticsFilterBar,
  serverFunnelChart,
  serverGaugeProgress,
  serverActionPlanCard,
  serverActivityTimeline,
  serverRadarChart,
  serverContributionHeatmap,
  serverActionButton,
  serverReactiveSimulator,
  serverPlanReviewCard,
} from "./serverLibrary";
// 通用原语的 Schema 面（与 React 面共用 props 定义，供新应用的 Prompt 组件文档使用）
export { serverSlideThumbnails } from "./primitives/slideThumbnailsServer";
export {
  slideThumbnailsProps,
  SLIDE_THUMBNAILS_COMPONENT_NAME,
  SLIDE_THUMBNAILS_DESCRIPTION,
} from "./primitives/slideThumbnailsProps";
// UiSpec 库构造器与解析器（isomorphic）：应用构建自己的 Schema 面时无需直依赖 lang-core。
// 注：不导出 defineComponent——目前所有 Schema 面组件都由本包提供（见 serverRoot /
// serverSlideThumbnails）；应用若确需自定义，再从 lang-core 引入，避免预置空转 API。
export {
  createParser,
  createLibrary as createServerLibrary,
  jsonToOpenUI as jsonToUiSpec,
} from "@openuidev/lang-core";
export {
  renderComponentKitDocumentation,
  extractPropsSignature,
  DEFAULT_COMPONENT_PROMPT_GUIDES,
} from "./docGenerator";
export {
  UiSpecDslValidator,
  createUiSpecDslValidator,
  type ValidationResult as DslValidationResult,
  type StructureValidator as DslStructureValidator,
} from "./uiSpecDslValidator";

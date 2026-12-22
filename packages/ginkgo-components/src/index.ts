"use client";

/**
 * @ginkgolab/components —— 通用 UI 原语与宿主插槽基建
 *
 * v2 归账瘦身（2026-12-21）：analytics 域半壁（charts/data/metrics/insight/
 * timeline/interaction/layout/props/spec 渲染层 + serverLibrary/
 * docGenerator/demos）已迁 ginkgo-apps（analytics 自持 dashboard-lib）。
 * 留守面 = 所有应用共用的内容：
 *
 *   ui/          通用 UI 原语（button/dialog/hint/tabs/select… 全应用共用）
 *   tools/       跨应用工具卡组件（DiffViewer/ApprovalCard/TerminalViewer/JsonViewer）
 *   UiSpecRenderer  UiSpec DSL 流式渲染引擎（library 必传——组件库由应用声明注入）
 *   internal/    内部支撑（ErrorBoundary/ComponentSafeWrapper/csv）
 *   primitives/  SlideThumbnails（ppt 协作原语）
 *   styles/      主题 token（theme.css + tailwind.css 适配层）
 *
 * 扩展指南见包内 README.md。
 */

// ===== UiSpec DSL 流式渲染引擎（宿主与应用包共用）=====
export {
  UiSpecRenderer,
  UiSpecToolProvider,
  type UiSpecToolMap,
} from "./UiSpecRenderer";

// UiSpec DSL 语法守卫（StructureValidator 契约，可插拔进 harness-core 自愈护栏）
export {
  UiSpecDslValidator,
  createUiSpecDslValidator,
  type ValidationResult as DslValidationResult,
  type StructureValidator as DslStructureValidator,
} from "./uiSpecDslValidator";

// ===== 对外导出：共享基础设施（app 侧 UiSpecRenderer / clientTools 也依赖）=====
export { ErrorBoundary } from "./internal/ErrorBoundary";
export { toCsvContent, downloadCsv, escapeCsvCell } from "./internal/csv";

// 跨应用通用展示与交互工具组件
export {
  DiffViewer,
  computeLineDiff,
  parseUnifiedDiff,
  type DiffViewerProps,
  type DiffLine,
} from "./tools/DiffViewer";
export {
  ApprovalCard,
  type ApprovalCardProps,
} from "./tools/ApprovalCard";
export {
  ModeApprovalCard,
  type ModeApprovalCardProps,
} from "./tools/ModeApprovalCard";
export {
  TerminalViewer,
  type TerminalViewerProps,
} from "./tools/TerminalViewer";
export {
  JsonViewer,
  type JsonViewerProps,
} from "./tools/JsonViewer";

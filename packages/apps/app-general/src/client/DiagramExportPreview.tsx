"use client";

/**
 * diagram_export 的对话流图片卡（app-general 薄壳——实现已下沉能力包）：
 * 领域文案（manifest 的卡片标题「图表导出」）归本应用，raw 位图 / SVG dataUri
 * 两条安全渲染通路统一由 `@ginkgolab/diagram/client` 的 `DiagramExportPreviewCard`
 * 维护（Stored-XSS 防线单点收敛；app-ppt 等后续消费方零成本复用）。
 */
export { DiagramExportPreviewCard as DiagramExportPreview } from "@ginkgolab/diagram/client";

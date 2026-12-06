"use client";

/**
 * diagram_check 的对话流预览（app-general 薄壳——实现已下沉能力包）：
 * 领域文案（manifest 的卡片标题「图表设计预览」）归本应用，previewUrl 拉取与
 * 安全渲染统一由 `@ginkgolab/diagram/client` 的 `DiagramToolPreviewCard` 维护
 * （Stored-XSS 防线单点收敛；app-ppt 等后续消费方零成本复用）。
 */
export { DiagramToolPreviewCard as DiagramToolPreview } from "@ginkgolab/diagram/client";

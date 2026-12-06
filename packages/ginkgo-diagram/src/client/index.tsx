/**
 * @ginkgolab/diagram/client - 对话流/工作台预览原语（客户端安全子集）
 *
 * 安全红线（与宿主 FilesWorkbenchPanel / DeckArtifactsPanel 约定一致，
 * 实现见 ./primitives 与 ./DiagramToolPreviewCard / ./DiagramExportPreviewCard）：
 *   - 工作区 HTML 一律 `<iframe sandbox="allow-scripts" srcDoc>` 渲染，
 *     **严禁 allow-same-origin**——srcdoc iframe 继承宿主 origin，一旦授予
 *     即可访问宿主 Cookie/LocalStorage；
 *   - 独立 SVG 用 `<img src={dataUri}>`，禁止 dangerouslySetInnerHTML 注入。
 *
 * 组件只用语义 token class（bg-card / text-foreground-subtle / bg-brand-soft），
 * 颜色运行期从宿主 theme.css 继承；本包不得依赖宿主 src/。
 *
 * 出口分层：
 *   - primitives：沙箱 iframe 容器 + diagram_check 预览卡（低阶原语）；
 *   - DiagramToolPreviewCard / DiagramExportPreviewCard：对话流工具渲染器
 *     （拉取 previewUrl + 安全渲染，toolRenderers 直接注册）。
 */

"use client";

export {
  HtmlArtifactPreview,
  DiagramPreviewCard,
  type HtmlArtifactPreviewProps,
  type DiagramCheckSummary,
  type DiagramPreviewCardProps,
} from "./primitives";
export { DiagramToolPreviewCard } from "./DiagramToolPreviewCard";
export { DiagramExportPreviewCard } from "./DiagramExportPreviewCard";

import { z } from "zod";

/**
 * SlideThumbnails 的 props schema 单一事实来源。
 *
 * 为什么独立成文件：这个原语有**两个面**——
 * - React 面（`SlideThumbnails.tsx`，`@openuidev/react-lang` + JSX）；
 * - Schema 面（`slideThumbnailsServer.ts`，`@openuidev/lang-core` + `component: () => null`），
 *   供 System Prompt 的组件文档生成与 DSL AST 校验使用。
 *
 * 两面必须用**同一份** props 定义——否则改一个面的字段，另一个面的文档/AST 校验就漂移了
 * （这正是本模块存在的理由，也是 analytics 的 serverLibrary 手工同步 20+ 组件所付的代价）。
 *
 * 本文件必须保持**零 React 依赖**（只 import zod），才能被服务端安全出口引用。
 */

export const SLIDE_THUMBNAILS_COMPONENT_NAME = "SlideThumbnails";

export const SLIDE_THUMBNAILS_DESCRIPTION =
  "缩略画布渲染原语（领域中立）：给定画布尺寸、设计 token（typeScale 字阶表 / palette 调色板）与绝对定位布局元素（text/divider/image/chip），渲染一排缩略幻灯片画布。用于版式/构图设计的对话内预览确认——元素坐标 px 相对画布，scale 键查 typeScale、color 键查 palette。";

/**
 * props 声明顺序即 DSL 位置参数顺序，改动顺序 = 破坏性变更。
 *
 * 类型策略（与 serverLibrary 的 analytics 组件一致）：
 * - **结构化的必需输入用具体类型**——让生成的签名显示为必填，减少模型漏参；
 * - **元素内部结构用 `z.any()`**——元素种类多、字段可选，此处宽松接收，
 *   由组件内的收敛函数负责归一（宽进严出）。
 */
export const slideThumbnailsProps = z.object({
  canvas: z
    .object({ width: z.number(), height: z.number() })
    .describe("画布尺寸（px），如 { width: 1280, height: 720 }"),
  typeScale: z
    .record(z.string(), z.number())
    .describe("字阶表 { 键: px }，如 { hero: 96, display: 56, body: 20, tiny: 12 }；元素的 scale 字段在此查表"),
  palette: z
    .record(z.string(), z.string())
    .describe("调色板 { 键: hex }，如 { bg: '#0F1B2E', fg: '#EDF3FF', brand: '#4CC9FF' }；元素的 color 字段在此查表"),
  slides: z
    .array(z.array(z.any()))
    .describe(
      "版式元素数组的数组：[[{ type: 'text'|'divider'|'image'|'chip', x, y, w, h?, text?, src?, scale?, color?, weight?, align?, letterSpacing?, fit? }], ...]"
    ),
  titles: z.array(z.string()).optional().describe("可选版式名数组（与 slides 等长），渲染在每张画布上方"),
  scale: z.number().optional().describe("渲染缩放系数（缺省 0.4 → 1280×720 渲染为 512×288）"),
  style: z
    .string()
    .optional()
    .describe("可选风格档标识（如 classic/swiss/editorial/dark-tech），用于同步字体栈与结构样式"),
});

export type SlideThumbnailsPropsSchema = z.infer<typeof slideThumbnailsProps>;

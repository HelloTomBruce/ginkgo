import type { SlideSpec } from "../pptSpec";
import { applyDeckOverrides, STYLE_PROFILES } from "./deckStyles";

/**
 * 版式预览 DSL 机械生成器（确认即固化的结构接缝）。
 *
 * 从磁盘上的 spec 机械生成对话内预览用的 ginkgo DSL——模型只许原样粘贴，
 * 禁止手写参数。typeScale / palette 取 applyDeckOverrides 合并后的**生效值**
 * （风格档 + deck 级覆盖），与编译产物（HTML/PPTX）同一份合并函数、
 * 同一份主题判定——预览参数与产物 token 在结构上逐值一致，
 * 不存在「预览一套色、产物另一套色」的转录面。
 */

/** 主题判定（与 deckPptx 同规则）：deck 声明 dark 或风格恒暗 → 暗底稿 */
function isDarkDeck(spec: SlideSpec): boolean {
  const profile = STYLE_PROFILES[spec.style ?? "classic"];
  return spec.theme === "dark" || (profile.forceDark ?? false);
}

/**
 * spec（含 layouts）→ 完整 ginkgo 围栏 DSL 字符串。
 * 调用前提：spec.layouts 非空（compile_deck 在生成 layoutsPreviewPath 的同一分支调用）。
 */
export function buildLayoutsPreviewDsl(spec: SlideSpec): string {
  const styleKey = spec.style ?? "classic";
  const profile = applyDeckOverrides(
    STYLE_PROFILES[styleKey],
    spec
  );
  const palette = isDarkDeck(spec) ? profile.dark : profile.light;
  const slides = (spec.layouts ?? []).map((t) => t.compose);
  const titles = (spec.layouts ?? []).map((t) => t.name);

  const dsl = `root = Root([SlideThumbnails(${JSON.stringify(
    { width: 1280, height: 720 }
  )}, ${JSON.stringify(profile.typeScale)}, ${JSON.stringify(
    palette
  )}, ${JSON.stringify(slides)}, ${JSON.stringify(titles)}, 0.4, ${JSON.stringify(styleKey)})])`;

  return `\`\`\`ginkgo\n${dsl}\n\`\`\``;
}

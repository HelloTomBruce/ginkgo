/**
 * @ginkgolab/diagram - 品牌皮肤预设（对齐 Ginkgo theme.css 语义 Token）
 */

import type { DiagramBrandPreset, DiagramThemeTokens } from "./types";

export const GINKGO_LIGHT_TOKENS: DiagramThemeTokens = {
  paper: "#fafaf7",
  paper2: "#f3f4ef",
  ink: "#1b2421",
  inkStrong: "#111614",
  muted: "#52605b",
  soft: "#5f6d68",
  rule: "rgba(27,36,33,0.12)",
  ruleSolid: "#cdd3cf",
  accent: "#1f6e62",
  accentTint: "rgba(31,110,98,0.08)",
  link: "#2b5ca8",
  goldHint: "#b87a14",
};

export const GINKGO_DARK_TOKENS: DiagramThemeTokens = {
  paper: "#161c1a",
  paper2: "#1f2724",
  ink: "#f0f3f1",
  inkStrong: "#ffffff",
  muted: "#a4b0ac",
  soft: "#8c9994",
  rule: "rgba(240,243,241,0.14)",
  ruleSolid: "rgba(205,211,207,0.28)",
  accent: "#58b9a9",
  accentTint: "rgba(88,185,169,0.12)",
  link: "#7aa4e6",
  goldHint: "#e0aa45",
};

export const UPSTREAM_DEFAULT_LIGHT_TOKENS: DiagramThemeTokens = {
  paper: "#f5f5f5",
  paper2: "#ececec",
  ink: "#2d3142",
  inkStrong: "#111111",
  muted: "#4f5d75",
  soft: "#5a6580",
  rule: "rgba(45,49,66,0.12)",
  ruleSolid: "#bfc0c0",
  accent: "#bf4520",
  accentTint: "rgba(191,69,32,0.08)",
  link: "#2e5aa8",
};

export function getDiagramPresetSpec(preset: DiagramBrandPreset = "ginkgo"): string {
  if (preset === "default") {
    return [
      "### Active Skin: Upstream Editorial Default",
      "Use the tokens defined in `style-guide.md` (`paper #f5f5f5`, `ink #2d3142`, `accent #bf4520`).",
    ].join("\n");
  }

  if (preset === "terminal") {
    return [
      "### Active Skin: Terminal Dark Chrome",
      "Opt into the Terminal skin tokens in `style-guide.md` (`#0a0a0a` page, `#141414` window, `#ff5a36` accent).",
    ].join("\n");
  }

  const primary = preset === "dark" ? GINKGO_DARK_TOKENS : GINKGO_LIGHT_TOKENS;
  const modeLabel = preset === "dark" ? "Ginkgo Dark (墨玉 × 亮青玉)" : "Ginkgo Light (纸白 × 青玉)";

  return `### Active Skin Override: ${modeLabel}
Override the default style-guide tokens with the Ginkgo platform brand palette (WCAG 4.5:1+ verified).
Prefer offline system font stacks so generated HTML renders cleanly without external network requests:
- \`--font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif\`
- \`--font-serif: Georgia, "Noto Serif SC", serif\`
- \`--font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace\`

| Semantic Role | Light | Dark |
|---|---|---|
| \`paper\` | \`${GINKGO_LIGHT_TOKENS.paper}\` | \`${GINKGO_DARK_TOKENS.paper}\` |
| \`paper-2\` | \`${GINKGO_LIGHT_TOKENS.paper2}\` | \`${GINKGO_DARK_TOKENS.paper2}\` |
| \`ink\` | \`${GINKGO_LIGHT_TOKENS.ink}\` | \`${GINKGO_DARK_TOKENS.ink}\` |
| \`ink-strong\` | \`${GINKGO_LIGHT_TOKENS.inkStrong}\` | \`${GINKGO_DARK_TOKENS.inkStrong}\` |
| \`muted\` | \`${GINKGO_LIGHT_TOKENS.muted}\` | \`${GINKGO_DARK_TOKENS.muted}\` |
| \`soft\` | \`${GINKGO_LIGHT_TOKENS.soft}\` | \`${GINKGO_DARK_TOKENS.soft}\` |
| \`rule\` | \`${GINKGO_LIGHT_TOKENS.rule}\` | \`${GINKGO_DARK_TOKENS.rule}\` |
| \`rule-solid\` | \`${GINKGO_LIGHT_TOKENS.ruleSolid}\` | \`${GINKGO_DARK_TOKENS.ruleSolid}\` |
| \`accent\` (1–2 focal nodes max) | \`${GINKGO_LIGHT_TOKENS.accent}\` | \`${GINKGO_DARK_TOKENS.accent}\` |
| \`accent-tint\` | \`${GINKGO_LIGHT_TOKENS.accentTint}\` | \`${GINKGO_DARK_TOKENS.accentTint}\` |
| \`link\` | \`${GINKGO_LIGHT_TOKENS.link}\` | \`${GINKGO_DARK_TOKENS.link}\` |

Default active role values for this run: \`paper=${primary.paper}\`, \`ink=${primary.ink}\`, \`accent=${primary.accent}\`. Support \`@media (prefers-color-scheme: dark)\` when generating Light-first HTML so both system themes read cleanly.`;
}

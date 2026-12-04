import { describe, it, expect } from "vitest";
import {
  COMPOSE_PREVIEW_STYLE_CSS,
  DARK_TECH_MONO_FONT,
  EDITORIAL_SERIF_FONT,
  renderComposeHtml,
  STYLE_PREVIEW_FONTS,
} from "./renderHtml";
import { STYLE_PROFILES } from "../server/deckStyles";
import {
  BASE_PALETTES,
  buildStylePreviewSlide,
  STYLE_PRESET_CATEGORIES,
  STYLE_PRESETS,
  STYLE_PROMPT_PREFIX,
  type StyleColorSet,
} from "./stylePresets";
import { SLIDE_STYLES } from "../pptSpec";

const COLOR_KEYS: Array<keyof StyleColorSet> = [
  "bg",
  "card",
  "fg",
  "subtle",
  "brand",
  "brandSoft",
  "gold",
  "border",
  "muted",
];

/** WCAG 相对亮度（hex #rrggbb） */
function relativeLuminance(hex: string): number {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(n.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

describe("stylePresets 风格预设同构库", () => {
  it("包含 12 套预设，覆盖四大分类与全部 4 个结构编译引擎", () => {
    expect(STYLE_PRESETS.length).toBe(12);
    const categories = new Set(STYLE_PRESETS.map((s) => s.category));
    for (const c of STYLE_PRESET_CATEGORIES) {
      expect(categories.has(c)).toBe(true);
    }
    const baseStyles = new Set(STYLE_PRESETS.map((s) => s.baseStyle));
    for (const b of SLIDE_STYLES) {
      expect(baseStyles.has(b)).toBe(true);
    }
    // 键名唯一且包含 4 个经典引擎键
    const keys = new Set(STYLE_PRESETS.map((s) => s.key));
    expect(keys.size).toBe(12);
    for (const core of SLIDE_STYLES) {
      expect(keys.has(core)).toBe(true);
    }
  });

  it("每套预设 9 色 hex 合法，且亮暗底色与正文对比度满足可读底线（>= 4.5:1）", () => {
    for (const preset of STYLE_PRESETS) {
      for (const scheme of ["light", "dark"] as const) {
        const pal = preset.palettes[scheme];
        for (const k of COLOR_KEYS) {
          expect(pal[k]).toMatch(/^#[0-9a-fA-F]{6}$/);
        }
        expect(contrastRatio(pal.bg, pal.fg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(pal.card, pal.fg)).toBeGreaterThanOrEqual(4.5);
      }
    }
    // 基底调色板与 4 个旗舰预设同源相等
    expect(STYLE_PRESETS.find((s) => s.key === "classic")?.palettes).toEqual(BASE_PALETTES.classic);
    expect(STYLE_PRESETS.find((s) => s.key === "swiss")?.palettes).toEqual(BASE_PALETTES.swiss);
  });

  it("promptSnippet 格式紧凑可读、带替换前缀锚点，且 preview 样张能通过同构内核无报错渲染", () => {
    for (const preset of STYLE_PRESETS) {
      expect(preset.promptSnippet.startsWith(STYLE_PROMPT_PREFIX)).toBe(true);
      expect(preset.promptSnippet).toContain(preset.baseStyle);
      expect(preset.promptSnippet.length).toBeLessThan(500);

      const elements = buildStylePreviewSlide(preset);
      expect(elements.length).toBeGreaterThan(4);
      const html = renderComposeHtml(elements, preset.typeScale);
      expect(html).toContain(preset.label.replace(/（.*）$/, ""));
    }
  });

  it("同源守卫：preview 字体栈与结构覆盖 CSS 与 deckStyles 单一事实来源一致", () => {
    expect(STYLE_PROFILES.swiss.fonts).toBe(STYLE_PREVIEW_FONTS.swiss);
    expect(STYLE_PREVIEW_FONTS.editorial).toBe(EDITORIAL_SERIF_FONT);
    expect(STYLE_PROFILES.editorial.cssOverrides).toContain(EDITORIAL_SERIF_FONT);
    expect(COMPOSE_PREVIEW_STYLE_CSS).toContain(EDITORIAL_SERIF_FONT);
    expect(STYLE_PROFILES["dark-tech"].cssOverrides).toContain(DARK_TECH_MONO_FONT);
    expect(COMPOSE_PREVIEW_STYLE_CSS).toContain(DARK_TECH_MONO_FONT);
    expect(COMPOSE_PREVIEW_STYLE_CSS).toContain('[data-style="swiss"]');
  });
});

import { describe, it, expect } from "vitest";
import { dispatchPptAction } from "./dispatchAction";
import { STYLE_PROFILES } from "./deckStyles";
import {
  COMPOSE_PREVIEW_STYLE_CSS,
  DARK_TECH_MONO_FONT,
  EDITORIAL_SERIF_FONT,
  STYLE_PREVIEW_FONTS,
} from "../compose/renderHtml";
import type { AppActionContext } from "@ginkgolab/app-sdk";

describe("dispatchPptAction style_list 风格档投影", () => {
  const ctx = { appId: "ppt", sessionId: "s1", workspaceDir: "/tmp/nowhere" } as AppActionContext;

  it("返回 4 个风格档的只读投影（key/label/双调色板/forceDark/decor）", async () => {
    const result = (await dispatchPptAction("style_list", {}, ctx)) as {
      styles: Array<{
        key: string;
        label: string;
        forceDark: boolean;
        decor: string;
        palettes: { light: Record<string, string>; dark: Record<string, string> };
        motion: { transition: string; pacing: string; overrideLayouts: string[] };
        imagery: { guidance: string; colors: Array<{ key: string; hex: string }> };
      }>;
      total: number;
    };

    expect(result.total).toBe(4);
    expect(result.styles.map((s) => s.key)).toEqual([
      "classic",
      "swiss",
      "editorial",
      "dark-tech",
    ]);
    for (const s of result.styles) {
      // 色板九键齐全（迷你幻灯片预览渲染所需）
      for (const key of ["bg", "card", "fg", "subtle", "brand", "brandSoft", "gold", "border", "muted"]) {
        expect(s.palettes.light[key]).toMatch(/^#/);
        expect(s.palettes.dark[key]).toMatch(/^#/);
      }
    }
    // dark-tech 恒暗标记
    const tech = result.styles.find((s) => s.key === "dark-tech");
    expect(tech?.forceDark).toBe(true);
    // 动效性格投影（弹窗详情数据）
    expect(tech?.motion.transition).toBe("wipe");
    expect(tech?.motion.pacing.length).toBeGreaterThan(5);
    expect(tech?.motion.overrideLayouts).toContain("bullets");
    // 配图气质投影
    expect(tech?.imagery.guidance.length).toBeGreaterThan(5);
    expect(tech?.imagery.colors.some((c) => c.key === "brand" && c.hex === "#22d3ee")).toBe(true);
    // 调色板互不相同（多样性保证）
    const bgs = new Set(result.styles.map((s) => s.palettes.light.bg));
    expect(bgs.size).toBe(4);
  });

  it("未知动作仍抛错（风格投影不影响未实现语义）", async () => {
    await expect(dispatchPptAction("nope", {}, ctx)).rejects.toThrow(/Unknown ppt action/);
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

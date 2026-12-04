import { describe, it, expect } from "vitest";
import { buildLayoutsPreviewDsl } from "./previewDsl";
import { STYLE_PROFILES } from "./deckStyles";
import type { SlideSpec } from "../pptSpec";

/**
 * previewDsl 机械生成器契约：typeScale/palette 必须取编译生效值
 * （风格档 + deck 级覆盖合并）——模型粘贴的预览与产物同一份 token。
 */

const baseSpec: SlideSpec = {
  version: 1,
  deckId: "dsl-deck",
  meta: { title: "DSL 验证" },
  style: "classic",
  layouts: [
    {
      id: "cover",
      name: "封面",
      compose: [
        { type: "text", x: 64, y: 150, w: 1152, h: 100, slot: "hero", text: "默认标题", scale: "hero", color: "fg", weight: "bold" },
        { type: "chip", x: 64, y: 486, w: 216, slot: "tag", text: "标签", color: "brand" },
      ],
    },
    {
      id: "section",
      name: "章节幕",
      compose: [
        { type: "text", x: 64, y: 160, w: 1152, h: 76, text: "章节主张", scale: "display", color: "brand", weight: "bold" },
      ],
    },
  ],
  pages: [{ layout: "template", template: "cover", params: { hero: "x", tag: "y" }, notes: "n" }],
};

describe("buildLayoutsPreviewDsl（确认即固化：预览参数 = 编译生效值）", () => {
  it("无覆盖时取风格档缺省（light 底稿），layouts 原样进 slides", () => {
    const dsl = buildLayoutsPreviewDsl(baseSpec);
    expect(dsl).toMatch(/^```ginkgo\n/);
    expect(dsl).toMatch(/\n```$/);
    expect(dsl).toContain("root = Root([SlideThumbnails(");
    // typeScale = classic 全量键
    expect(dsl).toContain(`"hero":${STYLE_PROFILES.classic.typeScale.hero}`);
    // palette = classic light
    expect(dsl).toContain(`"brand":"${STYLE_PROFILES.classic.light.brand}"`);
    expect(dsl).toContain(`"bg":"${STYLE_PROFILES.classic.light.bg}"`);
    // slides = layouts compose 数组（槽位文本保留）
    expect(dsl).toContain("默认标题");
    expect(dsl).toContain('"slot":"hero"');
    // titles = layouts name
    expect(dsl).toContain('"封面"');
    expect(dsl).toContain('"章节幕"');
    expect(dsl).toContain('"classic")');
  });

  it("deck 级 palette/typeScale 覆盖 → DSL 取合并生效值（预览 = 产物同一合并函数）", () => {
    const dsl = buildLayoutsPreviewDsl({
      ...baseSpec,
      palette: { brand: "#2f9dff" },
      typeScale: { hero: 88 },
    });
    expect(dsl).toContain('"brand":"#2f9dff"'); // 覆盖值
    expect(dsl).toContain(`"bg":"${STYLE_PROFILES.classic.light.bg}"`); // 未覆盖键保持档值
    expect(dsl).toContain('"hero":88');
    expect(dsl).toContain(`"display":${STYLE_PROFILES.classic.typeScale.display}`);
  });

  it("恒暗风格（dark-tech）取暗底稿；theme: dark 的非恒暗档也取暗底稿", () => {
    const darkTech = buildLayoutsPreviewDsl({ ...baseSpec, style: "dark-tech" });
    expect(darkTech).toContain(`"brand":"${STYLE_PROFILES["dark-tech"].dark.brand}"`);

    const darkTheme = buildLayoutsPreviewDsl({ ...baseSpec, theme: "dark" });
    expect(darkTheme).toContain(`"brand":"${STYLE_PROFILES.classic.dark.brand}"`);
    expect(darkTheme).not.toContain(`"brand":"${STYLE_PROFILES.classic.light.brand}"`);
  });
});

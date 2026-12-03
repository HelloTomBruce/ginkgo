import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { renderDeckHtml, specToPptxBuffer, resolveImageAssets } from "./compileDeck";
import { SLIDE_STYLES, type SlideSpec, type SlideStyle } from "../pptSpec";
import { STYLE_PROFILES } from "./deckStyles";

/**
 * 渲染变体组合冒烟：style × theme 等价类矩阵。
 *
 * 钉死的真实事故：dark-tech 恒暗档的 HTML 产物从未输出 :root 变量块
 * （83c6dc2 起潜伏一个版本周期——4 档中唯一走特例路径的档，测试夹具全部
 * 走主路径）。特例路径必须有自己的等价类断言，不能靠主干夹具顺带覆盖。
 */

const PALETTE_KEYS = [
  "bg", "card", "fg", "subtle", "brand", "brand-soft", "gold", "border", "muted",
] as const;

function minimalSpec(style: SlideStyle, theme?: "auto" | "light" | "dark"): SlideSpec {
  return {
    version: 1,
    deckId: `variant-${style}`,
    meta: { title: `${style} 变体` },
    style,
    theme,
    pages: [
      { layout: "title", title: "封面", subtitle: "变体冒烟", notes: "n" },
      {
        layout: "compose",
        notes: "n",
        compose: [
          { type: "text", x: 64, y: 100, w: 800, text: "构图页", scale: "display", color: "brand" },
        ],
      },
    ],
  };
}

describe("渲染变体组合冒烟（style × theme 等价类）", () => {
  for (const style of SLIDE_STYLES) {
    for (const theme of ["auto", "light", "dark"] as const) {
      it(`${style} × ${theme}：:root 块存在且 9 个调色板变量全部有定义值`, () => {
        const html = renderDeckHtml(minimalSpec(style, theme), {});
        const roots = html.match(/:root\s*\{[^}]*\}/g);
        expect(roots, `${style}×${theme} 缺 :root 变量块`).toBeTruthy();
        const css = roots!.join("\n");
        for (const key of PALETTE_KEYS) {
          expect(css, `${style}×${theme} 缺 --deck-${key}`).toMatch(
            new RegExp(`--deck-${key}:\\s*#[0-9a-fA-F]`)
          );
        }
      });
    }
  }

  it("forceDark 档（dark-tech）：根变量取暗底稿、无 prefers-color-scheme 媒体查询", () => {
    const html = renderDeckHtml(minimalSpec("dark-tech", "auto"), {});
    expect(html).toContain(`--deck-brand: ${STYLE_PROFILES["dark-tech"].dark.brand}`);
    expect(html).not.toContain("prefers-color-scheme");
  });

  it("theme:dark + 非恒暗档：HTML 强制暗色根变量（与 PPTX/previewDsl 同规则）", () => {
    const html = renderDeckHtml(minimalSpec("classic", "dark"), {});
    expect(html).toContain(`--deck-brand: ${STYLE_PROFILES.classic.dark.brand}`);
    expect(html).not.toContain("prefers-color-scheme");
  });

  it("theme:light：仅亮色根变量、无暗色媒体查询（三面同规则）", () => {
    const html = renderDeckHtml(minimalSpec("classic", "light"), {});
    expect(html).toContain(`--deck-brand: ${STYLE_PROFILES.classic.light.brand}`);
    expect(html).not.toContain("prefers-color-scheme");
  });

  it("页级 style 覆盖 typeScale → PPTX compose 与 HTML 同吃页级字阶（parity）", async () => {
    const spec: SlideSpec = {
      ...minimalSpec("classic", "auto"),
      pages: [{
        layout: "compose", notes: "n", style: "swiss",
        compose: [{ type: "text", x: 64, y: 100, w: 800, text: "标题", scale: "title", color: "fg" }],
      }],
    };
    // HTML：swiss title 30px
    const html = renderDeckHtml(spec, {});
    expect(html).toContain("font-size:30px");
    // PPTX：swiss title 30px × 0.75 = 22.5pt（修复前回落 classic 21pt）
    const buf = await specToPptxBuffer(spec, {});
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(xml).toContain('sz="2250"');
    expect(xml).not.toContain('sz="2100"');
  });

  it("非恒暗档（classic）：亮底稿 + 暗色媒体查询双块都在", () => {
    const html = renderDeckHtml(minimalSpec("classic", "auto"), {});
    expect(html).toContain(`--deck-brand: ${STYLE_PROFILES.classic.light.brand}`);
    expect(html).toContain("prefers-color-scheme");
    expect(html).toContain(`--deck-brand: ${STYLE_PROFILES.classic.dark.brand}`);
  });

  it("页级 style 覆盖 + deck 级 palette 覆盖共存：页内 style 变量吃覆盖值", () => {
    const spec: SlideSpec = {
      ...minimalSpec("classic", "light"),
      palette: { brand: "#2f9dff" },
      pages: [
        { layout: "section", title: "章节", notes: "n", style: "editorial" },
      ],
    };
    const html = renderDeckHtml(spec, {});
    // 根变量：classic + 覆盖
    expect(html).toContain("--deck-brand: #2f9dff");
    // 页内 style 变量：editorial 档 + 同一份 deck 覆盖
    const sectionTag = html.match(/<section class="slide layout-section"[^>]*style="[^"]*"/);
    expect(sectionTag?.[0]).toContain("--deck-brand:#2f9dff");
  });

  it("页内 style 变量：kebab 命名（brand-soft）+ deck theme:dark 时取暗底稿（与根变量同规则）", () => {
    const spec: SlideSpec = {
      ...minimalSpec("classic", "dark"),
      palette: { brandSoft: "#dceee9" },
      pages: [{ layout: "section", title: "章节", notes: "n", style: "editorial" }],
    };
    const html = renderDeckHtml(spec, {});
    const sectionTag = html.match(/<section class="slide layout-section"[^>]*style="[^"]*"/)!;
    // kebab 变量名（内核引用侧 var(--deck-brand-soft) 才能命中）
    expect(sectionTag[0]).toContain("--deck-brand-soft:#dceee9");
    expect(sectionTag[0]).not.toContain("brandSoft");
    // editorial 非恒暗 + deck dark → 页内变量取暗底稿（editorial dark brand）
    expect(sectionTag[0]).toContain(`--deck-brand:${STYLE_PROFILES.editorial.dark.brand}`);
  });

  for (const style of SLIDE_STYLES) {
    it(`${style}：PPTX 编译合法且 compose 页 XML 含风格档品牌色`, async () => {
      const buf = await specToPptxBuffer(minimalSpec(style, "auto"), {});
      const zip = await JSZip.loadAsync(buf);
      expect(zip.file("[Content_Types].xml")).toBeTruthy();
      // minimalSpec 第 2 页是 compose 页（含 color:"brand" 的文本元素）
      const slide2 = await zip.file("ppt/slides/slide2.xml")!.async("string");
      const brandHex = (STYLE_PROFILES[style].forceDark
        ? STYLE_PROFILES[style].dark.brand
        : STYLE_PROFILES[style].light.brand
      ).replace("#", "").toUpperCase();
      expect(slide2.toUpperCase()).toContain(brandHex);
    });
  }
});

describe("compose 资产收集（防字段枚举式收集再漏新通道）", () => {
  it("compose.image 元素被 resolveImageAssets 收集（layouts 模板槽位同路径）", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-assets-"));
    try {
      // 1×1 PNG
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64"
      );
      await fs.mkdir(path.join(sandbox, "assets"), { recursive: true });
      await fs.writeFile(path.join(sandbox, "assets", "dot.png"), png);

      const spec: SlideSpec = {
        version: 1,
        deckId: "assets",
        meta: { title: "资产收集" },
        pages: [
          {
            layout: "compose",
            notes: "n",
            compose: [
              { type: "image", src: "assets/dot.png", x: 64, y: 64, w: 200, h: 200 },
            ],
          },
        ],
      };
      const assets = await resolveImageAssets(spec, sandbox);
      expect(assets["assets/dot.png"]).toMatch(/^data:image\/png;base64,/);
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { SlideThumbnails } from "./SlideThumbnails";
import { renderComposeHtml } from "../compose/renderHtml";
import { renderDeckHtml } from "../server/deckHtml";
import { STYLE_PROFILES } from "../server/deckStyles";
import type { ComposeElement, SlideSpec } from "../pptSpec";

/**
 * 预览 = 产物 结构锚点：
 * ppt 自持 SlideThumbnails 经同构内核渲染——同一 compose 输入，
 * 对话内预览的 markup 与编译产物（deckHtml）的 compose 段必须一致。
 */

const ts = STYLE_PROFILES.swiss.typeScale;
const palette = STYLE_PROFILES.swiss.light as unknown as Record<string, string>;

const LAYOUT_ELEMENTS: ComposeElement[] = [
  { type: "card", x: 40, y: 40, w: 584, h: 300, radius: 24, fill: "card", opacity: 0.6, border: true, borderColor: "border" },
  { type: "text", x: 64, y: 40, w: 600, h: 30, text: "01 · 定位", scale: "tiny", color: "subtle", letterSpacing: 2 },
  { type: "text", x: 64, y: 150, w: 1152, text: "主张句", scale: "display", color: "fg", weight: "bold" },
  { type: "divider", x: 64, y: 452, w: 1152, color: "border" },
  { type: "chip", x: 64, y: 486, w: 216, text: "关键筹码", color: "brandSoft" },
];

describe("SlideThumbnails（ppt 自持，同构内核渲染）", () => {
  it("元素 markup 与 renderComposeHtml 内核产物逐字节一致（同源证明）", () => {
    const { container } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={ts}
        palette={palette}
        slides={[LAYOUT_ELEMENTS]}
      />
    );
    const canvas = container.querySelector(".layout-compose");
    expect(canvas).toBeTruthy();
    expect(canvas!.innerHTML).toBe(renderComposeHtml(LAYOUT_ELEMENTS, ts));
  });

  it("与编译产物 compose 段一致：同一 spec 页经 deckHtml 渲染出相同元素 markup", () => {
    const spec: SlideSpec = {
      version: 1,
      deckId: "parity",
      meta: { title: "parity" },
      style: "swiss",
      pages: [{ layout: "compose", notes: "n", compose: LAYOUT_ELEMENTS }],
    };
    const deckHtml = renderDeckHtml(spec, {});
    const kernelHtml = renderComposeHtml(LAYOUT_ELEMENTS, ts);
    // 产物 compose 段含内核产物的逐字节片段（字号/坐标/色键变量全对齐）
    expect(deckHtml).toContain(kernelHtml);
  });

  it("palette 注入为 --deck-* CSS 变量（kebab 映射，与内核色键引用对接）", () => {
    const { container } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={ts}
        palette={palette}
        slides={[LAYOUT_ELEMENTS]}
      />
    );
    const canvas = container.querySelector(".layout-compose") as HTMLElement;
    expect(canvas.style.getPropertyValue("--deck-brand")).toBe(palette.brand);
    expect(canvas.style.getPropertyValue("--deck-brand-soft")).toBe(palette.brandSoft);
    expect(canvas.style.getPropertyValue("--deck-bg")).toBe(palette.bg);
  });

  it("缩放壳：外层可视尺寸 = 画布 × scale，内层保持 1280×720 + transform 缩放", () => {
    const { container, getAllByRole } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={ts}
        palette={palette}
        slides={[LAYOUT_ELEMENTS, LAYOUT_ELEMENTS]}
        titles={["封面", "章节幕"]}
        scale={0.5}
      />
    );
    const shells = getAllByRole("img");
    expect(shells).toHaveLength(2);
    expect(shells[0].style.width).toBe("640px");
    expect(shells[0].style.height).toBe("360px");
    const inner = container.querySelector(".layout-compose") as HTMLElement;
    expect(inner.style.width).toBe("1280px");
    expect(inner.style.transform).toBe("scale(0.5)");
  });

  it("image 元素无 resolver → 虚线占位框（plan 期无实图不炸）", () => {
    const { container } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={ts}
        palette={palette}
        slides={[[{ type: "image", src: "assets/x.png", x: 64, y: 64, w: 400, h: 300 }]]}
      />
    );
    expect(container.innerHTML).toContain("dashed");
  });

  it("传入 style 时同步挂 data-style 与对应风格字体栈", () => {
    const { container } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={ts}
        palette={palette}
        slides={[LAYOUT_ELEMENTS]}
        style="editorial"
      />
    );
    const canvas = container.querySelector(".layout-compose") as HTMLElement;
    expect(canvas.getAttribute("data-style")).toBe("editorial");
    expect(canvas.style.fontFamily).toContain("serif");
  });
});

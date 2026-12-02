import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { SlideThumbnails } from "./SlideThumbnails";

const typeScale = { hero: 116, display: 48, body: 20, tiny: 13 };
const palette = {
  bg: "#f4f4f2", card: "#ffffff", fg: "#111111", subtle: "#555555",
  brand: "#d93a2b", gold: "#111111", border: "#d9d9d6", brandSoft: "#fbe9e7",
};

describe("SlideThumbnails 缩略画布渲染原语（领域中立）", () => {
  it("按 token 查表渲染：字阶 px×缩放、调色板取色、元素齐全", () => {
    const { getByText, getByRole } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={typeScale}
        palette={palette}
        scale={0.4}
        titles={["封面"]}
        slides={[
          [
            { type: "text", x: 64, y: 40, w: 600, h: 30, text: "01 · WHY", scale: "tiny", color: "subtle", letterSpacing: 2 },
            { type: "text", x: 64, y: 150, w: 1152, h: 100, text: "主张句", scale: "display", color: "fg", weight: "bold" },
            { type: "divider", x: 64, y: 452, w: 1152, color: "border" },
            { type: "chip", x: 64, y: 486, w: 216, text: "拖拽搭建", color: "brand" },
          ],
        ]}
      />
    );
    // 版式名与元素文本渲染
    expect(getByText("封面")).toBeTruthy();
    expect(getByText("主张句")).toBeTruthy();
    expect(getByText("拖拽搭建")).toBeTruthy();
    // 画布缩放：1280×0.4 = 512
    const canvas = getByRole("img", { name: "版式预览 1" });
    expect(canvas.style.width).toBe("512px");
    expect(canvas.style.height).toBe("288px");
    // 背景取调色板 bg
    expect(canvas.style.background).toContain("rgb(244, 244, 242)");
  });

  it("image 非可加载 src 渲染占位框（plan 阶段资产未生成的场景）", () => {
    const { getByText } = render(
      <SlideThumbnails
        canvas={{ width: 1280, height: 720 }}
        typeScale={typeScale}
        palette={palette}
        slides={[[{ type: "image", src: "assets/shot.png", x: 704, y: 300, w: 512, h: 340, fit: "cover" }]]}
      />
    );
    expect(getByText(/shot\.png/)).toBeTruthy();
  });
});

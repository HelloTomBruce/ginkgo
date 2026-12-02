import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Renderer } from "@openuidev/react-lang";
import { pptLibrary } from "./pptLibrary";

const DSL =
  'root = Root([SlideThumbnails({ width: 1280, height: 720 }, { hero: 96, tiny: 12 }, { bg: "#0F1B2E", fg: "#EDF3FF", subtle: "#93A5C4", brand: "#4CC9FF", border: "#2A3A55", brandSoft: "#134252" }, [[{ type: "text", x: 64, y: 210, w: 900, h: 110, text: "WorkBuddy", scale: "hero", color: "fg", weight: "bold" }, { type: "divider", x: 64, y: 600, w: 1152, color: "border" }], [{ type: "text", x: 64, y: 216, w: 320, h: 100, text: "01", scale: "hero", color: "brand" }]], ["封面 cover", "章节幕 section"], 0.4)])';

describe("pptLibrary 生产渲染路径（宿主 UiSpecRenderer 同款 Renderer）", () => {
  it("pptLibrary 下的 SlideThumbnails 真实渲染出版式画布", () => {
    const { getByText, getAllByRole } = render(
      <Renderer library={pptLibrary} response={DSL} isStreaming={false} />
    );
    expect(getByText("WorkBuddy")).toBeTruthy();
    expect(getByText("封面 cover")).toBeTruthy();
    const canvases = getAllByRole("img");
    expect(canvases).toHaveLength(2);
    expect(canvases[0].style.width).toBe("512px");
  });
});

import { describe, it, expect } from "vitest";
import { createParser } from "@openuidev/react-lang";
import { pptLibrary } from "./pptLibrary";

/**
 * ppt 自持组件库的契约验证：组件归应用维护，
 * 底座渲染引擎（宿主 UiSpecRenderer）用这份库解析/渲染 ginkgo DSL。
 */
describe("pptLibrary 自持组件库（与 analytics 同构）", () => {
  it("注册了 ppt 自己的版式预览组件 + Root", () => {
    const schema = JSON.stringify(pptLibrary.toJSONSchema());
    expect(schema).toContain("SlideThumbnails");
    expect(schema).toContain("Root");
  });

  it("prompt 约定的 DSL 形态可被解析（数组参数按位置传参）", () => {
    const dsl =
      'root = Root([SlideThumbnails({ width: 1280, height: 720 }, { hero: 96, tiny: 12 }, { bg: "#0F1B2E", fg: "#EDF3FF", subtle: "#93A5C4", brand: "#4CC9FF", border: "#2A3A55", brandSoft: "#134252" }, [[{ type: "text", x: 64, y: 210, w: 900, h: 110, text: "WorkBuddy", scale: "hero", color: "fg", weight: "bold" }, { type: "divider", x: 64, y: 600, w: 1152, color: "border" }]], ["封面 cover"], 0.4)])';
    const result = createParser(pptLibrary.toJSONSchema(), "Root").parse(dsl);
    expect(result.meta?.errors ?? []).toHaveLength(0);
    const child = (result.root?.props as { children?: Array<Record<string, unknown>> })?.children?.[0];
    expect(child?.typeName).toBe("SlideThumbnails");
    const props = child?.props as Record<string, unknown>;
    expect(props.canvas).toEqual({ width: 1280, height: 720 });
    expect(props.scale).toBe(0.4);
    expect(Array.isArray(props.slides)).toBe(true);
  });

  it("支持第 7 参可选 style 风格档标识", () => {
    const dsl =
      'root = Root([SlideThumbnails({ width: 1280, height: 720 }, { hero: 96, tiny: 12 }, { bg: "#f4f4f2", fg: "#111111" }, [[]], ["封面"], 0.4, "swiss")])';
    const result = createParser(pptLibrary.toJSONSchema(), "Root").parse(dsl);
    expect(result.meta?.errors ?? []).toHaveLength(0);
    const child = (result.root?.props as { children?: Array<Record<string, unknown>> })?.children?.[0];
    const props = child?.props as Record<string, unknown>;
    expect(props.style).toBe("swiss");
  });

  it("对象字面量作为调用参数会解析失败（故 prompt 必须用数组形态）", () => {
    const bad =
      'root = Root([SlideThumbnails({ canvas: { width: 1280, height: 720 }, scale: 0.4, typeScale: {}, palette: {}, slides: [] })])';
    const result = createParser(pptLibrary.toJSONSchema(), "Root").parse(bad);
    const children = (result.root?.props as { children?: unknown[] })?.children ?? [];
    // 对象形态拿不到 props（children 为空）——这正是线上「已就绪但无内容」的成因
    expect(children).toHaveLength(0);
  });
});

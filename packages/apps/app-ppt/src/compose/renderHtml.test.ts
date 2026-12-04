import { describe, it, expect } from "vitest";
import {
  renderComposeElement,
  renderComposeHtml,
  COMPOSE_LAYOUT_CSS,
  COMPOSE_IMAGE_CSS,
  COMPOSE_CSS,
  COMPOSE_PREVIEW_STYLE_CSS,
  STYLE_PREVIEW_FONTS,
} from "./renderHtml";
import type { ComposeElement } from "../pptSpec";
import { STYLE_PROFILES } from "../server/deckStyles";

/**
 * compose 渲染内核契约：服务端产物与客户端预览共用本实现——
 * 这里的断言就是「预览 = 产物」的结构锚点，改渲染语义必须先改这里。
 */

const ts = STYLE_PROFILES.classic.typeScale;

const ALL_ELEMENTS: ComposeElement[] = [
  { type: "text", x: 64, y: 40, w: 600, h: 30, text: "01 · 定位 / WHY", scale: "tiny", color: "subtle", letterSpacing: 2 },
  { type: "text", x: 832, y: 40, w: 384, h: 30, text: "3 / 17", scale: "tiny", color: "subtle", align: "right" },
  { type: "text", x: 64, y: 150, w: 1152, text: "主张句写在这里", scale: "display", color: "fg", weight: "bold" },
  { type: "divider", x: 64, y: 452, w: 1152, color: "border", thickness: 2 },
  { type: "chip", x: 64, y: 486, w: 216, text: "拖拽搭建", color: "brand" },
  { type: "image", src: "assets/shot.png", x: 704, y: 300, w: 512, h: 340, fit: "cover" },
];

describe("compose 渲染内核（同构：server 产物与 client 预览共用）", () => {
  it("四类元素渲染：坐标/字阶/色键变量/字重/字距/对齐", () => {
    const html = renderComposeHtml(ALL_ELEMENTS, ts);

    // text：字阶查表 + 色键走 CSS 变量（宿主各自定义 --deck-*，markup 零色值硬编码）
    expect(html).toContain('class="c-text"');
    expect(html).toContain("left:64px;top:40px;width:600px;height:30px");
    expect(html).toContain(`font-size:${ts.tiny}px`);
    expect(html).toContain("color:var(--deck-subtle)");
    expect(html).toContain("letter-spacing:2px");
    expect(html).toContain("text-align:right");
    expect(html).toContain("font-weight:700");
    // divider：厚度与色键
    expect(html).toContain('class="c-divider"');
    expect(html).toContain("height:2px");
    expect(html).toContain("background:var(--deck-border)");
    // chip：缺省高 56 + 品牌色边框
    expect(html).toContain('class="c-chip"');
    expect(html).toContain("height:56px");
    expect(html).toContain("border-color:var(--deck-brand)");
  });

  it("色键 → CSS 变量名映射：brandSoft → --deck-brand-soft（kebab，非悬空驼峰引用）", () => {
    const html = renderComposeElement(
      { type: "chip", x: 64, y: 486, w: 216, text: "软色", color: "brandSoft" },
      ts
    );
    expect(html).toContain("var(--deck-brand-soft)");
    expect(html).not.toContain("var(--deck-brandSoft)");
  });

  it("元素级容错：预览通道消费未校验 DSL——缺 text/scale/src 降级渲染不抛错", () => {
    // text 缺 text 字段（流式中间态/草稿手写可能出现）：渲染空文本框
    const noText = renderComposeElement(
      { type: "text", x: 64, y: 100, w: 600, h: 40, scale: "body", color: "fg" } as never,
      ts
    );
    expect(noText).toContain('class="c-text"');
    expect(noText).not.toContain("undefined");
    // scale 非法：回落 body 字号
    const badScale = renderComposeElement(
      { type: "text", x: 64, y: 100, w: 600, h: 40, text: "x", scale: "giant" as never, color: "fg" },
      ts
    );
    expect(badScale).toContain(`font-size:${ts.body}px`);
    // 无 h 且 text 缺失（原实现此处抛 reading 'length'）
    expect(() =>
      renderComposeElement(
        { type: "text", x: 64, y: 100, w: 600, scale: "body", color: "fg" } as never,
        ts
      )
    ).not.toThrow();
    // chip / image 同容错（原实现 chip 缺 text 抛 reading 'replace'）
    expect(() =>
      renderComposeHtml(
        [
          { type: "chip", x: 64, y: 486, w: 216 } as never,
          { type: "image", x: 64, y: 64, w: 200, h: 200 } as never,
        ],
        ts
      )
    ).not.toThrow();
  });

  it("card 玻璃卡片：圆角/填充色键/透明度/描边；opacity 与 radius 数值收敛防注入", () => {
    const card = renderComposeElement(
      { type: "card", x: 40, y: 40, w: 584, h: 300, radius: 24, fill: "card", opacity: 0.6, border: true, borderColor: "border" },
      ts
    );
    expect(card).toContain('class="c-card"');
    expect(card).toContain("left:40px;top:40px;width:584px;height:300px");
    expect(card).toContain("border-radius:24px");
    expect(card).toContain("background:var(--deck-card)");
    expect(card).toContain("opacity:0.6");
    expect(card).toContain("border:1px solid var(--deck-border)");
    // 缺省：radius 16 / fill card / opacity 1 / 无描边
    const def = renderComposeElement({ type: "card", x: 0, y: 0, w: 100, h: 80 }, ts);
    expect(def).toContain("border-radius:16px");
    expect(def).toContain("opacity:1");
    expect(def).not.toContain("border:1px");
    // 注入载荷被数值收敛（opacity/radius 恶意字符串回落安全值）
    const hostile = renderComposeElement(
      { type: "card", x: 0, y: 0, w: 100, h: 80, opacity: '1;}body{background:url(x)' as never, radius: '0;}</div><script>' as never } as never,
      ts
    );
    expect(hostile).not.toContain("url(x)");
    expect(hostile).not.toContain("<script>");
    expect(hostile).toContain("opacity:1"); // NaN → Math.min/max 链回落
  });

  it("安全：坐标/数值字段收敛为数字、枚举字段白名单——属性闭合注入不可行", () => {
    // 坐标携带引号载荷（slides Schema 面为 z.any() 宽进）→ Number() 收敛后无法闭合 style 属性
    const injected = renderComposeElement(
      {
        type: "text", x: '64" onmouseover="alert(1)', y: 100, w: 600, h: 40,
        text: "hi", scale: "body", color: "fg",
        letterSpacing: '2px;background:url(javascript:alert(1))',
      } as never,
      ts
    );
    expect(injected).not.toContain("onmouseover");
    expect(injected).not.toContain("javascript:");
    expect(injected).toContain("left:0px"); // 非法坐标回落 0
    expect(injected).toContain('style="'); // 输出仍是合法单属性结构
    // 色键载荷：白名单外键回落 fallback，var() 引用不可注入
    const badColor = renderComposeElement(
      { type: "divider", x: 64, y: 100, w: 1152, color: "x);}body{background:url(evil" } as never,
      ts
    );
    expect(badColor).toContain("var(--deck-border)"); // fallback 生效
    expect(badColor).not.toContain("body{");
    // fit 白名单：整串不匹配 → 回落 cover（注入载荷被整体丢弃）
    const badFit = renderComposeElement(
      { type: "image", src: "a.png", x: 0, y: 0, w: 10, h: 10, fit: "contain;background:url(x)" } as never,
      ts,
      () => "deckimg-0"
    );
    expect(badFit).toContain("background-size:cover");
    expect(badFit).not.toContain("url(x)");
    // 合法 fit 透传
    const goodFit = renderComposeElement(
      { type: "image", src: "a.png", x: 0, y: 0, w: 10, h: 10, fit: "contain" } as never,
      ts,
      () => "deckimg-0"
    );
    expect(goodFit).toContain("background-size:contain");
    // 合法输入行为不变：align left 仍显式输出、letterSpacing 数字仍输出
    const valid = renderComposeElement(
      { type: "text", x: 64, y: 40, w: 600, h: 30, text: "t", scale: "tiny", color: "subtle", letterSpacing: 2, align: "left" },
      ts
    );
    expect(valid).toContain("letter-spacing:2px");
    expect(valid).toContain("text-align:left");
  });

  it("文本高度估算：无 h 时按字数×字阶推算行数（预览与产物同一份估算）", () => {
    const noH = renderComposeElement(
      { type: "text", x: 64, y: 100, w: 1152, text: "无显式高度的文本", scale: "display", color: "fg" },
      ts
    );
    // display=44px、w=1152 → 单行容 26 字，9 字一行 → h = 44*1.4
    expect(noH).toContain(`height:${44 * 1.4}px`);
  });

  it("image：resolveImage 命中 → 挂资产 class；缺失 → 虚线占位框（且带绝对定位）", () => {
    const withAsset = renderComposeElement(
      ALL_ELEMENTS[5],
      ts,
      (src) => (src === "assets/shot.png" ? "deckimg-0" : "")
    );
    expect(withAsset).toContain("deckimg-0");
    expect(withAsset).toContain("c-image"); // 绝对定位契约（旧实现缺失 position 掉回文档流）
    expect(withAsset).not.toContain("dashed");

    const missing = renderComposeElement(ALL_ELEMENTS[5], ts, () => "");
    expect(missing).toContain("dashed");
    expect(missing).toContain("var(--deck-muted)");
    // 不传 resolver（预览组件形态）等同缺失
    const preview = renderComposeElement(ALL_ELEMENTS[5], ts);
    expect(preview).toContain("dashed");
  });

  it("CSS 常量：布局段与 deckimg 基段齐全，合并段 = 两者拼接", () => {
    expect(COMPOSE_LAYOUT_CSS).toContain(".c-text { position: absolute");
    expect(COMPOSE_LAYOUT_CSS).toContain(".c-chip {");
    expect(COMPOSE_LAYOUT_CSS).toContain("background: var(--deck-card)");
    expect(COMPOSE_IMAGE_CSS).toContain(".deckimg {");
    expect(COMPOSE_IMAGE_CSS).toContain(".c-image { position: absolute");
    expect(COMPOSE_CSS).toBe(`${COMPOSE_LAYOUT_CSS}\n${COMPOSE_IMAGE_CSS}`);
    expect(STYLE_PREVIEW_FONTS.editorial).toContain("serif");
    expect(COMPOSE_PREVIEW_STYLE_CSS).toContain('[data-style="swiss"]');
  });

  it("同构护栏：内核零 Node / React 依赖（可被客户端 bundle 直接消费）", async () => {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const src = await fs.readFile(
      path.resolve(__dirname, "renderHtml.ts"),
      "utf-8"
    );
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/from\s+["']react["']/);
    expect(src).not.toMatch(/require\(/);
  });
});

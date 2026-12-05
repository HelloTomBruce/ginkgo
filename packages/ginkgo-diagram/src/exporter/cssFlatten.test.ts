import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { exportSvgDocument } from "./svg";
import { flattenSvgCss } from "./cssFlatten";

/**
 * CSS 展平器测试：
 *   1. 单元——specificity / 继承 / var() / 直接子级 / media 基准；
 *   2. 端到端回归守卫——sharp(librsvg) 实转 PNG，断言「非纯黑 + 多色分布」
 *      （本缺陷的原始症状：RGB 通道 mean=0 / stdev=0）。缺 sharp 时精准跳过。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));

const FIXTURE_HTML = [
  "<!doctype html><html><head><style>",
  ":root { --accent: #bf4520; --paper: #fafaf7; }",
  "body { color: #1b2421; font-family: X; }",
  ".zone { fill: #ececec; stroke: #bfc0c0; }",
  "rect { fill: #ffffff; }",
  ".zone.accent { fill: var(--accent); }",
  "svg > .node { fill: #1f6e62; }",
  "text { font-size: 14px; fill: #2d3142; }",
  "@media (prefers-color-scheme: dark) { .zone { fill: #1f2724; } }",
  "@keyframes pulse { from { opacity: .2 } to { opacity: 1 } }",
  ".animated { animation: pulse 2s ease; }",
  "</style></head><body>",
  '<svg viewBox="0 0 100 100">',
  '  <rect class="zone accent" x="1" y="1" width="40" height="40"/>',
  '  <rect class="zone" x="50" y="1" width="40" height="40"/>',
  '  <rect x="1" y="50" width="40" height="40"/>',
  '  <g><rect class="node" x="50" y="50" width="40" height="40"/></g>',
  '  <text x="10" y="90" class="animated">标签</text>',
  "</svg></body></html>",
].join("\n");

function styleOf(svg: string, tag: string): string[] {
  const styles: string[] = [];
  for (const match of svg.matchAll(new RegExp(`<${tag}[^>]*style="([^"]*)"`, "g"))) {
    styles.push(match[1]);
  }
  return styles;
}

/** inline style 里某属性的末值（CSS 重复声明以最后为准） */
function lastValue(style: string, prop: string): string | null {
  let result: string | null = null;
  for (const decl of style.split(";")) {
    const [name, ...rest] = decl.split(":");
    if (name.trim() === prop) result = rest.join(":").trim();
  }
  return result;
}

describe("CSS 展平器：单元行为", () => {
  const flattened = exportSvgDocument(FIXTURE_HTML, "fixture.html", {
    systemFonts: true,
    flattenCss: true,
  });

  it("style 块被移除，@import 网络字体不再存在", () => {
    expect(flattened).not.toContain("<style");
    expect(flattened).not.toContain("@import");
    expect(flattened).not.toContain("@keyframes");
  });

  it("specificity：.zone.accent（双 class + var 展开）胜过 rect 标签规则", () => {
    // 第一个 rect：rect(#0,0,1) → .zone(#0,1,0) → .zone.accent(#0,2,0)，
    // fill 末值 = var(--accent) 展开的 #bf4520
    const [accentRect] = styleOf(flattened, "rect");
    expect(lastValue(accentRect, "fill")).toBe("#bf4520");
  });

  it("var() 引用从根定义展开", () => {
    const styles = styleOf(flattened, "rect");
    expect(styles.some((s) => s.includes("var("))).toBe(false);
    expect(styles[1]).toContain("fill:#ececec"); // .zone
  });

  it("纯标签规则落到无 class 元素上", () => {
    expect(lastValue(styleOf(flattened, "rect")[2], "fill")).toBe("#ffffff");
  });

  it("svg > .node 直接子级组合器生效；深层 .node 不被误匹配", () => {
    // node rect 在 <g> 内（非 svg 直接子级）→ svg > .node 不命中；
    // 无其它规则命中 → 继承/默认（无 fill 声明）
    expect(lastValue(styleOf(flattened, "rect")[3], "fill")).not.toBe("#1f6e62");
  });

  it("文本继承 font-size 与 fill；animation 声明被丢弃", () => {
    const [textStyle] = styleOf(flattened, "text");
    expect(textStyle).toContain("font-size:14px");
    expect(textStyle).toContain("fill:#2d3142");
    expect(textStyle).not.toMatch(/animation/i);
  });

  it("preferDark=false 丢弃深色 media 组（浅色基准）", () => {
    // styles[1] = .zone rect：fill 末值保持浅色 #ececec
    expect(lastValue(styleOf(flattened, "rect")[1], "fill")).toBe("#ececec");
  });

  it("preferDark=true 取深色基准（fill 末值为深色）", () => {
    const dark = exportSvgDocument(FIXTURE_HTML, "fixture.html", {
      systemFonts: true,
      flattenCss: true,
      preferDark: true,
    });
    // 同 specificity 下 media 内规则源序更晚 → fill 末值 #1f2724
    expect(lastValue(styleOf(dark, "rect")[1], "fill")).toBe("#1f2724");
    expect(lastValue(styleOf(dark, "rect")[0], "fill")).toBe("#bf4520");
  });

  it("flattenSvgCss 对无 style 块的 SVG 是恒等变换", () => {
    const svg = '<svg xmlns="u"><rect fill="#fff"/></svg>';
    expect(flattenSvgCss(svg)).toBe(svg);
  });

  it("默认导出路径（systemFonts=false，样式表带 @import）展平后 var() 仍正确解析", () => {
    // diagram_export 的 PNG / 兼容路径不传 systemFonts：<style> 头部带 Google Fonts
    // @import 无块语句。若它被当成选择器吞掉后续规则，#slug-root 自定义属性会丢失，
    // var() 展开为空 → fill 被丢弃 → librsvg（sharp PNG）渲染成黑块。
    const flat = exportSvgDocument(FIXTURE_HTML, "fixture.html", { flattenCss: true });
    expect(flat).not.toContain("<style");
    expect(flat).not.toContain("@import");
    const [accentRect] = styleOf(flat, "rect");
    expect(lastValue(accentRect, "fill")).toBe("#bf4520");
  });

  it("嵌套 @media 超过 1024 层时抛错（与 cssRuleTree 上限一致，fail-closed）", () => {
    let sheet = ".zone { fill: #ececec; }";
    for (let depth = 0; depth < 1026; depth += 1) sheet = `@media screen { ${sheet} }`;
    const svg = `<svg xmlns="u" viewBox="0 0 10 10"><style>${sheet}</style><rect class="zone" x="0" y="0" width="10" height="10"/></svg>`;
    expect(() => flattenSvgCss(svg)).toThrow(
      "diagram CSS nesting exceeds the supported limit of 1024 blocks",
    );
  });
});

describe("CSS 展平器：librsvg（sharp）实转回归守卫", () => {
  const hasSharp = (() => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return !!require("sharp");
    } catch {
      return false;
    }
  })();
  const run = hasSharp ? it : it.skip;

  /** 渲染统计：非纯黑（有非零通道均值）且有色相分布（通道间均值有差异） */
  async function assertNotSolidColor(svg: string, label: string): Promise<void> {
    const sharp = (await import("sharp")).default;
    const png = await sharp(Buffer.from(svg, "utf8"), { density: 144 }).png().toBuffer();
    const stats = await sharp(png).stats();
    const means = stats.channels.slice(0, 3).map((c) => c.mean);
    const stdevs = stats.channels.slice(0, 3).map((c) => c.stdev);
    const allBlack = means.every((m) => m < 1);
    const solid = stdevs.every((s) => s < 1);
    expect(allBlack, `${label} 仍渲染为纯黑（means=${means.map((m) => m.toFixed(1))}）`).toBe(false);
    expect(solid, `${label} 是纯色图（stdev=${stdevs.map((s) => s.toFixed(1))}）`).toBe(false);
  }

  run("上游真实图展平后经 librsvg 渲染非纯黑且多色", async () => {
    const html = readFileSync(join(packageRoot, "test-fixtures", "upstream", "up-example-architecture.html"), "utf8");
    const svg = exportSvgDocument(html, "up-example-architecture.html", { systemFonts: true, flattenCss: true });
    await assertNotSolidColor(svg, "上游 architecture");
  }, 120_000);

  run("diagram_export 默认路径（systemFonts=false，样式表带 @import）展平后渲染非纯黑", async () => {
    // 工具的 PNG 导出不传 systemFonts：<style> 头部有 Google Fonts @import。
    // 回归症状：@import 吞掉首条规则 → var() 失定义 → 整图纯黑。
    const html = readFileSync(join(packageRoot, "test-fixtures", "upstream", "up-example-architecture.html"), "utf8");
    const svg = exportSvgDocument(html, "up-example-architecture.html", { flattenCss: true });
    await assertNotSolidColor(svg, "上游 architecture（默认导出路径）");
  }, 120_000);

  run("对照：含 var() 的 SVG 不展平时 librsvg 丢色（用户缺陷的最小复刻）", async () => {
    const html = [
      "<!doctype html><html><head><style>",
      ":root { --paper: #fafaf7; --ink: #1b2421; --accent: #1f6e62; }",
      ".zone { fill: var(--paper); }",
      ".node { fill: var(--accent); stroke: var(--ink); }",
      "</style></head><body>",
      '<svg viewBox="0 0 100 100">',
      '  <rect class="zone" x="0" y="0" width="100" height="100"/>',
      '  <rect class="node" x="20" y="20" width="60" height="60"/>',
      "</svg></body></html>",
    ].join("\n");

    const raw = exportSvgDocument(html, "var-case.html", { systemFonts: true });
    const flat = exportSvgDocument(html, "var-case.html", { systemFonts: true, flattenCss: true });
    const sharp = (await import("sharp")).default;
    const render = async (svg: string) => {
      const png = await sharp(Buffer.from(svg, "utf8"), { density: 144 }).png().toBuffer();
      return (await sharp(png).stats()).channels.slice(0, 3).map((c) => c.mean);
    };
    const rawMeans = await render(raw);
    const flatMeans = await render(flat);
    // 未展平：var() 不可解析 → 形状回落黑/透明，整图接近纯色
    const rawSolid = rawMeans.every((m) => m < 1) || new Set(rawMeans.map((m) => m.toFixed(0))).size <= 1;
    expect(rawSolid, `未展平 SVG 意外渲染出多色（means=${rawMeans}）——librsvg 已支持 var()，可考虑放开 PNG 强制展平`).toBe(true);
    // 展平后：纸白底 + 青玉节点，通道均值间有显著差异
    expect(new Set(flatMeans.map((m) => m.toFixed(0))).size).toBeGreaterThanOrEqual(2);
  }, 120_000);
});

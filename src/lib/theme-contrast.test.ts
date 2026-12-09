import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * G1 · token 对比度回归守卫。
 *
 * 直接解析能力包 theme.css 的亮/暗两套 token，用 OKLCH → 线性 sRGB → WCAG
 * 相对亮度公式计算真实对比度（与设计评审用的是同一套换算），断言所有
 * 「文字色 / 其典型表面」组合 ≥ 4.5:1（HIG accessibility.md 对 ≤17pt 文字的门槛）。
 *
 * 色彩管线（严格按 WCAG 2.x）：
 *   oklch → 线性 sRGB → （带 alpha 的背景先在线性空间合成到画布底）→ 相对亮度 → 对比度。
 * 注意：合成必须用线性值 + 独立的 alpha 通道，不能把颜色通道误当透明度。
 *
 * 价值：以后任何人调 token，把某个文字档调暗到 AA 以下，pnpm test 当场红，
 * 而不是上线后靠肉眼发现。改 faint/新增文字 token 时同步登记到 PAIRS。
 */

const THEME_CSS = path.resolve(
  __dirname,
  "../../packages/ginkgo-components/src/styles/theme.css"
);

interface Oklch {
  l: number; // 0..1
  c: number;
  h: number; // deg
  alpha: number; // 0..1，缺省 1
}

/** oklch(56% 0.014 150) / oklch(22% 0.02 245 / 35%) / oklch(1 0 0) 均可 */
function parseOklch(value: string): Oklch | null {
  const m = value.match(
    /oklch\(\s*([\d.]+)(%?)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/
  );
  if (!m) return null;
  let alpha = 1;
  if (m[5] !== undefined) {
    alpha = m[5].endsWith("%") ? parseFloat(m[5]) / 100 : parseFloat(m[5]);
  }
  const l = m[2] === "%" ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
  return { l, c: parseFloat(m[3]), h: parseFloat(m[4]), alpha };
}

/** OKLCH → 线性 sRGB（不经过 gamma 编码） */
function oklchToLinear({ l, c, h }: Oklch): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3, M = m_ ** 3, S = s_ ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return [
    clamp(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clamp(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clamp(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

/** 线性 sRGB → gamma 编码（供调试输出十六进制用） */
function encode(x: number): number {
  const v = Math.min(1, Math.max(0, x));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** WCAG 相对亮度：输入必须是线性值（等价于对编码值先做 f() 逆变换） */
function luminance(linear: [number, number, number]): number {
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** alpha 合成（source-over，线性空间）：color×α + base×(1−α) */
function composite(
  color: [number, number, number],
  alpha: number,
  base: [number, number, number]
): [number, number, number] {
  return [
    color[0] * alpha + base[0] * (1 - alpha),
    color[1] * alpha + base[1] * (1 - alpha),
    color[2] * alpha + base[2] * (1 - alpha),
  ];
}

function contrast(linearFg: [number, number, number], linearBg: [number, number, number]): number {
  const l1 = luminance(linearFg);
  const l2 = luminance(linearBg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

type Tokens = Map<string, string>;

/** 解析 theme.css：返回亮色与暗色两套 token 表（各自只收自己作用域的声明） */
async function parseTheme(): Promise<{ light: Tokens; dark: Tokens }> {
  const css = await fs.readFile(THEME_CSS, "utf8");
  const lines = css.split("\n");
  const light: Tokens = new Map();
  const dark: Tokens = new Map();
  let inDark = false;
  let depth = 0;
  const decl = /^\s*(--[\w-]+):\s*([^;]+);/;
  for (const line of lines) {
    if (line.includes("@media (prefers-color-scheme: dark)")) {
      inDark = true;
      depth = 0;
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    if (inDark && depth <= 0) inDark = false; // 暗色块闭合
    const m = line.match(decl);
    if (m) {
      if (inDark) dark.set(m[1], m[2].trim());
      else light.set(m[1], m[2].trim());
    }
  }
  return { light, dark };
}

/** var() 解引用（支持多级，带环检测） */
function resolve(tokens: Tokens, name: string, seen = new Set<string>()): string | null {
  const value = tokens.get(name);
  if (value === undefined) return null;
  const ref = value.match(/^var\(--([\w-]+)\)$/);
  if (ref) {
    if (seen.has(name)) return null;
    seen.add(name);
    return resolve(tokens, `--${ref[1]}`, seen);
  }
  return value;
}

/** token → 线性 RGB + alpha（供合成） */
function linearOf(
  tokens: Tokens,
  name: string
): { linear: [number, number, number]; alpha: number } | null {
  const raw = resolve(tokens, name);
  if (!raw) return null;
  const ok = parseOklch(raw);
  if (!ok) return null;
  return { linear: oklchToLinear(ok), alpha: ok.alpha };
}

/** [文字 token, 表面 token, 说明]——新增可作文字用的 token 时同步登记 */
const PAIRS: Array<[string, string, string]> = [
  ["--foreground", "--background", "正文/画布"],
  ["--foreground", "--card", "正文/卡片"],
  ["--foreground-subtle", "--background", "次级说明/画布"],
  ["--muted-foreground", "--background", "辅助文字/画布"],
  ["--foreground-faint", "--background", "占位/时间戳/画布"],
  ["--brand-fg", "--card", "品牌文字/卡片"],
  ["--brand-fg", "--brand-soft", "品牌文字/品牌浅底"],
  ["--brand-on-solid", "--brand-solid", "实心按钮文字"],
  ["--gold-fg", "--gold-soft", "金文字/金浅底"],
  ["--gold-on-solid", "--gold-solid", "金实心文字"],
  ["--info-fg", "--info-soft", "info 文字/浅底"],
  ["--success-fg", "--success-soft", "success 文字/浅底"],
  ["--warning-fg", "--warning-soft", "warning 文字/浅底"],
  ["--danger-fg", "--danger-soft", "danger 文字/浅底"],
  ["--danger-on-solid", "--danger-solid", "danger 实心文字"],
  ["--success-on-solid", "--success-solid", "success 实心文字"],
  ["--warning-on-solid", "--warning-solid", "warning 实心文字"],
];

/** 单套 token 表的完整校验；mode 仅用于报错文案 */
async function checkSet(mode: "亮色" | "暗色"): Promise<string[]> {
  const { light, dark } = await parseTheme();
  const tokens: Tokens =
    mode === "亮色"
      ? light
      : new Map([...light, ...dark].filter(([k]) => !light.has(k) || dark.has(k)));
  // 注：暗色取「暗色块覆写的值；未覆写的回落亮色」——直接用 merged 语义：
  const merged: Tokens = mode === "亮色" ? light : new Map([...light, ...dark]);
  const base = linearOf(merged, "--background");
  if (!base) return ["画布底 --background 解析失败"];

  const failures: string[] = [];
  for (const [fgName, bgName, label] of PAIRS) {
    const fg = linearOf(merged, fgName);
    const bg = linearOf(merged, bgName);
    if (!fg || !bg) {
      failures.push(`${label}：token 缺失或非 oklch（${fgName} / ${bgName}）`);
      continue;
    }
    // 背景带 alpha（暗色 soft 是 oklch(... / 35%)）先合成到画布底；前景按不透明处理
    const bgComposited = composite(bg.linear, bg.alpha, base.linear);
    const ratio = contrast(fg.linear, bgComposited);
    if (ratio < 4.5) {
      const hex = "#" + bgComposited.map((v) => Math.round(encode(v) * 255).toString(16).padStart(2, "0")).join("");
      failures.push(`${label} ${fgName}/${bgName} = ${ratio.toFixed(2)}:1（合成底 ${hex}）`);
    }
  }
  return failures;
}

describe("theme token 对比度（WCAG AA，源自设计评审 F3）", () => {
  it("亮色：全部文字/表面组合 ≥ 4.5:1", async () => {
    const failures = await checkSet("亮色");
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("暗色：全部文字/表面组合 ≥ 4.5:1", async () => {
    const failures = await checkSet("暗色");
    expect(failures, failures.join("\n")).toEqual([]);
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 主题契约守卫（可执行断言）。
 *
 * 定调（石墨 × 青玉 × 秋金）之后，主题结构变成三条不可回退的约束：
 *   1. 唯一事实来源在能力包（`packages/ginkgo-components/src/styles/theme.css`），
 *      宿主 `src/app/globals.css` 只许装配，不许再内联定义颜色 —— 否则应用包/能力包
 *      会吃到第二份真相，主题立刻分裂；
 *   2. 亮暗必须双套：任何品牌/签名 token 在暗色块里缺失，都会表现为"暗色下某处突然没色"；
 *   3. 应用包只许通过别名声（`--app-accent-*`）或语义 token 取色，不许用
 *      `bg-[#xxx]` 这类任意值绕过主题 —— 那等于把颜色写死在组件里。
 *
 * 用测试而不是 code review 记忆：这些是跨文件、跨包的结构约束。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");
const THEME_CSS = path.join(REPO_ROOT, "packages/ginkgo-components/src/styles/theme.css");
const TAILWIND_CSS = path.join(REPO_ROOT, "packages/ginkgo-components/src/styles/tailwind.css");
const HOST_CSS = path.join(REPO_ROOT, "src/app/globals.css");

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", ".git", "coverage", ".dsh-browser"]);

async function read(file: string): Promise<string> {
  return fs.readFile(file, "utf8");
}

async function collectTsx(dir: string, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectTsx(abs, out);
    } else if (/\.(tsx?|mts)$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

/** 契约必须锁定的 token 家族：少一个，组件侧对应语义就退化成"无样式" */
const REQUIRED_TOKENS = [
  // 中性 / 表面
  "--background:",
  "--foreground:",
  "--surface-page:",
  "--surface-sunken:",
  "--border:",
  // 品牌层（结构色）
  "--brand-soft:",
  "--brand-border:",
  "--brand-fg:",
  "--brand-solid:",
  "--brand-on-solid:",
  // 签名层（情绪色）
  "--gold-soft:",
  "--gold-border:",
  "--gold-fg:",
  "--gold-solid:",
  "--gold-on-solid:",
  // 状态层
  "--info-solid:",
  "--success-solid:",
  "--warning-solid:",
  "--danger-solid:",
  // 图表与梯队
  "--chart-1:",
  "--chart-6:",
  "--rank-1-solid:",
  // 动效与微光
  "--dur-1:",
  "--dur-4:",
  "--motion-ease-out-quint:",
  "--glow-brand:",
  "--glow-gold:",
  "--sheen-color:",
  // 应用级扩展点
  "--app-accent:",
  "--app-accent-text:",
  // 打印纸张主题（住在契约里，不在宿主）
  "--paper-bg:",
  "--paper-fg:",
];

// ---- 对比度工具（oklch → sRGB，标准公式，避免为了一个断言引入依赖）----
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function oklchToRgb([L, C, hDeg]: [number, number, number]): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((v) => {
    const clamped = clamp01(v);
    const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return clamp01(srgb) * 255;
  }) as [number, number, number];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 从 CSS 片段里取出某个 token 的 oklch 值 */
function tokenOklch(css: string, name: string): [number, number, number] {
  const m = css.match(new RegExp(`${name}:\\s*oklch\\(([^)]+)\\)`));
  if (!m) throw new Error(`未找到 ${name} 的 oklch 值`);
  const [l, c, h] = m[1].trim().split(/\s+/);
  return [parseFloat(l) / 100, parseFloat(c), parseFloat(h)];
}

describe("主题契约", () => {
  it("契约文件在能力包内，且覆盖全部 token 家族", async () => {
    const css = await read(THEME_CSS);
    const missing = REQUIRED_TOKENS.filter((t) => !css.includes(t));
    expect(missing, `theme.css 缺少 token: ${missing.join(", ")}`).toEqual([]);
  });

  it("亮暗双套：品牌与签名色在暗色块内都有覆写", async () => {
    const css = await read(THEME_CSS);
    const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
    expect(darkStart, "theme.css 缺少暗色媒体查询块").toBeGreaterThan(0);
    const darkBlock = css.slice(darkStart);

    for (const token of ["--brand-solid:", "--brand-fg:", "--gold-solid:", "--gold-fg:", "--glow-gold:"]) {
      expect(darkBlock.includes(token), `暗色块缺少 ${token}`).toBe(true);
    }
  });

  it("应用级换肤：data-app-accent 覆盖层与别名声存在", async () => {
    const css = await read(THEME_CSS);
    expect(css).toContain('[data-app-accent="gold"]');
    expect(css).toContain('[data-app-accent="info"]');
    expect(css).toContain("--app-accent-soft:");
  });

  it("Tailwind 适配层把品牌/签名/动效登记进命名空间", async () => {
    const css = await read(TAILWIND_CSS);
    for (const entry of [
      "--color-brand-solid:",
      "--color-gold-solid:",
      "--color-app-accent:",
      "--transition-duration-panel:",
      "--ease-out-quint:",
      "--shadow-glow-brand:",
      '@import "./theme.css"',
    ]) {
      expect(css.includes(entry), `tailwind.css 缺少 ${entry}`).toBe(true);
    }
  });

  it("宿主 globals.css 只装配，不再内联定义主题色", async () => {
    const css = await read(HOST_CSS);
    expect(
      css.includes('@import "@ginkgolab/components/styles/tailwind.css"'),
      "宿主必须通过包名引入主题契约（不要复制一份进来）"
    ).toBe(true);

    // 强不变量：宿主**一个颜色字面量都不许有**（含打印块）。
    // 打印配色是「另一套 token 取值」，属于调色板数据，归 theme.css 的 @media print；
    // 宿主只保留版式（隐藏/分页）。
    const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "");
    const code = stripComments(css);
    const colorLiterals = [...code.matchAll(/oklch\(|#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]);
    expect(
      colorLiterals,
      `globals.css 出现颜色字面量（应移入 theme.css）：${colorLiterals.join(", ")}`
    ).toEqual([]);

    for (const token of ["--brand-solid:", "--gold-solid:", "--info-solid:", "--chart-1:", "--dur-1:"]) {
      expect(code.includes(token), `globals.css 不应内联定义 ${token}`).toBe(false);
    }
  });

  it("组件不使用任意值颜色绕过主题（bg-[#xxx] / text-[rgb(…)] 等）", async () => {
    const files = [
      ...(await collectTsx(path.join(REPO_ROOT, "src"))),
      ...(await collectTsx(path.join(REPO_ROOT, "packages"))),
    ];
    // 这是为图标/favicon 这类"静态 artwork"保留的豁免
    const ALLOW = new Set(["src/app/icon.tsx", "src/components/GinkgoLogo.tsx"]);
    const ARBITRARY_COLOR = /(?:bg|text|border|ring|fill|stroke|shadow)-\[(?:#|rgb|hsl|oklch)/;
    const offenses: string[] = [];

    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file);
      if (ALLOW.has(rel)) continue;
      // 测试文件自身会举例反例字符串，跳过
      if (/\.(test|spec)\.(ts|tsx|mts)$/.test(rel)) continue;
      const source = await read(file);
      source.split("\n").forEach((line, i) => {
        if (ARBITRARY_COLOR.test(line)) offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
      });
    }

    expect(offenses, `请改用语义 token，见 docs/theme-tokens.md:\n${offenses.join("\n")}`).toEqual([]);
  });
  it("对比度底线：最弱文字 ≥3:1，品牌/按钮文字 ≥4.5:1（亮暗双套）", async () => {
    const css = await read(THEME_CSS);
    const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
    const lightPart = css.slice(0, darkStart);
    const darkPart = css.slice(darkStart);

    const cases: Array<{ label: string; fg: string; bg: string; min: number }> = [
      { label: "最弱文字", fg: "--foreground-faint", bg: "--background", min: 3 },
      { label: "正文", fg: "--foreground", bg: "--background", min: 7 },
      { label: "主按钮", fg: "--brand-on-solid", bg: "--brand-solid", min: 4.5 },
      { label: "品牌文字", fg: "--brand-fg", bg: "--background", min: 4.5 },
      { label: "金徽章", fg: "--gold-fg", bg: "--gold-soft", min: 4.5 },
    ];

    const failures: string[] = [];
    for (const [mode, part] of [
      ["亮色", lightPart],
      ["暗色", darkPart],
    ] as const) {
      for (const { label, fg, bg, min } of cases) {
        const ratio = contrast(oklchToRgb(tokenOklch(part, fg)), oklchToRgb(tokenOklch(part, bg)));
        if (ratio < min) failures.push(`${mode} ${label}: ${ratio.toFixed(2)}:1 < ${min}:1`);
      }
    }

    expect(failures, `对比度不达底线:\n${failures.join("\n")}`).toEqual([]);
  });
});

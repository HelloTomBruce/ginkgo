import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * G2 · UI 源码扫描守卫（源自设计评审 F4 / F5 / F11）。
 *
 * 三条硬规则，违反即测试失败：
 *   1. 实心语义底（brand/primary/状态色 solid、app-accent）上禁止 text-white ——
 *      暗色下实心底变亮，白字对比度塌到 3~4:1；必须用对应的 *-on-solid token
 *      （黑场豁免：同ClassName 含 bg-black / bg-surface-inverse，如 lightbox）。
 *   2. 禁止 text-[Npx] 且 N < 10 —— HIG 桌面文字最低 10pt；10/11px 请用
 *      text-2xs / text-11（rem 档，随用户浏览器字号缩放）。
 *   3. 禁止裸 ms 时长（duration-150/200/300…）—— 动效只有四级
 *      duration-quick|base|panel|brand（120/200/280/460ms），写裸值等于绕过体系。
 *   4.（组件基座）禁止裸数字 z-index —— 层级只有三档 token：
 *      z-[var(--z-panel)]=20（in-place 浮层）/ z-[var(--z-modal)]=50（模态）/
 *      z-[var(--z-toast)]=60（轻提示），裸数字等于绕开层级表。
 *   5.（组件基座）焦点环色源统一 —— 一律 ring-ring 派生（--ring = 品牌焦点环），
 *      禁止 ring-brand-fg/* 旁路（宽度两档：标准控件 ring-3 / 小控件 ring-2）。
 *      有意例外：AlertDialog danger tone 的 ring-danger-fg/20（语义色环，随 tone 走）。
 *
 * 规则 4/5 只扫组件基座（packages/ginkgo-components/src）——宿主/应用包是
 * 消费方，不在本守卫范围（基座管住源头，样式随 token 自动统一）。
 */

const SKIP_DIRS = new Set(["node_modules", "dist", ".next", ".git", "coverage", ".dsh-browser"]);
const SCAN_ROOTS = ["src", "packages/apps", "packages/ginkgo-components/src"].map((p) =>
  path.resolve(__dirname, "../..", p)
);

async function collectFiles(dir: string, out: string[] = []): Promise<string[]> {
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
      await collectFiles(abs, out);
    } else if (/\.(tsx|ts)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

// 用拼接构造，避免本文件自身的字面量被其他扫描守卫误伤
const TEXT_WHITE = new RegExp(["text", "white(?:/\\d+)?(?![\\w-])"].join("-"));
const SOLID_BG = new RegExp(
  ["bg-(?:brand-solid|app-accent|primary|success-solid|danger-solid|warning-solid|info-solid)(?![\\w-])"].join("")
);
const BLACKFIELD = new RegExp(["bg-(?:black|surface-inverse)(?![\\w-])"].join("-"));
const TINY_PX = /text-\[(\d+)px\]/;
const BARE_DURATION = /duration-\d+/;

// 规则 4/5 扫描范围：仅组件基座 src（宿主/应用包为消费方，不管）
const COMPONENTS_SRC = path.resolve(__dirname, "../..", "packages/ginkgo-components/src");
// 裸数字 z-index：z-20 / z-50 / z-[60] 等（var(--z-*) 变量形式豁免）
const BARE_Z = /(?<![\w-])z-(?:\d{1,3}|\[\d{1,3}\])(?![\w-])/;
// 焦点环旁路色源（应统一 ring-ring/*）
const RING_BYPASS = /ring-brand-fg(?:\/\d+)?/;

describe("UI 源码扫描守卫", () => {
  it("实心语义底上不用 text-white（用 *-on-solid token；黑场豁免）", async () => {
    const offenses: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of await collectFiles(root)) {
        const rel = path.relative(path.resolve(__dirname, "../.."), file);
        const lines = (await fs.readFile(file, "utf8")).split("\n");
        lines.forEach((line, i) => {
          if (TEXT_WHITE.test(line) && SOLID_BG.test(line) && !BLACKFIELD.test(line)) {
            offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
          }
        });
      }
    }
    expect(
      offenses,
      `以下位置在实心语义底上用了 text-white（暗色下对比度失效），请改用对应 *-on-solid token：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("禁止 <10px 的 text-[Npx]（用 text-2xs / text-11 rem 档）", async () => {
    const offenses: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of await collectFiles(root)) {
        const rel = path.relative(path.resolve(__dirname, "../.."), file);
        const lines = (await fs.readFile(file, "utf8")).split("\n");
        lines.forEach((line, i) => {
          const m = line.match(TINY_PX);
          if (m && Number(m[1]) < 10) {
            offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
          }
        });
      }
    }
    expect(
      offenses,
      `以下位置出现 <10px 定值字号（HIG 桌面最低 10pt，且 px 不随用户字号缩放）：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("禁止裸 ms 时长（只用 duration-quick|base|panel|brand 四档）", async () => {
    const offenses: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of await collectFiles(root)) {
        const rel = path.relative(path.resolve(__dirname, "../.."), file);
        const lines = (await fs.readFile(file, "utf8")).split("\n");
        lines.forEach((line, i) => {
          if (BARE_DURATION.test(line)) {
            offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
          }
        });
      }
    }
    expect(
      offenses,
      `以下位置用了裸 ms 时长，请换 duration-quick(120)/base(200)/panel(280)/brand(460)：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("组件基座禁止裸数字 z-index（只用 --z-panel / --z-modal / --z-toast 三档变量形式）", async () => {
    const offenses: string[] = [];
    for (const file of await collectFiles(COMPONENTS_SRC)) {
      const rel = path.relative(path.resolve(__dirname, "../.."), file);
      const lines = (await fs.readFile(file, "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (BARE_Z.test(line)) {
          offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
        }
      });
    }
    expect(
      offenses,
      `以下位置用了裸数字 z-index，请换 z-[var(--z-panel)](20)/z-[var(--z-modal)](50)/z-[var(--z-toast)](60)，新层级先进 theme.css 层级表：\n${offenses.join("\n")}`
    ).toEqual([]);
  });

  it("组件基座焦点环色源统一（ring-ring/* 优先，禁 ring-brand-fg 旁路）", async () => {
    const offenses: string[] = [];
    for (const file of await collectFiles(COMPONENTS_SRC)) {
      const rel = path.relative(path.resolve(__dirname, "../.."), file);
      const lines = (await fs.readFile(file, "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (RING_BYPASS.test(line)) {
          offenses.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
        }
      });
    }
    expect(
      offenses,
      `以下位置焦点环用了 ring-brand-fg 旁路色源，请统一为 ring-ring/50（宽度两档：标准控件 ring-3、小控件 ring-2）：\n${offenses.join("\n")}`
    ).toEqual([]);
  });
});

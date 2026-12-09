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
});

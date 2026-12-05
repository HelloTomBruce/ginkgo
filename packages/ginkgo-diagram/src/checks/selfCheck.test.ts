import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractCanonicalController,
  normalizedController,
  verifyDiagramHtml,
} from "./selfCheck";
import { isWideEastAsian } from "./unicode";

/**
 * self_check parity：TS 移植版 vs 上游 Python 参考实现。
 *
 * 语料 = 6 个随包模板 + 5 个真实上游图 + 2 个故障注入用例；
 * offline=false/true 两种模式各跑一遍，错误列表逐条（含顺序）比对。
 * canonical controller 也两侧比对——它本身验证了 DiagramParser 的 script 提取。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const driver = join(packageRoot, "test-fixtures", "checks", "self_check_ref.py");
const templateMotion = readFileSync(join(packageRoot, "assets", "template-motion.html"), "utf8");

interface RefResult {
  file: string;
  offline?: boolean;
  canonical?: string;
  errors?: string[];
  error?: string;
}

function reference(filePath: string, offline: boolean): RefResult {
  const args = [driver, ...(offline ? ["--offline"] : []), filePath];
  return JSON.parse(execFileSync("python3", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })) as RefResult;
}

function hasPython(): boolean {
  try {
    execFileSync("python3", ["-c", "import sys"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const corpus = [
  ...readdirSync(join(packageRoot, "assets"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(packageRoot, "assets", name)),
  ...readdirSync(join(packageRoot, "test-fixtures", "upstream"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(packageRoot, "test-fixtures", "upstream", name)),
  ...readdirSync(join(packageRoot, "test-fixtures", "checks"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(packageRoot, "test-fixtures", "checks", name)),
];

const canonicalTs = extractCanonicalController(templateMotion);

describe("self_check：单元行为", () => {
  it("东亚宽度表与 Python unicodedata 的 W/F 判定一致", () => {
    // F/W → true；A/H/Na → false（样例来自 Python 实测）
    const wide = "中文日本語한국어ＡＢＣ！？（あ）ア一㐀뉘가힝￠　，．";
    const narrow = "…→①℡ｦｷｹ2026";
    expect([...wide].every(isWideEastAsian)).toBe(true);
    expect([...narrow].some(isWideEastAsian)).toBe(false);
  });

  it("normalizedController 统一换行并去首尾空白", () => {
    expect(normalizedController("  a\r\nb\rc\n")).toBe("a\nb\nc");
  });

  it("提取的规范控制器非空且来自 template-motion", () => {
    expect(canonicalTs.length).toBeGreaterThan(100);
    expect(canonicalTs).toContain("addEventListener");
  });

  it("控制器被篡改时 script 检查报错", () => {
    const html = [
      "<!doctype html><html><body>",
      '<svg viewBox="0 0 10 10" role="img" aria-labelledby="t d"><title id="t">T</title><desc id="d">D</desc></svg>',
      "<script data-diagram-controls=\"\">tampered</script>",
      "</body></html>",
    ].join("\n");
    const errors = verifyDiagramHtml(html, { canonicalController: canonicalTs });
    expect(errors).toContain("script 1 must exactly match the controller in template-motion.html");
  });
});

describe("self_check：语料逐条对拍", () => {
  const run = hasPython() ? it : it.skip;

  for (const offline of [false, true]) {
    run(
      `${corpus.length} 个文件（offline=${offline}）：错误列表逐条一致`,
      () => {
        expect(corpus.length).toBeGreaterThanOrEqual(13);
        const canonicalRef = reference(join(packageRoot, "assets", "template-motion.html"), offline).canonical;
        expect(canonicalRef, "两侧规范控制器一致").toBe(canonicalTs);

        for (const filePath of corpus) {
          const fileName = filePath.split("/").pop() ?? filePath;
          const ref = reference(filePath, offline);
          if (ref.error !== undefined) throw new Error(`参考实现失败：${fileName}: ${ref.error}`);
          const actual = verifyDiagramHtml(readFileSync(filePath, "utf8"), {
            offline,
            canonicalController: canonicalTs,
          });
          expect(actual, `${fileName}（offline=${offline}）`).toEqual(ref.errors);
        }
      },
      600_000,
    );
  }
});

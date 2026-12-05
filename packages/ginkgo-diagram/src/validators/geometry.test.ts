import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkGeometry, g, pathSegments, unescapeHtml } from "./geometry";

/**
 * parity 测试：TS 移植版 vs 上游 Python 参考实现。
 *
 * 上游 `scripts/verify_geometry.py` 在这里**只作为参考实现**参与比对，运行时永不调用。
 * 没有 python3 时整组跳过（CI 的 runner 上都应装上，用 `SETUP_PYTHON=1` 之类的 guard 亦可）。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(packageRoot, "scripts", "verify_geometry.py");
const fixtureDir = join(packageRoot, "test-fixtures", "geometry");
const assetDir = join(packageRoot, "assets");

function pythonFindings(filePath: string): string[] {
  let stdout: string;
  try {
    // 上游脚本有 finding 时退出码为 1，因此忽略退出码只取 stdout。
    stdout = execFileSync("python3", [scriptPath, filePath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; code?: string };
    if (failure.code === "ENOENT") throw new Error("python3 不可用");
    if (typeof failure.stdout !== "string") throw error;
    stdout = failure.stdout;
  }
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("Summary:"));
}

function hasPython(): boolean {
  try {
    execFileSync("python3", ["-c", "import sys"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** 已移植的两个检查族，用文案特征识别；其余族出现在 fixture 里就说明用例漂移了。 */
const PORTED_FAMILY =
  /(runs through .* reads as attached to)|(overlap by .* which leaves a .*px gap)|(sticks .* out of the .* edge of .* which group it belongs to)/;

const pythonAvailable = hasPython();
const describeIfPython = pythonAvailable ? describe : describe.skip;

describe("geometry 校验器：Python 参考实现对拍", () => {
  it("报错文案的 %g 格式化与 Python 一致", () => {
    expect([50, 40, 24, 64, 224, 0.5, 1.25, 12, 0].map(g)).toEqual([
      "50",
      "40",
      "24",
      "64",
      "224",
      "0.5",
      "1.25",
      "12",
      "0",
    ]);
  });

  it("迷你路径解析与 HTML 实体还原", () => {
    expect(pathSegments("M0 0 L10 0 L10 10Z")).toEqual([
      ["line", 0, 0, 10, 0],
      ["line", 10, 0, 10, 10],
      ["line", 10, 10, 0, 0],
    ]);
    expect(pathSegments("M0,0 H 40 V 40")).toEqual([
      ["line", 0, 0, 40, 0],
      ["line", 40, 0, 40, 40],
    ]);
    expect(unescapeHtml("A &amp; B &lt;C&gt;")).toBe("A & B <C>");
  });
});

describeIfPython("geometry 校验器：fixtures 逐字对拍", () => {
  const fixtures = readdirSync(fixtureDir).filter((name) => name.endsWith(".html"));

  it("fixture 目录非空", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
  });

  for (const name of fixtures) {
    it(`${name} 与 Python 输出逐条一致`, () => {
      const filePath = join(fixtureDir, name);
      const expected = pythonFindings(filePath);
      const actual = checkGeometry(readFileSync(filePath, "utf8"), basename(name));
      expect(actual).toEqual(expected);
    });
  }

  it("每个 fixture 只触发已移植的检查族（防止用例漂移）", () => {
    for (const name of fixtures) {
      for (const finding of pythonFindings(join(fixtureDir, name))) {
        expect(PORTED_FAMILY.test(finding), `${name}: ${finding}`).toBe(true);
      }
    }
  });

  it("随包模板在移植版下同样 0 缺陷", () => {
    const templates = readdirSync(assetDir).filter((name) => name.endsWith(".html"));
    expect(templates.length).toBeGreaterThan(0);
    for (const name of templates) {
      const filePath = join(assetDir, name);
      expect(checkGeometry(readFileSync(filePath, "utf8"), basename(name))).toEqual(pythonFindings(filePath));
    }
  });
});

/**
 * 真实上游图（gallery 示例，含 defs/marker/curve/translate 与上百个元素）：
 * 两边都必须是 0 缺陷——这组防的是移植版的**假阳性**，
 * 上面 fixtures/fuzz 那两组防的是**假阴性**。
 */
describeIfPython("geometry 校验器：真实上游图无假阳性", () => {
  const upstreamDir = join(packageRoot, "test-fixtures", "upstream");
  const upstreamFiles = readdirSync(upstreamDir).filter((name) => name.endsWith(".html"));

  it("上游示例样本非空", () => {
    expect(upstreamFiles.length).toBeGreaterThanOrEqual(5);
  });

  for (const name of upstreamFiles) {
    it(`${name} 与 Python 同为 0 缺陷`, () => {
      const filePath = join(upstreamDir, name);
      const expected = pythonFindings(filePath);
      const actual = checkGeometry(readFileSync(filePath, "utf8"), basename(name));
      expect(actual).toEqual(expected);
      expect(actual).toEqual([]);
    });
  }
});

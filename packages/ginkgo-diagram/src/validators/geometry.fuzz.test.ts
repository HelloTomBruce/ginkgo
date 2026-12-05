import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkGeometry } from "./geometry";

/**
 * 随机差分测试：TS 移植版 vs Python 参考实现，同一批随机布局逐条比对。
 *
 * 生成器只构造两个已移植检查族的输入（节点重叠 / 连接线穿框），
 * 并刻意规避未移植族（贴边走线、端点贴角、端口拥挤、叠画、标签遮罩），
 * 这样任何差异都必然是移植 bug，而不是覆盖范围差异。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(packageRoot, "scripts", "verify_geometry.py");

/** 确定性 PRNG，保证失败可复现 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rand: () => number, min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));

function wrap(body: string, label: string): string {
  return `<!doctype html>
<html lang="en">
  <body>
    <svg viewBox="0 0 800 600" role="img" aria-label="${label}">
${body}
    </svg>
  </body>
</html>
`;
}

const rect = (x: number, y: number, w: number, h: number): string =>
  `      <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff" stroke="#1b2421" stroke-width="1" />`;

/** 只含节点：只会触发 `overlaps()` */
function overlapCase(rand: () => number): string {
  const parts: string[] = [];
  const count = int(rand, 2, 4);
  for (let i = 0; i < count; i += 1) {
    // 宽高都远离 MASK 区间（20-200 x 8-14），避免触发未移植的标签遮罩检查
    parts.push(rect(int(rand, 40, 600), int(rand, 40, 460), int(rand, 60, 220), int(rand, 40, 160)));
  }
  return wrap(parts.join("\n"), `random overlap ${count}`);
}

/** 一条横向箭头 + 中间一个被穿越的节点：只会触发 `crossings()`（横向分支） */
function crossingCase(rand: () => number): string {
  const y = int(rand, 120, 420);
  const cx = int(rand, 200, 380);
  const jitter = int(rand, -20, 20);
  const cTop = y - 40 + jitter;
  const parts = [
    rect(40, y - 40, 120, 80),
    rect(560, y - 40, 120, 80),
    rect(cx, cTop, 140, 80),
    `      <line x1="160" y1="${y}" x2="560" y2="${y}" stroke="#1b2421" stroke-width="1" marker-end="url(#arrow)" />`,
  ];
  return wrap(parts.join("\n"), `random crossing at y=${y}`);
}

function pythonFindingsByFile(paths: string[]): Map<string, string[]> {
  let stdout: string;
  try {
    stdout = execFileSync("python3", [scriptPath, ...paths], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    const failure = error as { stdout?: string };
    if (typeof failure.stdout !== "string") throw error;
    stdout = failure.stdout;
  }
  const grouped = new Map<string, string[]>();
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Summary:")) continue;
    const match = /^([^:]+\.html:\d+: )([\s\S]*)$/.exec(trimmed);
    if (!match) throw new Error(`无法解析 Python 输出行：${trimmed}`);
    const file = match[1].split(":")[0];
    const bucket = grouped.get(file) ?? [];
    bucket.push(trimmed);
    grouped.set(file, bucket);
  }
  return grouped;
}

function hasPython(): boolean {
  try {
    execFileSync("python3", ["-c", "import sys"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("geometry 校验器：随机差分测试", () => {
  const run = hasPython() ? it : it.skip;

  run(
    "80 组随机布局：TS 与 Python 报错集合逐条一致",
    () => {
      const rand = mulberry32(20261204);
      const dir = mkdtempSync(join(tmpdir(), "ginkgo-diagram-parity-"));
      try {
        const cases: { name: string; source: string }[] = [];
        for (let i = 0; i < 40; i += 1) {
          const name = `overlap-${String(i).padStart(2, "0")}.html`;
          const source = overlapCase(rand);
          writeFileSync(join(dir, name), source, "utf8");
          cases.push({ name, source });
        }
        for (let i = 0; i < 40; i += 1) {
          const name = `crossing-${String(i).padStart(2, "0")}.html`;
          const source = crossingCase(rand);
          writeFileSync(join(dir, name), source, "utf8");
          cases.push({ name, source });
        }

        const expected = pythonFindingsByFile(cases.map((entry) => join(dir, entry.name)));

        let totalFindings = 0;
        for (const { name, source } of cases) {
          const actual = checkGeometry(source, name);
          totalFindings += actual.length;
          expect(actual, `差异出现在 ${name}`).toEqual(expected.get(name) ?? []);
        }
        // 随机布局必须真的触发报错，否则这组测试是空转
        expect(totalFindings).toBeGreaterThan(40);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

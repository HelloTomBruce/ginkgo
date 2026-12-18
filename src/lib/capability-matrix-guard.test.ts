import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { CAPABILITY_CATALOG } from "@ginkgolab/app-sdk";
import { renderCapabilityMatrix } from "../../packages/ginkgo-cli/lib/capability-matrix.mjs";

/**
 * 接入指南能力速查矩阵同步守卫（docs/cli-create-app-plan.md §4.3 投影三）。
 *
 * 两份指南（中/英）的 CAPABILITY-MATRIX 标记区必须与 CAPABILITY_CATALOG 的
 * 重渲染结果**逐字符一致**——契约加了接缝而指南未更新、或有人手改生成区，
 * CI 直接失败。漂移修法：用 renderer 重新生成标记区内容
 * （packages/ginkgo-cli/lib/capability-matrix.mjs 是唯一渲染实现）。
 */

const GUIDES = [
  path.resolve(__dirname, "../../docs/app-integration-guide.md"),
  path.resolve(__dirname, "../../docs/en/app-integration-guide.md"),
];

const START = "<!-- CAPABILITY-MATRIX:START";
const END = "<!-- CAPABILITY-MATRIX:END -->";

describe("接入指南能力速查矩阵与 CAPABILITY_CATALOG 同步", () => {
  const expected = renderCapabilityMatrix(CAPABILITY_CATALOG);
  expect(expected.length, "renderer 输出不可为空").toBeGreaterThan(0);

  it.each(GUIDES)("%s 标记区与 catalog 重渲染一致", async (guidePath) => {
    const doc = await fs.readFile(guidePath, "utf-8");
    const starts = doc.split(START).length - 1;
    const ends = doc.split(END).length - 1;
    expect(starts, `${guidePath} 应恰好含一个 START 标记`).toBe(1);
    expect(ends, `${guidePath} 应恰好含一个 END 标记`).toBe(1);

    const begin = doc.indexOf(START);
    const finish = doc.indexOf(END);
    expect(finish, "END 必须在 START 之后").toBeGreaterThan(begin);
    // 按行边界提取：跳过 START 标记行（含中文后缀），止于 END 标记行之前
    const startLineEnd = doc.indexOf("\n", begin);
    const endLineStart = doc.lastIndexOf("\n", finish);
    const section = doc.slice(startLineEnd + 1, endLineStart);
    const actual = section
      .split("\n")
      .filter((line) => line.trim() !== "")
      .join("\n");

    expect(
      actual,
      `${guidePath} 的能力速查矩阵与 CAPABILITY_CATALOG 漂移——` +
        `请用 packages/ginkgo-cli/lib/capability-matrix.mjs 的 renderCapabilityMatrix ` +
        `重新生成标记区内容（勿手改）`
    ).toBe(expected);
  });

  it("renderer 输出覆盖全部条目（85 行数据 + 表头）", () => {
    const lines = expected.split("\n");
    // 表头 2 行 + 每条目 1 行
    expect(lines).toHaveLength(CAPABILITY_CATALOG.length + 2);
  });
});

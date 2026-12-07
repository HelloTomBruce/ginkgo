import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DOC_ROW_ORDER,
  LAYOUT_CONTRACT_BEGIN,
  LAYOUT_CONTRACT_END,
  buildLayoutContractSection,
  applyLayoutContractSection,
} from "./docsContract";
import { SLIDE_LAYOUTS } from "./pptSpec";
import { CHART_LAYOUT_TYPES, CHART_TABLE_ROW_LIMIT, HEATMAP_COL_LIMIT } from "./chartSpec";

const readme = readFileSync(path.join(import.meta.dirname, "..", "README.md"), "utf-8");

function readmeContractBlock(): string {
  const begin = readme.indexOf(LAYOUT_CONTRACT_BEGIN);
  const end = readme.indexOf(LAYOUT_CONTRACT_END);
  expect(begin, "README 缺少 BEGIN 标记").toBeGreaterThanOrEqual(0);
  expect(end, "README 缺少 END 标记").toBeGreaterThan(begin);
  return readme
    .slice(begin + LAYOUT_CONTRACT_BEGIN.length, end)
    .replace(/^\n/, "")
    .replace(/\n$/, "");
}

describe("docsContract 布局契约单一事实源", () => {
  it("README 契约区块与常量派生内容逐字一致（防漂移门禁）", () => {
    expect(readmeContractBlock()).toBe(buildLayoutContractSection());
  });

  it("apply 重写幂等：生成后再次应用内容不变", () => {
    const once = applyLayoutContractSection(readme);
    expect(applyLayoutContractSection(once)).toBe(once);
  });

  it("DOC_ROW_ORDER 与 SLIDE_LAYOUTS 互为排列（新布局漏登记即红）", () => {
    expect([...DOC_ROW_ORDER].sort()).toEqual([...SLIDE_LAYOUTS].sort());
  });

  it("chart 行的 type 清单/行列预算从常量派生（防手抄漂移的历史事故回归锁）", () => {
    const section = buildLayoutContractSection();
    expect(section).toContain(`chart{type: ${CHART_LAYOUT_TYPES.join("/")}}`);
    expect(section).toContain(`行 ≤${CHART_TABLE_ROW_LIMIT}、列 ≤${HEATMAP_COL_LIMIT}`);
    expect(section).toContain(`（${SLIDE_LAYOUTS.length} 种`);
  });

  it("缺失标记对时 apply 明确报错（不静默改写全文）", () => {
    expect(() => applyLayoutContractSection("没有标记的文档")).toThrow("缺少 layout-contract 标记对");
  });
});

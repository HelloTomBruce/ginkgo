#!/usr/bin/env node
/**
 * gen-docs：重写 app-ppt README 的布局契约区块（BEGIN/END 标记之间）。
 * 内容唯一来源 = src/docsContract.ts（SLIDE_LAYOUTS / CHART_LAYOUT_TYPES /
 * 行列预算常量派生）。防漂移门禁 = src/docsContract.test.ts（不一致即测试红）。
 *
 * 运行：pnpm --filter @ginkgolab/app-ppt gen:docs
 * （node 22.12+ --experimental-strip-types；engines 已约束）
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  applyLayoutContractSection,
  LAYOUT_CONTRACT_BEGIN,
  LAYOUT_CONTRACT_END,
  buildLayoutContractSection,
} from "../src/docsContract.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const readmePath = path.join(here, "..", "README.md");

const before = readFileSync(readmePath, "utf-8");
if (!before.includes(LAYOUT_CONTRACT_BEGIN) || !before.includes(LAYOUT_CONTRACT_END)) {
  console.error(
    `README 缺少标记对：\n  ${LAYOUT_CONTRACT_BEGIN}\n  ${LAYOUT_CONTRACT_END}\n请先在 README 中手工补上标记对再运行本脚本。`
  );
  process.exit(1);
}

const after = applyLayoutContractSection(before);
if (after === before) {
  console.log("README 布局契约区块已与常量同步，无需更新。");
} else {
  writeFileSync(readmePath, after, "utf-8");
  console.log("README 布局契约区块已重写（源自 pptSpec/chartSpec 常量）。");
}
console.log(`当前区块内容预览首行：${buildLayoutContractSection().split("\n")[0]}`);

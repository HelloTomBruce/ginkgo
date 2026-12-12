import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 界面文案守卫：禁止在宿主组件里写裸中文（docs/i18n-plan.md §7）。
 *
 * 背景：P0 五个面迁移完成后，中文必须只剩在词条表（src/i18n/zh-CN.ts）里。
 * 没有这道锁，新代码会沿「照着旁边写」的惯性继续内联中文，三个月后词条表就
 * 只能代表历史而不再是事实来源。
 *
 * 判定规则（行级启发式，宁可少报不漏报告错）：
 * 1. 扫描 src/components/**\/*.tsx（排除测试文件）；
 * 2. 跳过纯注释行（`//` / `*` / `/*` / `{/*`）—— 注释保持中文是既定约定；
 * 3. 跳过 console.* 诊断行 —— 开发日志不进 UI，本地化无收益；
 * 4. 跳过 ALLOWED_EXACT 里显式登记的行（每一条都要写明理由）。
 *
 * 失败时输出「文件:行号 + 原文」，修复方式是把文案搬进词条表并改用 t()。
 *
 * **范围（重要）**：只扫 src/components 下的 .tsx 文件。hook 层的用户可见文案（如
 * `src/hooks/useDashboardActions.ts` 的 40 条 `toast("…")`）**不在本守卫内**，英文界面
 * 下仍是中文——那是 P1 欠账（docs/i18n-plan.md §7.3）。本用例通过 ≠ 全站双语。
 */

const COMPONENTS_DIR = path.resolve(__dirname, "../components");

/** 显式豁免：整行包含该子串时跳过（每条都必须给出理由） */
const ALLOWED_EXACT: { contains: string; reason: string }[] = [
  {
    contains: 'setFormName("自定义网关")',
    // 写进 Provider 配置的持久化默认数据（非界面文案）：词条化会让存量数据的
    // 语言随点击时的界面语言漂移，故保留中文常量。
    reason: "持久化默认数据，非界面文案（Provider 表单初值）",
  },
];

const CJK = /[\u4e00-\u9fa5]/;

/** 纯注释行 */
function isCommentLine(trimmed: string): boolean {
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("{/*")
  );
}

/** 诊断日志行（console.*）：不进 UI */
function isDiagnosticLine(line: string): boolean {
  return /console\.(error|warn|info|log|debug|trace)\s*\(/.test(line);
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test.")) {
      files.push(full);
    }
  }
  return files;
}

describe("界面文案守卫：宿主组件不得内联中文", () => {
  it("src/components/**/*.tsx 的用户可见中文已全部搬进词条表", async () => {
    const files = await collectFiles(COMPONENTS_DIR);
    expect(files.length, "未扫描到组件文件——守卫路径失配").toBeGreaterThan(20);

    const offenders: string[] = [];

    for (const file of files) {
      const rel = path.relative(process.cwd(), file);
      const content = await fs.readFile(file, "utf8");
      const lines = content.split("\n");

      // 块注释状态机：{/* … */} 与 /* … */ 可以跨行，续行既不以 * 也不以 // 开头
      let inBlockComment = false;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        if (inBlockComment) {
          if (line.includes("*/")) inBlockComment = false;
          continue;
        }
        if (trimmed.startsWith("{/*") || trimmed.startsWith("/*")) {
          if (!line.includes("*/")) inBlockComment = true;
          continue;
        }
        // 去掉行尾注释再判定：`return; // 说明` 这类代码行尾的注释同样不算文案
        const codeOnly = line.replace(/\/\/.*$/, "");
        if (!CJK.test(codeOnly)) continue;
        if (isCommentLine(trimmed)) continue;
        if (isDiagnosticLine(line)) continue;
        if (ALLOWED_EXACT.some((allow) => line.includes(allow.contains))) continue;

        offenders.push(`${rel}:${i + 1}  ${trimmed}`);
      }
    }

    expect(
      offenders,
      [
        "宿主组件里出现了裸中文——界面文案必须进 src/i18n/zh-CN.ts 并用 t() 取用。",
        "若确属注释/诊断日志/持久化数据，请在 src/lib/i18n-guard.test.ts 的 ALLOWED_EXACT 登记并写明理由。",
        "",
        ...offenders,
      ].join("\n")
    ).toEqual([]);
  });
});

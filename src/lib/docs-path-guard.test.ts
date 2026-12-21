import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 文档路径存在性守卫（docs/architecture-debt-remediation-plan.md §5.2）。
 *
 * 背景：根文档守卫只拦「已迁出 workspace 的 @ginkgolab 包引用」，拦不住
 * 「指向不存在文件/目录的具体路径」——README 的 methodology、docs/guide/architecture.md
 * 的 packages/apps/app-ppt 行即漏网实例。本守卫补第二条规则：
 *
 *   README / AGENTS / 核心 docs 中出现的**具体** packages/ src/ 路径必须真实存在。
 *
 * 泛指/通配（含 `*`、`${...}` 模板、`|` 复合写法）不参与断言；scripts/、config/、
 * docs/ 等其他前缀不在本守卫范围（根 package.json 引用守卫已覆盖包名维度）。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");

/** 扫描对象：新人与 agent 建立心智的第一入口（en 镜像与 docs 其余篇目暂不扫，按需扩） */
const SCAN_TARGETS = [
  "README.md",
  "AGENTS.md",
  "docs/guide/architecture.md",
  "docs/guide/getting-started.md",
  "docs/guide/principles.md",
  "docs/guide/environment-variables.md",
  "docs/guide/quality-checklist.md",
  "docs/architecture-map.md",
  "docs/architecture-debt-remediation-plan.md",
  "docs/iteration-plan-v0.5.md",
];

/**
 * 抽取具体路径引用：至少两段（如 packages/ginkgo-cli、src/lib/apps）。
 * 左边界 lookbehind：`packages/x/src/y` 中的内层 `src/y` 不是独立引用。
 * 负向提及行（「不再保留/已删除/残留/漏网」等否定语境）跳过——提及一个
 * 已删除的路径 ≠ 肯定它存在。
 */
const PATH_REF_PATTERN =
  /(?<![A-Za-z0-9_@.\-/])(?:packages|src)\/[A-Za-z0-9_@.\-]+(?:\/[A-Za-z0-9_@.\-]+)+/g;
const NEGATIVE_MENTION = /(不再保留|不保留|已删除|已移除|已迁出|不存在|残留|残影|漏网|前车之鉴|过期)/;

describe("文档路径存在性守卫", () => {
  it("核心文档中的具体 packages/ src/ 路径必须真实存在", async () => {
    const offenders: string[] = [];
    // ref → 首次出现位置（同一引用多文档重复出现只报一次）
    const checked = new Map<string, string>();

    for (const target of SCAN_TARGETS) {
      const full = path.join(REPO_ROOT, target);
      let content: string;
      try {
        content = await fs.readFile(full, "utf-8");
      } catch {
        offenders.push(`${target}  本身不存在（守卫扫描清单过期）`);
        continue;
      }
      const lines = content.split("\n");
      lines.forEach((line, index) => {
        if (NEGATIVE_MENTION.test(line)) return; // 否定语境：提及 ≠ 肯定存在
        for (const m of line.matchAll(PATH_REF_PATTERN)) {
          const raw = m[0];
          if (/[*${|]/.test(raw)) continue; // 通配/泛指/复合写法不参与断言
          const ref = raw.replace(/[）)。，；、'"`]+$/, "");
          if (ref && !checked.has(ref)) checked.set(ref, `${target}:${index + 1}`);
        }
      });
    }

    for (const [ref, where] of checked) {
      try {
        await fs.stat(path.join(REPO_ROOT, ref));
      } catch {
        offenders.push(`${where}  ${ref}  （路径不存在——外仓迁移残留或过期引用）`);
      }
    }

    expect(
      offenders.sort(),
      [
        "核心文档出现指向不存在路径的引用——文档回潮/迁移残留会让新人与 agent",
        "建立错误心智（methodology、packages/apps/app-ppt 即前车之鉴）。",
        "删除引用、改为泛指（含 * 通配）或修正路径。",
        ...offenders.sort(),
      ].join("\n")
    ).toEqual([]);
  });
});

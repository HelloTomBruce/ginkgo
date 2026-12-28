import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { GUARDS, GUARD_NAME_EXCEPTIONS } from "./guards-manifest";

/**
 * 守卫清单元守卫（docs/architecture-debt-remediation-plan.md §5.1）。
 * 正向：GUARDS 每条登记的文件必须真实存在且是测试文件（含 describe()）；
 * 反向：src/lib 与各包 src 下文件名含 guard/boundary 的测试文件必须登记进
 * GUARDS 或显式列入 GUARD_NAME_EXCEPTIONS（功能性同名豁免）——
 * 新守卫不登记 = 本测试红，清单不会腐化。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");

async function walkTestFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      out.push(...(await walkTestFiles(full)));
    } else if (entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("守卫清单元守卫", () => {
  it("GUARDS 每条登记的文件真实存在且是测试文件", async () => {
    const problems: string[] = [];
    for (const guard of GUARDS) {
      const full = path.join(REPO_ROOT, guard.file);
      let content: string;
      try {
        content = await fs.readFile(full, "utf-8");
      } catch {
        problems.push(`${guard.file}  不存在（清单过期，删除条目或恢复文件）`);
        continue;
      }
      if (!content.includes("describe(")) {
        problems.push(`${guard.file}  不含 describe(（不是守卫测试文件）`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("反向网：guard/boundary 同名测试必须登记（GUARDS 或显式豁免）", async () => {
    const scanDirs = [
      path.join(REPO_ROOT, "src/lib"),
      path.join(REPO_ROOT, "packages/ginkgo-llm/src"),
      path.join(REPO_ROOT, "packages/ginkgo-components/src"),
      path.join(REPO_ROOT, "packages/ginkgo-harness-core/src"),
    ];
    const listed = new Set(GUARDS.map((g) => g.file));
    const unregistered: string[] = [];

    for (const dir of scanDirs) {
      for (const full of await walkTestFiles(dir)) {
        const rel = path.relative(REPO_ROOT, full);
        const base = path.basename(full);
        if (!/guard|boundary/i.test(base)) continue;
        if (listed.has(rel) || GUARD_NAME_EXCEPTIONS.has(rel)) continue;
        unregistered.push(rel);
      }
    }

    expect(
      unregistered,
      [
        "以下 guard/boundary 同名测试未登记进 guards-manifest.ts：",
        "架构/契约守卫 → GUARDS 加条目（含 title/protects/layer）；",
        "功能性同名测试（如 harness guardrails 单测）→ GUARD_NAME_EXCEPTIONS 豁免。",
        ...unregistered,
      ].join("\n")
    ).toEqual([]);
  });

  // ===== C9 升级（research 清单）：断言弱化机械检测 =====

  it("registered 守卫文件禁用 skip/todo（跳过的守卫 = 没有守卫，弱化即红）", async () => {
    const skipPatterns = [/\.skip\(/, /\.todo\(/, /\bxit\(/];
    const offenders: string[] = [];
    for (const g of GUARDS) {
      const text = await fs.readFile(path.join(REPO_ROOT, g.file), "utf-8");
      for (const p of skipPatterns) {
        if (p.test(text)) offenders.push(`${g.file} 命中 ${p}`);
      }
    }
    expect(offenders, `守卫测试存在 skip/todo（弱化断言即失去守卫意义）：\n${offenders.join("\n")}`).toEqual([]);
  });

  it("registered 守卫文件必须含断言（零断言 = describe 空壳，红）", async () => {
    const zeroAssertion: string[] = [];
    for (const g of GUARDS) {
      const text = await fs.readFile(path.join(REPO_ROOT, g.file), "utf-8");
      const assertions = (text.match(/\bexpect\(|\.rejects\.to|\.resolves\.to/g) ?? []).length;
      if (assertions === 0) zeroAssertion.push(g.file);
    }
    expect(
      zeroAssertion,
      `守卫测试零断言（describe 空壳）：\n${zeroAssertion.join("\n")}`,
    ).toEqual([]);
  });

  it("guards-manifest ↔ architecture-map §10 松同步（登记守卫在地图有身影）", async () => {
    const mapText = await fs.readFile(
      path.join(REPO_ROOT, "docs/architecture-map.md"),
      "utf-8",
    );
    const sectionStart = mapText.indexOf("## 10. 架构守卫清单");
    expect(sectionStart).toBeGreaterThan(-1);
    const section = mapText.slice(sectionStart, mapText.indexOf("## 11.", sectionStart));
    const missing: string[] = [];
    for (const g of GUARDS) {
      // 松同步：文件名去扩展名（如 docs-path-guard）在 §10 文本有身影即认同步
      const token = path.basename(g.file).replace(/\.test\.ts$/, "");
      if (!section.includes(token)) missing.push(token);
    }
    expect(
      missing,
      `以下守卫未在 architecture-map §10 出现（文档与守卫清单脱同步）：\n${missing.join("\n")}`,
    ).toEqual([]);
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * 内核边界机械化守卫（K3/K4，docs/architecture-debt-remediation-plan.md §4）。
 *
 * K1/K2（依赖方向）由 eslint.config.mjs 的 no-restricted-imports overrides 承载
 * （AST 级，当前 warn 档）；本文件承载两条 eslint 覆盖不了的规则：
 *
 * - **K3 状态归属**：`ginkgo-llm/src` 禁止出现 `globalThis`——llm 是单请求轮次编排层，
 *   任何跨请求状态（模块级单例/热重载缓存）都是 harness-core 的职责（放置判据见
 *   两包 README）。llm 曾以 globalThis 单例形态出现回归风险，此规则把「判据」变
 *   「红线」。豁免：`src/testing/`（测试桩）与 `*.test.ts`。
 * - **K4 元守卫**：eslint K 覆盖表必须覆盖全部边界作用域包，且新增 ginkgo-* 包
 *   必须显式归类（进 K 作用域或进豁免表）——防止「新包忘了被边界规则覆盖」。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");
const LLM_SRC = path.join(REPO_ROOT, "packages/ginkgo-llm/src");
const ESLINT_CONFIG = path.join(REPO_ROOT, "eslint.config.mjs");

/** K1 作用域（内核双包）与 K2 作用域（能力包，互斥集）——与 eslint.config.mjs 的 BOUNDARY_CAPABILITY_PKGS 对齐 */
const K1_SCOPE_PKGS = ["ginkgo-harness-core", "ginkgo-llm"];
const K2_SCOPE_PKGS = [
  "ginkgo-sandbox",
  "ginkgo-browser",
  "ginkgo-web",
  "ginkgo-datasources",
  "ginkgo-components",
  "ginkgo-diagram",
];

/**
 * K4 豁免表：不进 K 作用域的 workspace ginkgo-* 包，新增包落在这里 = 显式豁免
 * （评审可见）；落在 K 作用域 = 受方向约束。两个清单之外的包让本测试红。
 * - ginkgo-app-sdk / ginkgo-models / ginkgo-chart-spec：契约/元数据包（人人可用，
 *   无方向约束意义；components→chart-spec、harness-core→models 均为合法消费）
 * - ginkgo-cli / ginkgo-app-build：分发与构建工具链（消费方，非分层成员）
 * - ginkgo-app-kit：L2 聚合位（S1）——K2 白名单单向：kit → 能力包合法；
 *   kit 自身仍受 eslint kitBoundary 约束（禁 llm/cli/宿主/应用包）
 */
const K4_EXEMPT_PKGS = [
  "ginkgo-app-sdk",
  "ginkgo-models",
  "ginkgo-chart-spec",
  "ginkgo-cli",
  "ginkgo-app-build",
  "ginkgo-app-kit",
];

async function walkTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "testing") continue; // K3 豁免：测试桩
      out.push(...(await walkTsFiles(full)));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("内核边界机械化（K3/K4）", () => {
  it("K3 状态归属：ginkgo-llm/src 不得出现 globalThis（跨请求状态归 harness-core）", async () => {
    const files = await walkTsFiles(LLM_SRC);
    expect(files.length, "llm/src 应存在可扫描文件（目录结构漂移？）").toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of files) {
      const lines = (await fs.readFile(file, "utf-8")).split("\n");
      lines.forEach((line, index) => {
        if (/globalThis/.test(line)) {
          offenders.push(
            `${path.relative(REPO_ROOT, file)}:${index + 1}  ${line.trim().slice(0, 90)}`
          );
        }
      });
    }

    expect(
      offenders,
      [
        "llm 单请求层出现 globalThis——跨请求状态（单例/缓存/热重载挂载）属于 harness-core",
        "的职责（放置判据见两包 README「代码放置判据」）。若确属测试桩，移入 src/testing/。",
        ...offenders,
      ].join("\n")
    ).toEqual([]);
  });

  it("K4 元守卫：eslint K 覆盖表必须覆盖全部边界作用域包", async () => {
    const config = await fs.readFile(ESLINT_CONFIG, "utf-8");

    // 覆盖形态二选一：逐包字面量 glob（K1 内核双包）或生成模板
    // `packages/ginkgo-${pkg}/**`（K2 能力包经 BOUNDARY_CAPABILITY_PKGS.map 展开）。
    // 包→作用域集的成员关系由下一条分类断言兜底，两条合起来即无逃逸面。
    const hasCoverage = (pkg: string) =>
      config.includes(`packages/${pkg}/**`) ||
      config.includes("`packages/ginkgo-${pkg}/**");

    const uncovered = [...K1_SCOPE_PKGS, ...K2_SCOPE_PKGS].filter(
      (pkg) => !hasCoverage(pkg)
    );
    expect(
      uncovered,
      "以下边界作用域包在 eslint.config.mjs 缺少 K 覆盖条目（no-restricted-imports files glob）——" +
        "新包接入边界规则或补覆盖，禁止静默逃逸"
    ).toEqual([]);
  });

  it("K4 元守卫：workspace 新增 ginkgo-* 包必须显式归类（K 作用域或豁免表）", async () => {
    const packagesDir = path.join(REPO_ROOT, "packages");
    const workspacePkgs = (await fs.readdir(packagesDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name.startsWith("ginkgo-"))
      .map((e) => e.name);

    const classified = new Set([...K1_SCOPE_PKGS, ...K2_SCOPE_PKGS, ...K4_EXEMPT_PKGS]);
    const unclassified = workspacePkgs.filter((pkg) => !classified.has(pkg));

    expect(
      unclassified,
      [
        "以下新增 ginkgo-* 包未归类：请加入 kernel-boundary.test.ts 的 K1/K2 作用域清单",
        "（受方向约束）或 K4_EXEMPT_PKGS 豁免表（含理由注释）——禁止静默逃逸边界规则。",
        ...unclassified,
      ].join("\n")
    ).toEqual([]);
  });
});

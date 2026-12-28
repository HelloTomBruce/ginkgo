import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyBundledConsistency } from "./app-verify.mjs";

/** C5 回归：bundledDeps ↔ 产物外部 import 一致性扫描（自写 tsup 绕过预设的检查面） */
describe("verifyBundledConsistency（bundledDeps ↔ 产物一致性）", () => {
  async function makeApp(files, bundled, permissions = []) {
    const appDir = await fs.mkdtemp(path.join(os.tmpdir(), "c5-neg-"));
    await fs.mkdir(path.join(appDir, "dist"), { recursive: true });
    const manifest = {
      id: "probe",
      package: "@probe/app",
      version: "1.0.0",
      bundledDeps: bundled,
      permissions,
    };
    await fs.writeFile(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "@probe/app", version: "1.0.0", dependencies: {} }),
    );
    await fs.writeFile(
      path.join(appDir, "dist", "install.js"),
      Object.entries(files)
        .map(([name, code]) => code)
        .join("\n"),
    );
    return { appDir, manifest };
  }

  function collect() {
    const issues = [];
    return { issues, error: (code, msg) => issues.push({ code, msg }) };
  }

  it("bundledDeps 声明内联但产物外部 import → deps.bundled 拦截", async () => {
    const { appDir, manifest } = await makeApp(
      { "install.js": 'import "lodash";\nexport const x = 1;' },
      ["lodash"],
    );
    const { issues, error } = collect();
    await verifyBundledConsistency(appDir, manifest, error);
    expect(issues.some((i) => i.code === "deps.bundled" && i.msg.includes("lodash"))).toBe(true);
  });

  it("合法内联（无外部 import）→ 零 issue", async () => {
    const { appDir, manifest } = await makeApp(
      { "install.js": "export const x = 1;" },
      ["lodash"],
    );
    const { issues, error } = collect();
    await verifyBundledConsistency(appDir, manifest, error);
    expect(issues.filter((i) => i.code === "deps.bundled")).toEqual([]);
  });

  it("runtime 供给面 external（react）→ 不报 deps.supply", async () => {
    const { appDir, manifest } = await makeApp(
      { "install.js": 'import "react";\nexport const x = 1;' },
      [],
    );
    const { issues, error } = collect();
    await verifyBundledConsistency(appDir, manifest, error);
    expect(issues.filter((i) => i.code === "deps.supply")).toEqual([]);
  });

  it("非供给面 external 且应用 node_modules 缺失 → deps.supply 拦截", async () => {
    const { appDir, manifest } = await makeApp(
      { "install.js": 'import "some-random-pkg";\nexport const x = 1;' },
      [],
    );
    const { issues, error } = collect();
    await verifyBundledConsistency(appDir, manifest, error);
    expect(issues.some((i) => i.code === "deps.supply" && i.msg.includes("some-random-pkg"))).toBe(true);
  });

  it("无 dist 目录 → 静默跳过（不误报）", async () => {
    const appDir = await fs.mkdtemp(path.join(os.tmpdir(), "c5-nodist-"));
    await fs.writeFile(path.join(appDir, "package.json"), JSON.stringify({ name: "@probe/x" }));
    const { issues, error } = collect();
    await verifyBundledConsistency(appDir, { bundledDeps: [] }, error);
    expect(issues).toEqual([]);
  });
});

// @vitest-environment node
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  materializeTree,
  needsRealFiles,
  provisionDependency,
  resolveRuntimePackageSource,
  upgradeClosureLinks,
} from "./closureProvision";

/**
 * 依赖闭包供给规则的回归（npm 安装兼容性）：
 *
 * npm 仲裁器把 node_modules 里的符号链接当 link 节点，并对它执行 `prepare`
 * （在 --ignore-scripts 之外），还会 chmod bin 目标。所以「带脚本/bin 的依赖必须
 * 是真实文件」这条规则一旦退化，用户第一次 `npm install <app>` 就会在只读分发
 * 目录里跑 dev 构建脚本而整体失败（曾报 `ts-scripts: command not found`）。
 */

let tmpDir: string;

async function writePackage(
  dir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {}
): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify(manifest, null, 2)
  );
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-closure-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("needsRealFiles", () => {
  it("纯库保持符号链接", () => {
    expect(needsRealFiles({})).toBe(false);
    expect(needsRealFiles({ scripts: { test: "vitest run" } })).toBe(false);
    expect(needsRealFiles(null)).toBe(false);
  });

  it("只有生命周期脚本 → 保持符号链接（回归：@openuidev/lang-core 实体化后 zod 解析失败）", () => {
    for (const field of ["preinstall", "install", "postinstall", "prepare"]) {
      // 生命周期脚本不是实体化理由：我们不执行它们，实体化还会把包搬出
      // Next standalone 的 app 目录、导致加载期解析不到兄弟依赖。
      const withScript = { scripts: { [field]: "node build.js" } };
      expect(needsRealFiles(withScript), field).toBe(false);
    }
  });

  it("声明了 bin（字符串/映射/directories.bin）→ 必须真实落地（npm 会 chmod）", () => {
    expect(needsRealFiles({ bin: "./cli.js" })).toBe(true);
    expect(needsRealFiles({ bin: { demo: "./cli.js" } })).toBe(true);
    expect(needsRealFiles({ directories: { bin: "./bin" } })).toBe(true);
    expect(needsRealFiles({ bin: "" })).toBe(false);
    expect(needsRealFiles({ bin: {} })).toBe(false);
  });
});

describe("provisionDependency", () => {
  it("纯库 → 符号链接（离线供给、零重复占用）", async () => {
    const source = path.join(tmpDir, "runtime", "pure-lib");
    await writePackage(source, { name: "pure-lib", version: "1.0.0" }, {
      "index.js": "module.exports = 1",
    });
    const target = path.join(tmpDir, "plugins", "node_modules", "pure-lib");

    expect(await provisionDependency(source, target)).toBe("linked");
    expect((await fs.lstat(target)).isSymbolicLink()).toBe(true);
    expect(await fs.readlink(target)).toBe(source);
  });

  it("带 bin 的 CLI 工具 → 真实文件（内容与内嵌符号链接均保留）", async () => {
    const source = path.join(tmpDir, "runtime", "build-tool");
    await writePackage(
      source,
      {
        name: "build-tool",
        version: "1.0.0",
        bin: { "build-tool": "./bin/cli.js" },
      },
      { "dist/index.js": "export default 1", "bin/cli.js": "#!/usr/bin/env node" }
    );
    await fs.symlink("../dist/index.js", path.join(source, "bin", "entry.js"));
    const target = path.join(tmpDir, "plugins", "node_modules", "build-tool");

    expect(await provisionDependency(source, target)).toBe("materialized");
    expect((await fs.lstat(target)).isSymbolicLink()).toBe(false);
    expect(await fs.readFile(path.join(target, "dist/index.js"), "utf-8")).toBe(
      "export default 1"
    );
    expect((await fs.lstat(path.join(target, "bin", "entry.js"))).isSymbolicLink()).toBe(
      true
    );
    // 只复制，不共享 inode/文件（真实文件才是 npm 安全形态）
    const srcStat = await fs.stat(path.join(source, "dist/index.js"));
    const dstStat = await fs.stat(path.join(target, "dist/index.js"));
    expect(dstStat.mode).toBe(srcStat.mode);
  });

  it("存量符号链接 + 带 bin → 就地升级（删除链接后落地）", async () => {
    const source = path.join(tmpDir, "runtime", "playwright-core");
    await writePackage(
      source,
      { name: "playwright-core", version: "8.4.2", bin: { playwright: "./cli.js" } },
      { "dist/index.js": "export const ok = true", "cli.js": "#!/usr/bin/env node" }
    );
    const target = path.join(tmpDir, "plugins", "node_modules", "playwright-core");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.symlink(source, target, "dir");

    expect(await provisionDependency(source, target)).toBe("materialized");
    expect((await fs.lstat(target)).isSymbolicLink()).toBe(false);
    expect(await fs.readFile(path.join(target, "dist/index.js"), "utf-8")).toBe(
      "export const ok = true"
    );
  });

  it("已在位的真实目录 → 原位保留（kept，不重复拷贝）", async () => {
    const source = path.join(tmpDir, "runtime", "already-real");
    await writePackage(source, { name: "already-real", scripts: { prepare: "x" } }, {
      "index.js": "src",
    });
    const target = path.join(tmpDir, "plugins", "node_modules", "already-real");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, "index.js"), "local");

    expect(await provisionDependency(source, target)).toBe("kept");
    expect(await fs.readFile(path.join(target, "index.js"), "utf-8")).toBe("local");
  });

  it("悬空/指向旧 runtime 的符号链接 → 重建", async () => {
    const source = path.join(tmpDir, "runtime", "lib");
    await writePackage(source, { name: "lib", version: "2.0.0" }, { "index.js": "new" });
    const stale = path.join(tmpDir, "old-runtime", "lib");
    const target = path.join(tmpDir, "plugins", "node_modules", "lib");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.symlink(stale, target, "dir"); // 悬空

    expect(await provisionDependency(source, target)).toBe("linked");
    expect(await fs.readlink(target)).toBe(source);
  });
});

describe("materializeTree", () => {
  it("递归物化目录树，跳过不存在之外无副作用", async () => {
    const source = path.join(tmpDir, "src");
    await writePackage(source, { name: "tree" }, {
      "a.js": "a",
      "nested/deep/b.js": "b",
    });
    const target = path.join(tmpDir, "out");

    await materializeTree(source, target);
    expect(await fs.readFile(path.join(target, "nested", "deep", "b.js"), "utf-8")).toBe(
      "b"
    );
  });
});

describe("upgradeClosureLinks", () => {
  it("只升级带 bin 的符号链接；纯库与仅生命周期脚本的包保持链接", async () => {
    const pluginsDir = path.join(tmpDir, "plugins");
    const runtimeNm = path.join(tmpDir, "runtime", "node_modules");
    await writePackage(
      path.join(runtimeNm, "lang-core"),
      { name: "@openuidev/lang-core", scripts: { postinstall: "node ./postinstall.cjs" } },
      { "dist/index.js": "ok" }
    );
    await writePackage(
      path.join(runtimeNm, "bin-tool"),
      { name: "bin-tool", bin: { tool: "./cli.js" } },
      { "cli.js": "#!/usr/bin/env node" }
    );
    await writePackage(
      path.join(runtimeNm, "pure-lib"),
      { name: "pure-lib", version: "1.0.0" },
      { "index.js": "1" }
    );

    const nm = path.join(pluginsDir, "node_modules");
    await fs.mkdir(nm, { recursive: true });
    for (const name of ["lang-core", "bin-tool", "pure-lib"]) {
      await fs.symlink(path.join(runtimeNm, name), path.join(nm, name), "dir");
    }

    const report = await upgradeClosureLinks([path.join(pluginsDir, "node_modules")], runtimeNm);

    expect(report.scanned).toBe(3);
    expect(report.upgraded.sort()).toEqual(["bin-tool"]);
    expect(report.failed).toEqual([]);
    expect((await fs.lstat(path.join(nm, "lang-core"))).isSymbolicLink()).toBe(true);
    expect((await fs.lstat(path.join(nm, "bin-tool"))).isSymbolicLink()).toBe(false);
    expect((await fs.lstat(path.join(nm, "pure-lib"))).isSymbolicLink()).toBe(true);

    // 幂等：二次运行不再升级
    const again = await upgradeClosureLinks([path.join(pluginsDir, "node_modules")], runtimeNm);
    expect(again.upgraded).toEqual([]);
    expect(again.scanned).toBe(3);
  });

  it("扫描 scoped 包目录（@scope/name）", async () => {
    const pluginsDir = path.join(tmpDir, "plugins");
    const runtimeNm = path.join(tmpDir, "runtime", "node_modules");
    await writePackage(
      path.join(runtimeNm, "@scope", "with-bin"),
      { name: "@scope/with-bin", bin: { tool: "./cli.js" } },
      { "index.js": "x", "cli.js": "#!/usr/bin/env node" }
    );
    const nm = path.join(pluginsDir, "node_modules");
    await fs.mkdir(path.join(nm, "@scope"), { recursive: true });
    await fs.symlink(
      path.join(runtimeNm, "@scope", "with-bin"),
      path.join(nm, "@scope", "with-bin"),
      "dir"
    );

    const report = await upgradeClosureLinks([path.join(pluginsDir, "node_modules")], runtimeNm);
    expect(report.upgraded).toEqual(["@scope/with-bin"]);
    expect(
      (await fs.lstat(path.join(nm, "@scope", "with-bin"))).isSymbolicLink()
    ).toBe(false);
  });

  it("多根扫描：per-app 布局下逐棵树升级（旧扁平根不再是唯一扫描面）", async () => {
    const runtimeNm = path.join(tmpDir, "runtime", "node_modules");
    await writePackage(
      path.join(runtimeNm, "bin-a"),
      { name: "bin-a", bin: { a: "./cli.js" } },
      { "cli.js": "#!/usr/bin/env node" }
    );
    await writePackage(
      path.join(runtimeNm, "bin-b"),
      { name: "bin-b", bin: { b: "./cli.js" } },
      { "cli.js": "#!/usr/bin/env node" }
    );
    const appA = path.join(tmpDir, "plugins", "apps", "_demo_a", "node_modules");
    const appB = path.join(tmpDir, "plugins", "apps", "_demo_b", "node_modules");
    await fs.mkdir(appA, { recursive: true });
    await fs.mkdir(appB, { recursive: true });
    await fs.symlink(path.join(runtimeNm, "bin-a"), path.join(appA, "bin-a"), "dir");
    await fs.symlink(path.join(runtimeNm, "bin-b"), path.join(appB, "bin-b"), "dir");

    const report = await upgradeClosureLinks([appA, appB], runtimeNm);
    expect(report.scanned).toBe(2);
    expect(report.upgraded.sort()).toEqual(["bin-a", "bin-b"]);
    expect((await fs.lstat(path.join(appA, "bin-a"))).isSymbolicLink()).toBe(false);
    expect((await fs.lstat(path.join(appB, "bin-b"))).isSymbolicLink()).toBe(false);
  });
});

describe("resolveRuntimePackageSource", () => {
  it("diagram 走 runtime/packages 镜像，其余包走 hoisted node_modules", async () => {
    const runtimeNm = path.join(tmpDir, "runtime", "node_modules");
    await writePackage(path.join(runtimeNm, "plain"), { name: "plain" });
    await writePackage(
      path.join(tmpDir, "runtime", "packages", "ginkgo-diagram"),
      { name: "@ginkgolab/diagram" }
    );

    expect(resolveRuntimePackageSource("plain", runtimeNm)).toBe(
      path.join(runtimeNm, "plain")
    );
    expect(resolveRuntimePackageSource("@ginkgolab/diagram", runtimeNm)).toBe(
      path.join(tmpDir, "runtime", "packages", "ginkgo-diagram")
    );
    expect(resolveRuntimePackageSource("missing", runtimeNm)).toBeNull();
  });
});

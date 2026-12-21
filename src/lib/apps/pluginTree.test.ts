// @vitest-environment node
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSafeTarballEntries,
  beginAppTreeTransaction,
  buildPackArgs,
  commitStagedPackage,
  disposeStagedAppPackage,
  sweepOrphanPluginArtifacts,
  dropLegacyNpmArtifacts,
  installAppPackage,
  parsePackOutput,
  recordedSpecFor,
  removeAppPackage,
  stageAppPackage,
  writeResolvedIndex,
  selectReachablePackages,
  resolveRuntimeNodeModules,
  provisionContractClosure,
  appNodeModulesDir,
  appPackageDir,
  appRootDir,
  declareAppDependencies,
} from "./pluginTree";

// 全文件用例含真实 npm pack（并行高压下 >5s 属常态）：统一 30s 超时
vi.setConfig({ testTimeout: 30_000 });

/**
 * plugins 树唯一所有者（pluginTree）的回归：
 *
 * 安装语义只有一条路径——npm 取物（`npm pack`）→ 解包 → 原子换入 → 从 runtime
 * 供给依赖闭包 → 声明。npm 不再 reify 这棵树，因此不再有 peer 冲突、lock 里写死
 * 全局路径、link 节点 prepare 之类的连带故障。
 */

const hasTool = (cmd: string, args: string[]): boolean => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const hasNpm = hasTool("npm", ["--version"]);
const hasTar = hasTool("tar", ["--version"]);
const canPack = hasNpm && hasTar;

let tmpDir: string;
let pluginsDir: string;
let runtimeNm: string;

async function writePackage(
  dir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {}
): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ version: "1.0.0", ...manifest }, null, 2)
  );
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}

async function readDependencies(packageName: string): Promise<Record<string, string>> {
  const raw = await fs.readFile(path.join(appRootDir(pluginsDir, packageName), "package.json"), "utf-8");
  return (JSON.parse(raw) as { dependencies?: Record<string, string> }).dependencies ?? {};
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-plugintree-"));
  // 隔离 npm 缓存：安装链路只用 npm 取物，缓存必须可写（CI/沙箱里默认 ~/.npm 可能不可写）
  process.env.npm_config_cache = path.join(tmpDir, "npm-cache");
  pluginsDir = path.join(tmpDir, "plugins");
  runtimeNm = path.join(tmpDir, "runtime", "node_modules");
  // createRequire 锚点：plugins/package.json
  await fs.mkdir(pluginsDir, { recursive: true });
  await fs.writeFile(
    path.join(pluginsDir, "package.json"),
    JSON.stringify({ name: "ginkgo-plugins", private: true, dependencies: {} }, null, 2)
  );

  // 假 runtime 闭包：pure-lib（纯库，链接形态）、with-bin（有 bin，真实文件）、
  // leaf-lib（with-bin 的传递依赖，纯库）、react（白名单纯库）、playwright-core
  // （HEAVY 白名单，带 bin → materialize）
  await writePackage(path.join(runtimeNm, "pure-lib"), { name: "pure-lib" }, {
    "index.js": "module.exports = 'pure'",
  });
  await writePackage(
    path.join(runtimeNm, "with-bin"),
    { name: "with-bin", bin: { tool: "./cli.js" }, dependencies: { "leaf-lib": "^1.0.0" } },
    { "cli.js": "#!/usr/bin/env node\n", "leaf.js": "module.exports = 1" }
  );
  await writePackage(path.join(runtimeNm, "leaf-lib"), { name: "leaf-lib" }, {
    "index.js": "module.exports = 'leaf'",
  });
  await writePackage(path.join(runtimeNm, "react"), { name: "react", version: "19.0.0" }, {
    "index.js": "module.exports = 'react'",
  });
  await writePackage(
    path.join(runtimeNm, "playwright-core"),
    { name: "playwright-core", version: "1.49.0", bin: { playwright: "./cli.js" } },
    { "cli.js": "#!/usr/bin/env node" }
  );
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("parsePackOutput", () => {
  it("解析数组与单对象，容忍输出前后噪声", () => {
    const entry = "{\"name\":\"@x/y\",\"version\":\"1.2.3\",\"filename\":\"x-y-1.2.3.tgz\"}";
    expect(parsePackOutput(`[${entry}]`)[0].name).toBe("@x/y");
    expect(parsePackOutput(entry)[0].version).toBe("1.2.3");
    expect(parsePackOutput(`npm notice something\n[${entry}]`)[0].filename).toBe(
      "x-y-1.2.3.tgz"
    );
  });

  it("空输出 / 非 JSON / 缺字段 → 明确报错（不静默产出半个包）", () => {
    expect(() => parsePackOutput("")).toThrow(/无输出/);
    expect(() => parsePackOutput("npm notice only")).toThrow(/不可解析/);
    expect(() => parsePackOutput('{"version":"1.0.0"}')).toThrow(/缺少 name\/version/);
    expect(() => parsePackOutput('{"name":"a","version":"1.0.0"}')).toThrow(
      /tarball 文件名/
    );
  });
});

describe("assertSafeTarballEntries（路径穿越防线）", () => {
  it("合法的 npm tarball 成员通过", () => {
    expect(() =>
      assertSafeTarballEntries([
        "package/package.json",
        "package/dist/install.js",
        "package/node_modules/x/index.js",
        "package/",
      ])
    ).not.toThrow();
  });

  it("绝对路径 / 盘符 / .. / 根外成员一律拒绝", () => {
    for (const bad of [
      "/etc/passwd",
      "C:/windows/system32/x",
      "package/../../evil.js",
      "../../evil.js",
      "evil/package.json",
      "package/./x/../../../y",
    ]) {
      expect(() => assertSafeTarballEntries([bad]), bad).toThrow(/越界/);
    }
  });
});

describe("recordedSpecFor", () => {
  it("registry 规格记已解析精确版本；本地 tarball 原样记（否则自愈会 E404）", () => {
    expect(recordedSpecFor("@scope/app", "1.2.3")).toBe("1.2.3");
    expect(recordedSpecFor("@scope/app@^1.2.3", "1.2.3")).toBe("1.2.3");
    expect(recordedSpecFor("file:/tmp/app-1.2.3.tgz", "1.2.3")).toBe(
      "file:/tmp/app-1.2.3.tgz"
    );
    expect(recordedSpecFor("/tmp/app-1.2.3.tgz", "1.2.3")).toBe("/tmp/app-1.2.3.tgz");
  });
});

describe("selectReachablePackages（只供给应用真正可达的闭包）", () => {
  // 测试用的最小 lock 形状（真实字段见 resolveDependencyTree 的 NpmLockPackage）
  type LockEntry = {
    version?: string;
    integrity?: string;
    optional?: boolean;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  const lock = (entries: Record<string, LockEntry>) => entries;

  it("平台包（@ginkgolab/*）与其依赖子树一起跳过；其余按可达性收进来", () => {
    const deps = selectReachablePackages(
      lock({
        "node_modules/@test/app": {
          version: "1.0.0",
          dependencies: { "@ginkgolab/components": "^0.2.1", "pptxgenjs": "^4.0.0" },
        },
        // 平台包：已内联，连它拉来的 radix 也不该进闭包
        "node_modules/@ginkgolab/components": {
          version: "0.2.1",
          dependencies: { "@radix-ui/react-dialog": "^1.3.0" },
        },
        "node_modules/@radix-ui/react-dialog": { version: "1.3.4" },
        "node_modules/pptxgenjs": {
          version: "4.0.1",
          dependencies: { "image-size": "^1.2.0" },
        },
        "node_modules/image-size": { version: "1.2.1", integrity: "sha512-x" },
      }),
      "node_modules/@test/app"
    );

    expect(deps.map((d) => d.name).sort()).toEqual(["image-size", "pptxgenjs"]);
    expect(deps.find((d) => d.name === "image-size")?.integrity).toBe("sha512-x");
  });

  it("diagram 例外：保留（资产目录需 runtime 镜像供给）", () => {
    const deps = selectReachablePackages(
      lock({
        "node_modules/@test/app": {
          version: "1.0.0",
          dependencies: { "@ginkgolab/diagram": "^0.2.1" },
        },
        "node_modules/@ginkgolab/diagram": { version: "0.2.1" },
      }),
      "node_modules/@test/app"
    );
    expect(deps.map((d) => d.name)).toEqual(["@ginkgolab/diagram"]);
  });

  it("扁平树：同名包取顶层版本；optional 标记保留；不可达包不装", () => {
    const deps = selectReachablePackages(
      lock({
        "node_modules/@test/app": {
          version: "1.0.0",
          dependencies: { "shared": "^1.0.0", "only-opt": "^1.0.0" },
          optionalDependencies: { "only-opt": "^1.0.0" },
        },
        "node_modules/shared": { version: "1.5.0", integrity: "sha512-top" },
        "node_modules/only-opt": { version: "2.0.0", optional: true },
        "node_modules/unused": { version: "3.0.0" },
        "node_modules/other": { version: "9.9.9" },
      }),
      "node_modules/@test/app"
    );
    const map = Object.fromEntries(deps.map((d) => [d.name, d]));
    expect(map["shared"]?.version).toBe("1.5.0");
    expect(map["only-opt"]?.optional).toBe(true);
    expect(map["unused"]).toBeUndefined();
    expect(map["other"]).toBeUndefined();
  });

  it("嵌套版本冲突：requirer 自己的嵌套条目优先", () => {
    const deps = selectReachablePackages(
      lock({
        "node_modules/@test/app": { version: "1.0.0", dependencies: { "a": "^1.0.0" } },
        "node_modules/a": { version: "1.0.0", dependencies: { "b": "^2.0.0" } },
        "node_modules/b": { version: "1.0.0" },
        "node_modules/a/node_modules/b": { version: "2.0.0", integrity: "sha512-b2" },
      }),
      "node_modules/@test/app"
    );
    // 扁平树：b 只放一份，优先顶层（npm 的多数派选择），但链路必须走通
    expect(deps.find((d) => d.name === "b")).toBeTruthy();
    expect(deps.find((d) => d.name === "a")?.version).toBe("1.0.0");
  });
});

describe("buildPackArgs", () => {
  it("取物参数：json + 独立落地目录（不 reify/不写 lock；不用 prefer-offline）", () => {
    const args = buildPackArgs("@scope/app@^1.2.3", "/tmp/dest");
    expect(args.slice(0, 2)).toEqual(["pack", "@scope/app@^1.2.3"]);
    expect(args).toContain("--json");
    expect(args).toContain("--pack-destination");
    expect(args[args.indexOf("--pack-destination") + 1]).toBe("/tmp/dest");
    // prefer-offline 会用陈旧 packument 对新发布版本假性 notarget（v0.4.0
    // 回归实测）——在线解析才是动态取物的正确语义
    expect(args).not.toContain("--prefer-offline");
    expect(args).not.toContain("install");
  },
    30_000
  );
});

describe("installAppPackage（注入解析器：离线验证供给顺序与回滚）", () => {
  /** 把 fixture 目录打成本地 tarball（离线，不访问 registry） */
  async function packFixture(
    name: string,
    version: string,
    dependencies: Record<string, string> = {},
    optionalDependencies: Record<string, string> = {}
  ): Promise<{ dir: string; tarball: string; integrity: string }> {
    const dir = path.join(tmpDir, `fixture-${name.replace(/[/@]/g, "_")}`);
    await writePackage(dir, { name, version, dependencies, optionalDependencies }, {
      "dist/install.js": "export default {}",
    });
    const dest = path.join(tmpDir, `packed-${name.replace(/[/@]/g, "_")}`);
    await fs.mkdir(dest, { recursive: true });
    const stdout = execFileSync(
      "npm",
      ["pack", dir, "--json", "--pack-destination", dest],
      { encoding: "utf-8", env: { ...process.env, npm_config_cache: path.join(tmpDir, "npm-cache") } }
    );
    const filename = (JSON.parse(stdout)[0] as { filename: string }).filename;
    const tarball = path.join(dest, filename);
    const digest = createHash("sha512").update(await fs.readFile(tarball)).digest("base64");
    return { dir, tarball, integrity: `sha512-${digest}` };
  }

  it.skipIf(!canPack)(
    "记录解析索引（per-app .resolved.json）并可检出/阻断版本漂移",
    async () => {
      const remote = await packFixture("@test/remote-lib", "2.1.0");
      const app = await packFixture("@test/app-index", "1.0.0", {
        "@test/remote-lib": "^2.0.0",
      });
      const tree = async () => [
        { name: "@test/app-index", version: "1.0.0" },
        {
          name: "@test/remote-lib",
          version: "2.1.0",
          integrity: remote.integrity,
          spec: `file:${remote.tarball}`,
        },
      ];

      const first = await installAppPackage({
        pluginsDir,
        spec: app.dir,
        runtimeNm,
        expectedPackageName: "@test/app-index",
        resolveTree: tree,
      });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.installed.treeDrift).toBeUndefined();

      const index = JSON.parse(
        await fs.readFile(path.join(appRootDir(pluginsDir, "@test/app-index"), ".resolved.json"), "utf-8")
      ) as Record<string, { version: string; source: string }>;
      expect(index["@test/remote-lib"]).toMatchObject({
        version: "2.1.0",
        source: "registry",
      });

      // 同一 spec 再装一次：版本不变 → 无漂移（正常情况下）。
      const second = await installAppPackage({
        pluginsDir,
        spec: app.dir,
        runtimeNm,
        expectedPackageName: "@test/app-index",
        resolveTree: tree,
      });
      expect(second.ok).toBe(true);

      // 解析出不同版本 + 冻结模式 → 拒绝执行（且在落地依赖前就失败）
      process.env.GINKGO_APP_INSTALL_FROZEN = "1";
      try {
        const frozen = await installAppPackage({
          pluginsDir,
          spec: app.dir,
          runtimeNm,
          expectedPackageName: "@test/app-index",
          resolveTree: async () => [
            { name: "@test/app-index", version: "1.0.0" },
            { name: "@test/remote-lib", version: "2.2.0", integrity: "sha512-x" },
          ],
        });
        expect(frozen.ok).toBe(false);
        if (!frozen.ok) {
          expect(frozen.code).toBe("resolve_failed");
          expect(frozen.message).toContain("冻结安装拒绝执行");
          expect(frozen.message).toContain("2.1.0→2.2.0");
        }
      } finally {
        delete process.env.GINKGO_APP_INSTALL_FROZEN;
      }
    }
  );

  it("per-app 私有树：卸载删整棵树（本体 + 依赖 + 声明 + 索引），其它应用不受影响", async () => {
    const appName = "@test/demo-gone";
    const nm = appNodeModulesDir(pluginsDir, appName);
    await writePackage(path.join(nm, appName), { name: appName }, { "dist/install.js": "" });
    await writePackage(path.join(nm, "kept-lib"), { name: "kept-lib", version: "1.0.0" });
    await declareAppDependencies(pluginsDir, appName, { [appName]: "1.0.0", "kept-lib": "1.0.0" });
    await writeResolvedIndex(appRootDir(pluginsDir, appName), {
      "kept-lib": { version: "1.0.0", source: "runtime" },
    });

    // 另一个应用的私有树（对照组）
    const otherName = "@test/other-app";
    await writePackage(path.join(appNodeModulesDir(pluginsDir, otherName), otherName), {
      name: otherName,
    });
    await declareAppDependencies(pluginsDir, otherName, { [otherName]: "1.0.0" });

    expect(await removeAppPackage(pluginsDir, appName)).toBe(true);
    expect(await fs.stat(appRootDir(pluginsDir, appName)).catch(() => null)).toBeNull();
    // 其它应用树原样保留（per-app 隔离 = 所有权清晰）
    expect(
      await fs.stat(path.join(appNodeModulesDir(pluginsDir, otherName), otherName)).catch(() => null)
    ).toBeTruthy();
    expect((await readDependencies(otherName))[otherName]).toBe("1.0.0");
    // 再卸一次 → false（不存在）
    expect(await removeAppPackage(pluginsDir, appName)).toBe(false);
  });

  it.skipIf(!canPack)(
    "供给顺序（§3.2）：白名单 runtime 供给（零下载）→ 其余按解析结果下载并校验 integrity → optional 跳过 → 声明",
    async () => {
      const remote = await packFixture("@test/remote-lib", "2.1.0");
      const app = await packFixture("@test/app", "0.3.0", {
        "react": "^19.0.0",
        "playwright-core": "^1.49.0",
        "@test/remote-lib": "^2.0.0",
        "optional-native": "^1.0.0",
      }, { "optional-native": "^1.0.0" });

      const outcome = await installAppPackage({
        pluginsDir,
        spec: app.dir,
        runtimeNm,
        expectedPackageName: "@test/app",
        resolveTree: async () => [
          { name: "@test/app", version: "0.3.0" },
          { name: "react", version: "19.0.0" },
          { name: "playwright-core", version: "1.49.0" },
          { name: "@test/remote-lib", version: "2.1.0", integrity: remote.integrity, spec: `file:${remote.tarball}` },
          { name: "optional-native", version: "9.9.9", optional: true },
        ],
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      expect(outcome.installed.fromRuntime.sort()).toEqual(["playwright-core", "react"]);
      expect(outcome.installed.downloaded).toEqual(["@test/remote-lib"]);
      expect(outcome.installed.bundled).toEqual([]);
      expect(outcome.installed.skippedOptional).toEqual(["optional-native"]);

      const nm = appNodeModulesDir(pluginsDir, "@test/app");
      expect((await fs.lstat(path.join(nm, "react"))).isSymbolicLink()).toBe(true);
      // HEAVY 白名单带 bin → materialize 真实文件
      expect((await fs.lstat(path.join(nm, "playwright-core"))).isSymbolicLink()).toBe(false);
      // 下载来的依赖是真实目录（不是链接），且带 integrity 校验落盘
      expect(
        (await fs.lstat(path.join(nm, "@test", "remote-lib"))).isSymbolicLink()
      ).toBe(false);
      expect(
        await fs.readFile(path.join(nm, "@test", "remote-lib", "dist", "install.js"), "utf-8")
      ).toContain("export default");
      // optional 缺失不落地、不算失败
      expect(await fs.stat(path.join(nm, "optional-native")).catch(() => null)).toBeNull();

      const deps = await readDependencies("@test/app");
      expect(deps["@test/app"]).toBe("0.3.0");
      expect(deps["react"]).toBe("19.0.0");
      expect(deps["playwright-core"]).toBe("1.49.0");
      expect(deps["@test/remote-lib"]).toBe("2.1.0");
      expect(deps["optional-native"]).toBeUndefined();
      // npm 不参与建树
      expect(await fs.stat(path.join(pluginsDir, "package-lock.json")).catch(() => null)).toBeNull();
    },
    30_000
  );

  it.skipIf(!canPack)(
    "白名单闸门（守卫③）：非白名单依赖即使 runtime 存在也走 registry 下载（闭包不是通用通道）",
    async () => {
      const leaf = await packFixture("@test/plain-leaf", "1.0.0");
      const app = await packFixture("@test/app-gate", "1.0.0", {
        "@test/plain-leaf": "^1.0.0",
      });
      // runtime 里也放一份同名包（旧 phantom 供给面的形态）——不在白名单 → 不得 symlink
      await writePackage(
        path.join(runtimeNm, "@test", "plain-leaf"),
        { name: "@test/plain-leaf", version: "1.0.0" },
        { "index.js": "module.exports = 'runtime-copy'" }
      );

      const outcome = await installAppPackage({
        pluginsDir,
        spec: app.dir,
        runtimeNm,
        resolveTree: async () => [
          { name: "@test/app-gate", version: "1.0.0" },
          { name: "@test/plain-leaf", version: "1.0.0", spec: `file:${leaf.tarball}` },
        ],
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.installed.fromRuntime).toEqual([]);
      expect(outcome.installed.downloaded).toEqual(["@test/plain-leaf"]);
      const entry = path.join(appNodeModulesDir(pluginsDir, "@test/app-gate"), "@test", "plain-leaf");
      expect((await fs.lstat(entry)).isSymbolicLink()).toBe(false);
    },
    30_000
  );

  it.skipIf(!canPack)(
    "白名单依赖主版本不符 → 落 registry 真实目录（semver 前置判定，per-app 版本独立）",
    async () => {
      const react17 = await packFixture("react", "17.0.0");
      const app = await packFixture("@test/app-ver", "1.0.0", { react: "^17.0.0" });

      const outcome = await installAppPackage({
        pluginsDir,
        spec: app.dir,
        runtimeNm,
        resolveTree: async () => [
          { name: "@test/app-ver", version: "1.0.0" },
          { name: "react", version: "17.0.0", spec: `file:${react17.tarball}` },
        ],
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.installed.fromRuntime).toEqual([]);
      expect(outcome.installed.downloaded).toEqual(["react"]);
      expect(outcome.installed.versionDrift).toEqual([]);
      const entry = path.join(appNodeModulesDir(pluginsDir, "@test/app-ver"), "react");
      expect((await fs.lstat(entry)).isSymbolicLink()).toBe(false);
    },
    30_000
  );

  it.skipIf(!canPack)(
    "bundledDeps 命中 → 零安装（分支 2）：不下载不 symlink，仅登记声明、不落解析索引",
    async () => {
      const dir = path.join(tmpDir, "fixture-bundled-app");
      await writePackage(
        dir,
        { name: "@test/app-bundled", version: "1.0.0", dependencies: { "@test/remote-lib": "^2.0.0" } },
        {
          "dist/install.js": "export default {}",
          // 真实产物形态：manifest 含 id（R-1 契约——无 id 的 manifestMeta 会被 stage 拒绝）
          "dist/manifestMeta.js":
            'export const m = { id: "app_bundled", bundledDeps: ["@test/remote-lib"] };',
        }
      );

      const outcome = await installAppPackage({
        pluginsDir,
        spec: dir,
        runtimeNm,
        expectedPackageName: "@test/app-bundled",
        resolveTree: async () => [
          { name: "@test/app-bundled", version: "1.0.0" },
          { name: "@test/remote-lib", version: "2.1.0" }, // 无 spec：若被下载会直接失败
        ],
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.installed.bundled).toEqual(["@test/remote-lib"]);
      expect(outcome.installed.downloaded).toEqual([]);
      expect(outcome.installed.fromRuntime).toEqual([]);
      // 零安装：树里没有该依赖的物理目录
      expect(
        await fs
          .stat(path.join(appNodeModulesDir(pluginsDir, "@test/app-bundled"), "@test", "remote-lib"))
          .catch(() => null)
      ).toBeNull();
      // 声明仍登记（按解析版本），且不进解析索引（无"上次装过"可比性）
      const deps = await readDependencies("@test/app-bundled");
      expect(deps["@test/remote-lib"]).toBe("2.1.0");
      const index = JSON.parse(
        await fs.readFile(
          path.join(appRootDir(pluginsDir, "@test/app-bundled"), ".resolved.json"),
          "utf-8"
        )
      ) as Record<string, unknown>;
      expect(index["@test/remote-lib"]).toBeUndefined();
    },
    30_000
  );

  it.skipIf(!canPack)("integrity 不匹配 → 拒绝落地并回滚应用目录", async () => {
    const remote = await packFixture("@test/tampered-lib", "1.0.0");
    const app = await packFixture("@test/app2", "1.0.0");
    const outcome = await installAppPackage({
      pluginsDir,
      spec: app.dir,
      runtimeNm,
      resolveTree: async () => [
        { name: "@test/app2", version: "1.0.0" },
        {
          name: "@test/tampered-lib",
          version: "1.0.0",
          integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          spec: `file:${remote.tarball}`,
        },
      ],
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("dependency_fetch_failed");
    expect(outcome.message).toContain("完整性校验失败");
    expect(
      await fs.stat(appPackageDir(pluginsDir, "@test/app2")).catch(() => null)
    ).toBeNull();
  }, 30_000);

  it.skipIf(!canPack)("依赖取物失败 → 回滚应用目录，错误点名依赖", async () => {
    const app = await packFixture("@test/app3", "1.0.0");
    const outcome = await installAppPackage({
      pluginsDir,
      spec: app.dir,
      runtimeNm,
      resolveTree: async () => [
        { name: "@test/app3", version: "1.0.0" },
        { name: "@test/ghost-lib", version: "1.0.0", spec: "file:/nonexistent/ghost.tgz" },
      ],
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("dependency_fetch_failed");
    expect(outcome.message).toContain("@test/ghost-lib");
    expect(
      await fs.stat(appPackageDir(pluginsDir, "@test/app3")).catch(() => null)
    ).toBeNull();
  }, 30_000);

  it("包名与期望不符 → 拒绝（防配置/包冒名）", async () => {
    const app = await packFixture("@test/real-name", "1.0.0");
    const outcome = await installAppPackage({
      pluginsDir,
      spec: app.dir,
      runtimeNm,
      expectedPackageName: "@test/other-name",
      resolveTree: async () => [{ name: "@test/real-name", version: "1.0.0" }],
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("package_invalid");
    expect(outcome.message).toContain("包名与配置不一致");
  });
});

describe("stageAppPackage / commitStagedPackage（两阶段：握手前置 + 物理落地）", () => {
  /** 打包 fixture（支持额外产物文件，如 dist/manifestMeta.js）→ 返回 tarball 路径 */
  async function packWithFiles(
    name: string,
    version: string,
    files: Record<string, string>
  ): Promise<string> {
    const dir = path.join(tmpDir, `fixture-${name.replace(/[/@]/g, "_")}`);
    await writePackage(dir, { name, version }, {
      "dist/install.js": "export default {}",
      ...files,
    });
    const dest = path.join(tmpDir, `packed-${name.replace(/[/@]/g, "_")}`);
    await fs.mkdir(dest, { recursive: true });
    execFileSync("npm", ["pack", dir, "--json", "--pack-destination", dest], {
      encoding: "utf-8",
      env: { ...process.env, npm_config_cache: path.join(tmpDir, "npm-cache") },
    });
    const filename = (await fs.readdir(dest)).find((f) => f.endsWith(".tgz"));
    if (!filename) throw new Error("npm pack 未产出 tarball");
    return path.join(dest, filename);
  }

  it.skipIf(!canPack)(
    "stage 零插件树写入（无 manifestMeta → legacy 标记）；commit 落地 + 索引；dispose 清理",
    async () => {
      const tarball = await packWithFiles("@test/staged-app", "1.2.3", {});
      const stagedOutcome = await stageAppPackage({
        pluginsDir,
        spec: tarball,
        runtimeNm,
        expectedPackageName: "@test/staged-app",
      });
      expect(stagedOutcome.ok).toBe(true);
      if (!stagedOutcome.ok) return;
      const staged = stagedOutcome.staged;

      // 核心断言：stage 后插件树零写入（握手可在 commit 前安全失败）
      expect(fssync.existsSync(appRootDir(pluginsDir, "@test/staged-app"))).toBe(false);
      // 无 manifestMeta（fixture 只有 install.js）→ null → legacy 通道标记
      expect(staged.manifest).toBeNull();
      // staging 在位（workDir + 解包目录）
      expect(fssync.existsSync(staged.workDir)).toBe(true);
      expect(fssync.existsSync(staged.stagingDir)).toBe(true);

      const outcome = await commitStagedPackage(staged);
      expect(outcome.ok).toBe(true);
      expect(fssync.existsSync(appRootDir(pluginsDir, "@test/staged-app"))).toBe(true);
      expect(
        fssync.existsSync(path.join(appRootDir(pluginsDir, "@test/staged-app"), ".resolved.json"))
      ).toBe(true);

      // dispose 在 commit 后仍须清理 workDir（组合层与调用方共享该义务）
      await disposeStagedAppPackage(staged);
      expect(fssync.existsSync(staged.workDir)).toBe(false);
    }
  );

  it.skipIf(!canPack)(
    "manifestMeta 存在但提不出 id → 直接拒绝（不静默降级 legacy——防绕过前置握手）",
    async () => {
      const tarball = await packWithFiles("@test/staged-garbage", "1.0.0", {
        "dist/manifestMeta.js": "throw new Error('混淆产物');\nvar x = 1;",
      });
      const outcome = await stageAppPackage({
        pluginsDir,
        spec: tarball,
        runtimeNm,
        expectedPackageName: "@test/staged-garbage",
      });
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.message).toContain("提不出合法 manifest");
      }
      // 拒绝路径盘上零写入
      expect(fssync.existsSync(appRootDir(pluginsDir, "@test/staged-garbage"))).toBe(false);
    }
  );

  it.skipIf(!canPack)(
    "纯数据 manifest 提取：manifestMeta.js 的 id/permissions/engines/clientAbi 进 staged.manifest",
    async () => {
      const tarball = await packWithFiles("@test/staged-manifest", "1.0.0", {
        "dist/manifestMeta.js": [
          "exports.appManifest = {",
          '  id: "staged_manifest_app",',
          '  name: "清单应用",',
          '  version: "1.0.0",',
          '  package: "@test/staged-manifest",',
          '  permissions: ["datasources.read"],',
          '  engines: { platform: ">=0.3.0 <0.4.0" },',
          "  clientAbi: 1,",
          "  bundledDeps: [],",
          "};",
        ].join("\n"),
      });
      const stagedOutcome = await stageAppPackage({
        pluginsDir,
        spec: tarball,
        runtimeNm,
        expectedPackageName: "@test/staged-manifest",
      });
      expect(stagedOutcome.ok).toBe(true);
      if (!stagedOutcome.ok) return;
      expect(stagedOutcome.staged.manifest).toEqual({
        id: "staged_manifest_app",
        name: "清单应用",
        version: "1.0.0",
        package: "@test/staged-manifest",
        permissions: ["datasources.read"],
        engines: { platform: ">=0.3.0 <0.4.0" },
        clientAbi: 1,
      });
      await disposeStagedAppPackage(stagedOutcome.staged);
    }
  );
});

describe("beginAppTreeTransaction / sweepOrphanPluginArtifacts（更新事务）", () => {
  /** 造一个含符号链接的旧树（保真断言用：rename 事务必须让链接保持链接） */
  async function writeOldTreeWithSymlink(pkg: string): Promise<string> {
    const appRoot = appRootDir(pluginsDir, pkg);
    const pkgDir = appNodeModulesDir(pluginsDir, pkg);
    await fs.mkdir(pkgDir, { recursive: true });
    await fs.writeFile(
      path.join(appRoot, "package.json"),
      JSON.stringify({ name: `tree-${pkg}`, private: true })
    );
    await fs.writeFile(path.join(pkgDir, "real-file.txt"), "old-content");
    // runtime 供给形态的符号链接（旧树特征）
    await fs.symlink(
      path.join(tmpDir, "runtime-target"),
      path.join(pkgDir, "linked-dep"),
      "dir"
    );
    await fs.mkdir(path.join(tmpDir, "runtime-target"), { recursive: true });
    await fs.writeFile(path.join(tmpDir, "runtime-target", "inner.txt"), "rt");
    return appRoot;
  }

  it.skipIf(!canPack)(
    "commit：新树在位后删除备份；rollback：新树丢弃、旧树字节级还原（符号链接保持链接）",
    async () => {
      const pkg = "@test/tx-app";
      const appRoot = await writeOldTreeWithSymlink(pkg);
      const linkPath = path.join(appNodeModulesDir(pluginsDir, pkg), "linked-dep");

      const tx = await beginAppTreeTransaction(pluginsDir, pkg);
      // begin 后：原位无树、备份在位、备份内链接保持链接
      expect(fssync.existsSync(appRoot)).toBe(false);
      expect(fssync.existsSync(tx.backupDir)).toBe(true);
      const backupLink = path.join(tx.backupDir, "node_modules", "linked-dep");
      expect(fssync.lstatSync(backupLink).isSymbolicLink()).toBe(true);

      // 模拟新树放置（commit 前的半成品状态）
      await fs.mkdir(path.join(appRoot, "node_modules"), { recursive: true });
      await fs.writeFile(path.join(appRoot, "node_modules", "new.txt"), "new");

      // —— rollback 分支 ——
      await tx.rollback();
      expect(fssync.existsSync(appRoot)).toBe(true);
      expect(fssync.existsSync(tx.backupDir)).toBe(false);
      expect(await fs.readFile(path.join(appRoot, "package.json"), "utf-8")).toContain("tree-@test/tx-app");
      expect(fssync.lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(await fs.readFile(path.join(linkPath, "inner.txt"), "utf-8")).toBe("rt");
      expect(fssync.existsSync(path.join(appRoot, "node_modules", "new.txt"))).toBe(false);

      // —— commit 分支（第二个事务：再次备份→放新树→commit）——
      const tx2 = await beginAppTreeTransaction(pluginsDir, pkg);
      await fs.mkdir(path.join(appRoot, "node_modules"), { recursive: true });
      await fs.writeFile(path.join(appRoot, "node_modules", "new.txt"), "new");
      await tx2.commit();
      expect(fssync.existsSync(tx2.backupDir)).toBe(false);
      expect(fssync.existsSync(path.join(appRoot, "node_modules", "new.txt"))).toBe(true);
    }
  );

  it.skipIf(!canPack)(
    "原树不存在时：begin 不建备份（backupDir 为空串）；commit/rollback 均幂等安全",
    async () => {
      const pkg = "@test/tx-fresh";
      const tx = await beginAppTreeTransaction(pluginsDir, pkg);
      expect(tx.backupDir).toBe("");
      // 模拟放置了新树
      await fs.mkdir(path.join(tx.appRoot, "node_modules"), { recursive: true });
      await tx.rollback(); // 丢弃新树
      expect(fssync.existsSync(tx.appRoot)).toBe(false);
      // 再次 rollback 幂等（无备份可还、无新树可删）
      await tx.rollback();
      expect(fssync.existsSync(tx.appRoot)).toBe(false);
    }
  );

  it.skipIf(!canPack)(
    "sweepOrphanPluginArtifacts：只清孤儿备份与 staging 前缀，真实应用树不受影响",
    async () => {
      const pkg = "@test/sweep-app";
      const appRoot = appRootDir(pluginsDir, pkg);
      const pkgDir = appNodeModulesDir(pluginsDir, pkg);
      // 真实应用树（含一个 staging 前缀的真实内容目录？不——staging 前缀只属临时物）
      await fs.mkdir(path.join(pkgDir, "@test", "sweep-app"), { recursive: true });
      await fs.writeFile(
        path.join(appRoot, "package.json"),
        JSON.stringify({ name: "tree-sweep", private: true })
      );
      // 孤儿：备份目录 + 残留 staging
      const orphanBackup = path.join(
        pluginsDir, "apps", `.update-backup-_test_sweep-app-${Date.now()}`
      );
      await fs.mkdir(path.join(orphanBackup, "node_modules"), { recursive: true });
      const orphanStaging = path.join(
        pkgDir, `.install-staging-_test_sweep-app-999-${Date.now()}`
      );
      await fs.mkdir(orphanStaging, { recursive: true });
      // 干扰项：普通目录与非目录前缀文件
      const normalDir = path.join(pkgDir, "normal-dep");
      await fs.mkdir(normalDir, { recursive: true });
      // 非目录的同前缀文件不被清扫（sweep 只删目录）
      const prefixFile = path.join(pluginsDir, "apps", ".update-backup-not-a-dir");
      await fs.writeFile(prefixFile, "x");

      const swept = await sweepOrphanPluginArtifacts(pluginsDir);
      expect(swept).toHaveLength(2);
      expect(fssync.existsSync(orphanBackup)).toBe(false);
      expect(fssync.existsSync(orphanStaging)).toBe(false);
      // 真实树与普通依赖不受影响
      expect(fssync.existsSync(appRoot)).toBe(true);
      expect(fssync.existsSync(normalDir)).toBe(true);
      expect(fssync.existsSync(prefixFile)).toBe(true);
    }
  );
});

describe("removeAppPackage / dropLegacyNpmArtifacts", () => {
  it("卸载删整棵私有树（含契约链接与声明）", async () => {
    const appName = "@test/demo";
    const nm = appNodeModulesDir(pluginsDir, appName);
    await writePackage(path.join(nm, appName), { name: appName }, { "dist/install.js": "" });
    await fs.symlink(path.join(runtimeNm, "pure-lib"), path.join(nm, "pure-lib"), "dir");
    await declareAppDependencies(pluginsDir, appName, { [appName]: "1.0.0", "pure-lib": "1.0.0" });

    expect(await removeAppPackage(pluginsDir, appName)).toBe(true);
    expect(await fs.stat(appRootDir(pluginsDir, appName)).catch(() => null)).toBeNull();
  });

  it("清理 npm 时代遗留 lock（否则手动 npm install 会按旧语义改写树）", async () => {
    await fs.writeFile(path.join(pluginsDir, "package-lock.json"), "{}");
    await fs.mkdir(path.join(pluginsDir, "node_modules"), { recursive: true });
    await fs.writeFile(path.join(pluginsDir, "node_modules", ".package-lock.json"), "{}");

    await dropLegacyNpmArtifacts(pluginsDir);
    expect(await fs.stat(path.join(pluginsDir, "package-lock.json")).catch(() => null)).toBeNull();
    expect(
      await fs.stat(path.join(pluginsDir, "node_modules", ".package-lock.json")).catch(() => null)
    ).toBeNull();
  });
});

describe("resolveRuntimeNodeModules", () => {
  it("默认 cwd/node_modules，可被显式环境变量覆盖", () => {
    const previous = process.env.GINKGO_RUNTIME_NODE_MODULES;
    try {
      delete process.env.GINKGO_RUNTIME_NODE_MODULES;
      expect(resolveRuntimeNodeModules("/app")).toBe(path.resolve("/app", "node_modules"));
      process.env.GINKGO_RUNTIME_NODE_MODULES = "/opt/runtime/nm";
      expect(resolveRuntimeNodeModules("/app")).toBe("/opt/runtime/nm");
    } finally {
      if (previous === undefined) delete process.env.GINKGO_RUNTIME_NODE_MODULES;
      else process.env.GINKGO_RUNTIME_NODE_MODULES = previous;
    }
  });
});

describe("provisionContractClosure（阶段 2 白名单收敛）", () => {
  it("只供应用直接声明且命中白名单的依赖；非白名单与 symlink 传递依赖不再投影", async () => {
    const appName = "@test/app";
    await writePackage(appPackageDir(pluginsDir, appName), {
      name: appName,
      dependencies: {
        "@ginkgolab/datasources": "1.0.0", // 白名单（L2）→ symlink
        "pure-lib": "1.0.0", // 非白名单（即使 runtime 里有）
        "chalk": "5.0.0", // 非白名单（即使 runtime 里有）
      },
    });
    await writePackage(
      path.join(runtimeNm, "@ginkgolab/datasources"),
      { name: "@ginkgolab/datasources", dependencies: { "leaf-lib": "1.0.0" } },
      { "index.js": "module.exports = {}" }
    );
    await writePackage(path.join(runtimeNm, "chalk"), { name: "chalk" }, { "index.js": "" });

    const { declared, missing } = await provisionContractClosure(pluginsDir, appName, runtimeNm);
    const nm = appNodeModulesDir(pluginsDir, appName);

    // 白名单命中：symlink 供给
    expect((await fs.lstat(path.join(nm, "@ginkgolab/datasources"))).isSymbolicLink()).toBe(true);
    // 非白名单：不供（不看 runtime 有没有）
    await expect(fs.lstat(path.join(nm, "pure-lib"))).rejects.toThrow();
    await expect(fs.lstat(path.join(nm, "chalk"))).rejects.toThrow();
    // symlink 的传递依赖不投影（realpath 落 runtime 树内解析，无需 phantom 投影）
    await expect(fs.lstat(path.join(nm, "leaf-lib"))).rejects.toThrow();

    expect(missing).toEqual([]);
    expect(declared["@ginkgolab/datasources"]).toBe("1.0.0");
  });

  it("materialize（bin）子树例外：真实目录形态继续跟随传递依赖", async () => {
    const appName = "@test/app";
    await writePackage(appPackageDir(pluginsDir, appName), {
      name: appName,
      dependencies: { "playwright-core": "1.0.0" }, // HEAVY 白名单（带 bin）
    });
    await writePackage(
      path.join(runtimeNm, "playwright-core"),
      { name: "playwright-core", bin: { pw: "./cli.js" }, dependencies: { "leaf-lib": "1.0.0" } },
      { "cli.js": "#!/usr/bin/env node\n" }
    );

    const { missing } = await provisionContractClosure(pluginsDir, appName, runtimeNm);
    const nm = appNodeModulesDir(pluginsDir, appName);

    const pw = await fs.lstat(path.join(nm, "playwright-core"));
    expect(pw.isSymbolicLink()).toBe(false); // materialize 真实文件
    expect(pw.isDirectory()).toBe(true);
    // 真实目录解析不到 runtime 树 → 传递依赖必须投影
    await expect(fs.stat(path.join(nm, "leaf-lib", "package.json"))).resolves.toBeTruthy();
    expect(missing).toEqual([]);
  });

  it("白名单依赖在 runtime 缺失 → missing 明确列出（不静默）", async () => {
    const appName = "@test/app";
    await writePackage(appPackageDir(pluginsDir, appName), {
      name: appName,
      dependencies: { "@ginkgolab/harness-core": "1.0.0" },
    });
    const { missing } = await provisionContractClosure(pluginsDir, appName, runtimeNm);
    expect(missing).toEqual(["@ginkgolab/harness-core"]);
  });

  it("materialize 子树内 symlink 传递依赖**继续跟随**（嵌套优先绕开 realpath，实测 zod 链）", async () => {
    // 复现 2026-12-17 安装态故障：dsh-browser-view（HEAVY，带 bin → materialize）
    // 真实目录里嵌套了与 runtime 平铺根不同版本的 @modelcontextprotocol/sdk；
    // sdk 的传递依赖 zod 必须投影到应用树，否则应用载入即失败。
    const appName = "@test/app";
    await writePackage(appPackageDir(pluginsDir, appName), {
      name: appName,
      dependencies: { "dsh-browser-view": "1.0.0" },
    });
    await writePackage(
      path.join(runtimeNm, "dsh-browser-view"),
      {
        name: "dsh-browser-view",
        bin: { dsh: "./cli.js" },
        dependencies: { "@modelcontextprotocol/sdk": "^1.0.0" },
      },
      { "cli.js": "#!/usr/bin/env node\n" }
    );
    await writePackage(
      path.join(runtimeNm, "@modelcontextprotocol/sdk"),
      { name: "@modelcontextprotocol/sdk", dependencies: { "zod": "^4.0.0" } },
      { "index.js": "module.exports = {}" }
    );
    await writePackage(path.join(runtimeNm, "zod"), { name: "zod", version: "4.6.7" });

    const { missing } = await provisionContractClosure(pluginsDir, appName, runtimeNm);
    const nm = appNodeModulesDir(pluginsDir, appName);

    expect((await fs.lstat(path.join(nm, "dsh-browser-view"))).isSymbolicLink()).toBe(false);
    // sdk 自身是 symlink（无 bin），但作为 materialize 子树成员必须继续跟随
    expect((await fs.lstat(path.join(nm, "@modelcontextprotocol/sdk"))).isSymbolicLink()).toBe(true);
    // zod 必须投影（本用例在修复前失败）
    expect((await fs.lstat(path.join(nm, "zod"))).isSymbolicLink()).toBe(true);
    expect(missing).toEqual([]);
  });

  it("manifest.bundledDeps 命中的依赖不参与供给、不报 missing（产物自包含 → 零供给）", async () => {
    const appName = "@test/app";
    await writePackage(
      appPackageDir(pluginsDir, appName),
      { name: appName, dependencies: { "@ginkgolab/components": "1.0.0", "@ginkgolab/datasources": "1.0.0" } },
      { "dist/manifestMeta.js": 'export const m = { bundledDeps: ["@ginkgolab/components"] };' }
    );
    await writePackage(
      path.join(runtimeNm, "@ginkgolab/datasources"),
      { name: "@ginkgolab/datasources" },
      { "index.js": "module.exports = {}" }
    );

    const { missing } = await provisionContractClosure(pluginsDir, appName, runtimeNm);
    const nm = appNodeModulesDir(pluginsDir, appName);

    // 已内联：不投影（runtime 里也没有它），也不构成 missing
    await expect(fs.lstat(path.join(nm, "@ginkgolab/components"))).rejects.toThrow();
    expect(missing).toEqual([]);
    // 未内联的白名单依赖照常供给
    expect((await fs.lstat(path.join(nm, "@ginkgolab/datasources"))).isSymbolicLink()).toBe(true);
  });
});

describe("per-app 私有树：跨应用版本共存（T1 核心断言）", () => {
  it("两个应用各自声明同名依赖的不同版本 → 各自从自己的树解析到自己的版本", async () => {
    const appA = "@test/coexist-a";
    const appB = "@test/coexist-b";
    await writePackage(
      path.join(appNodeModulesDir(pluginsDir, appA), "shared-lib"),
      { name: "shared-lib", version: "1.0.0" },
      { "index.js": "module.exports = 1;" }
    );
    await writePackage(
      path.join(appNodeModulesDir(pluginsDir, appB), "shared-lib"),
      { name: "shared-lib", version: "2.0.0" },
      { "index.js": "module.exports = 2;" }
    );

    const reqA = createRequire(path.join(appRootDir(pluginsDir, appA), "package.json"));
    const reqB = createRequire(path.join(appRootDir(pluginsDir, appB), "package.json"));
    expect(reqA("shared-lib")).toBe(1);
    expect(reqB("shared-lib")).toBe(2);
  });
});

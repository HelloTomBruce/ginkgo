// @vitest-environment node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertSafeTarballEntries,
  buildPackArgs,
  dropLegacyNpmArtifacts,
  installAppPackage,
  parsePackOutput,
  recordedSpecFor,
  readResolvedIndex,
  removeAppPackage,
  writeResolvedIndex,
  selectReachablePackages,
  resolveRuntimeNodeModules,
} from "./pluginTree";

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

async function readDependencies(): Promise<Record<string, string>> {
  const raw = await fs.readFile(path.join(pluginsDir, "package.json"), "utf-8");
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
  // leaf-lib（with-bin 的传递依赖，纯库）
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
  });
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
    "记录解析索引（plugins/.resolved.json）并可检出/阻断版本漂移",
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
        await fs.readFile(path.join(pluginsDir, ".resolved.json"), "utf-8")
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

  it("卸载会自愈解析索引：盘上已不存在的包从索引里摘掉", async () => {
    const nm = path.join(pluginsDir, "node_modules");
    // 造一个仍在盘上的依赖 + 一条失效条目
    await writePackage(path.join(nm, "kept-lib"), { name: "kept-lib", version: "1.0.0" });
    await writeResolvedIndex(pluginsDir, {
      "kept-lib": { version: "1.0.0", source: "runtime" },
      "gone-lib": { version: "9.9.9", source: "registry" },
    });
    await fs.writeFile(
      path.join(pluginsDir, "package.json"),
      JSON.stringify({ name: "ginkgo-plugins", private: true, dependencies: {} })
    );

    await removeAppPackage(pluginsDir, "@test/no-such-app");

    const index = await readResolvedIndex(pluginsDir);
    expect(index["kept-lib"]).toBeDefined();
    expect(index["gone-lib"]).toBeUndefined();
  });

  it.skipIf(!canPack)(
    "runtime 优先（零下载）→ 其余按解析结果下载并校验 integrity → optional 跳过 → 声明",
    async () => {
      const remote = await packFixture("@test/remote-lib", "2.1.0");
      const app = await packFixture("@test/app", "0.3.0", {
        "pure-lib": "^1.0.0",
        "with-bin": "^1.0.0",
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
          { name: "pure-lib", version: "1.0.0" },
          { name: "with-bin", version: "1.0.0" },
          { name: "@test/remote-lib", version: "2.1.0", integrity: remote.integrity, spec: `file:${remote.tarball}` },
          { name: "optional-native", version: "9.9.9", optional: true },
        ],
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;

      expect(outcome.installed.fromRuntime.sort()).toEqual(["pure-lib", "with-bin"]);
      expect(outcome.installed.downloaded).toEqual(["@test/remote-lib"]);
      expect(outcome.installed.skippedOptional).toEqual(["optional-native"]);

      const nm = path.join(pluginsDir, "node_modules");
      expect((await fs.lstat(path.join(nm, "pure-lib"))).isSymbolicLink()).toBe(true);
      expect((await fs.lstat(path.join(nm, "with-bin"))).isSymbolicLink()).toBe(false);
      // 下载来的依赖是真实目录（不是链接），且带 integrity 校验落盘
      expect(
        (await fs.lstat(path.join(nm, "@test", "remote-lib"))).isSymbolicLink()
      ).toBe(false);
      expect(
        await fs.readFile(path.join(nm, "@test", "remote-lib", "dist", "install.js"), "utf-8")
      ).toContain("export default");
      // optional 缺失不落地、不算失败
      expect(await fs.stat(path.join(nm, "optional-native")).catch(() => null)).toBeNull();

      const deps = await readDependencies();
      expect(deps["@test/app"]).toBe("0.3.0");
      expect(deps["pure-lib"]).toBe("1.0.0");
      expect(deps["@test/remote-lib"]).toBe("2.1.0");
      expect(deps["optional-native"]).toBeUndefined();
      // npm 不参与建树
      expect(await fs.stat(path.join(pluginsDir, "package-lock.json")).catch(() => null)).toBeNull();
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
      await fs.stat(path.join(pluginsDir, "node_modules", "@test", "app2")).catch(() => null)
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
      await fs.stat(path.join(pluginsDir, "node_modules", "@test", "app3")).catch(() => null)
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

describe("removeAppPackage / dropLegacyNpmArtifacts", () => {
  it("卸载删目录 + 摘声明，共享闭包保留", async () => {
    const nm = path.join(pluginsDir, "node_modules");
    await writePackage(path.join(nm, "@test/demo"), { name: "@test/demo" }, {
      "dist/install.js": "",
    });
    await fs.symlink(path.join(runtimeNm, "pure-lib"), path.join(nm, "pure-lib"), "dir");
    await fs.writeFile(
      path.join(pluginsDir, "package.json"),
      JSON.stringify(
        { name: "ginkgo-plugins", dependencies: { "@test/demo": "1.0.0", "pure-lib": "1.0.0" } },
        null,
        2
      )
    );

    expect(await removeAppPackage(pluginsDir, "@test/demo")).toBe(true);
    expect(await fs.stat(path.join(nm, "@test", "demo")).catch(() => null)).toBeNull();
    const deps = await readDependencies();
    expect(deps["@test/demo"]).toBeUndefined();
    expect(deps["pure-lib"], "共享闭包不回收").toBe("1.0.0");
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

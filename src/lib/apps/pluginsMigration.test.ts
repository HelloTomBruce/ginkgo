// @vitest-environment node
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appNodeModulesDir,
  appPackageDir,
  appRootDir,
  isLegacyFlatLayout,
} from "./pluginTree";
import {
  MIGRATION_BACKUP,
  MIGRATION_MARKER,
  migrateLegacyPluginTree,
} from "./pluginsMigration";

let tmpDir: string;
let pluginsDir: string;
let runtimeNm: string;

async function writePkg(
  dir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {}
): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ version: "1.0.0", ...manifest }, null, 2),
    "utf-8"
  );
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(dir, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, "utf-8");
  }
}

const LEGACY_APP = "@test/legacy-app";

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-migration-"));
  pluginsDir = path.join(tmpDir, "plugins");
  runtimeNm = path.join(tmpDir, "runtime", "node_modules");

  // runtime 供给面（白名单依赖）
  await writePkg(path.join(runtimeNm, "@ginkgolab/datasources"), {
    name: "@ginkgolab/datasources",
    version: "1.0.0",
  });
  await writePkg(path.join(runtimeNm, "leaf-lib"), { name: "leaf-lib", version: "1.0.0" });

  // 存量扁平插件树：应用本体 + 旧共享闭包链接 + 旧全局并集声明
  const legacyNm = path.join(pluginsDir, "node_modules");
  await writePkg(path.join(legacyNm, LEGACY_APP), {
    name: LEGACY_APP,
    version: "2.0.0",
    dependencies: { "@ginkgolab/datasources": "1.0.0", "leaf-lib": "1.0.0" },
  });
  await fs.mkdir(path.join(legacyNm, "@ginkgolab"), { recursive: true });
  await fs.symlink(
    path.join(runtimeNm, "@ginkgolab/datasources"),
    path.join(legacyNm, "@ginkgolab/datasources"),
    "dir"
  );
  await writePkg(path.join(legacyNm, "leaf-lib"), { name: "leaf-lib", version: "1.0.0" });
  await fs.writeFile(
    path.join(pluginsDir, "package.json"),
    JSON.stringify(
      {
        name: "ginkgo-plugins",
        private: true,
        dependencies: {
          [LEGACY_APP]: "2.0.0",
          "@ginkgolab/datasources": "1.0.0",
          "leaf-lib": "1.0.0",
        },
      },
      null,
      2
    ),
    "utf-8"
  );
});

afterEach(async () => {
  delete process.env.GINKGO_PLUGINS_LAYOUT;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const migrate = () =>
  migrateLegacyPluginTree({ pluginsDir, runtimeNm, packages: [LEGACY_APP] });

describe("migrateLegacyPluginTree（阶段 3b：扁平 → per-app 一次性迁移）", () => {
  it("搬应用本体到 per-app 树、重建白名单契约链接、清空旧扁平树并落标记", async () => {
    const report = await migrate();

    expect(report.migrated).toBe(true);
    expect(report.apps).toEqual([LEGACY_APP]);
    expect(report.missing).toEqual([]);

    // 应用本体已落 per-app 树
    expect(fssync.existsSync(appPackageDir(pluginsDir, LEGACY_APP))).toBe(true);
    // 白名单契约链接已在该应用自己的 node_modules 里重建（runtime 供给，不触网）
    const link = path.join(appNodeModulesDir(pluginsDir, LEGACY_APP), "@ginkgolab/datasources");
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    // 非白名单依赖不再经闭包投影，但旧树里的物理目录被搬迁进 per-app 树（不静默丢弃）
    const leaf = path.join(appNodeModulesDir(pluginsDir, LEGACY_APP), "leaf-lib");
    expect(fssync.existsSync(path.join(leaf, "package.json"))).toBe(true);
    expect((await fs.lstat(leaf)).isSymbolicLink()).toBe(false);

    // per-app 声明：从旧并集提取该应用的直接依赖
    const appPkg = JSON.parse(
      await fs.readFile(path.join(appRootDir(pluginsDir, LEGACY_APP), "package.json"), "utf-8")
    ) as { dependencies?: Record<string, string> };
    expect(appPkg.dependencies?.[LEGACY_APP]).toBe("2.0.0");
    expect(appPkg.dependencies?.["@ginkgolab/datasources"]).toBe("1.0.0");
    expect(appPkg.dependencies?.["leaf-lib"]).toBe("1.0.0");

    // 旧扁平树已清空 + 标记 + 快照
    expect(fssync.existsSync(path.join(pluginsDir, "node_modules"))).toBe(false);
    expect(fssync.existsSync(path.join(pluginsDir, MIGRATION_MARKER))).toBe(true);
    const backup = JSON.parse(
      await fs.readFile(path.join(pluginsDir, MIGRATION_BACKUP), "utf-8")
    ) as { entries: string[] };
    // 快照为顶层条目名（作用域包以 @scope 目录名呈现）
    expect(backup.entries).toContain("@test");
    expect(backup.entries).toContain("@ginkgolab");
  });

  it("幂等：二次运行跳过（already-migrated）", async () => {
    await migrate();
    const second = await migrate();
    expect(second.migrated).toBe(false);
    expect(second.reason).toBe("already-migrated");
  });

  it("声明了但旧树里不存在的非白名单依赖 → 记入 missing（下次安装补齐，不静默）", async () => {
    // 应用声明 + 旧并集各加一个从未落地的依赖
    const appManifest = JSON.parse(
      await fs.readFile(path.join(pluginsDir, "node_modules", LEGACY_APP, "package.json"), "utf-8")
    );
    appManifest.dependencies["ghost-dep"] = "3.0.0";
    await fs.writeFile(
      path.join(pluginsDir, "node_modules", LEGACY_APP, "package.json"),
      JSON.stringify(appManifest, null, 2)
    );
    const legacyPkg = JSON.parse(
      await fs.readFile(path.join(pluginsDir, "package.json"), "utf-8")
    );
    legacyPkg.dependencies["ghost-dep"] = "3.0.0";
    await fs.writeFile(path.join(pluginsDir, "package.json"), JSON.stringify(legacyPkg, null, 2));

    const report = await migrate();
    expect(report.migrated).toBe(true);
    expect(report.missing).toEqual(["ghost-dep"]);
    // per-app 声明仍登记该依赖（按旧并集版本），物理文件由下次安装补齐
    const appPkg = JSON.parse(
      await fs.readFile(path.join(appRootDir(pluginsDir, LEGACY_APP), "package.json"), "utf-8")
    ) as { dependencies?: Record<string, string> };
    expect(appPkg.dependencies?.["ghost-dep"]).toBe("3.0.0");
  });

  it("同名非白名单依赖被多应用共享 → 各应用私有树都拿到副本（源保留到清旧树）", async () => {
    const other = "@test/other-app";
    // 第二个应用也声明 leaf-lib；旧扁平树里只有一份真实目录
    await writePkg(path.join(pluginsDir, "node_modules", other), {
      name: other,
      dependencies: { "leaf-lib": "1.0.0" },
    });
    const legacyPkg = JSON.parse(
      await fs.readFile(path.join(pluginsDir, "package.json"), "utf-8")
    );
    legacyPkg.dependencies[other] = "1.0.0";
    await fs.writeFile(path.join(pluginsDir, "package.json"), JSON.stringify(legacyPkg, null, 2));

    const report = await migrateLegacyPluginTree({
      pluginsDir,
      runtimeNm,
      packages: [LEGACY_APP, other],
    });
    expect(report.migrated).toBe(true);
    expect(report.missing).toEqual([]);
    for (const pkg of [LEGACY_APP, other]) {
      expect(
        fssync.existsSync(path.join(appNodeModulesDir(pluginsDir, pkg), "leaf-lib", "package.json"))
      ).toBe(true);
    }
    // 旧树已清空（源副本随清旧树删除，不再回魂）
    expect(fssync.existsSync(path.join(pluginsDir, "node_modules"))).toBe(false);
  });

  it("非白名单依赖的旧闭包 symlink 原样迁入 per-app 树（绝对路径指向 runtime 不变）", async () => {
    // 旧闭包曾对任意 runtime 存在的包做 symlink（phantom 供给面）——迁移后该
    // 依赖仍以 symlink 形态进入该应用的私有树（版本轴仍是 runtime），不静默丢弃
    await writePkg(path.join(runtimeNm, "zod"), { name: "zod", version: "3.0.0" });
    const appManifest = JSON.parse(
      await fs.readFile(path.join(pluginsDir, "node_modules", LEGACY_APP, "package.json"), "utf-8")
    );
    appManifest.dependencies["zod"] = "3.0.0";
    await fs.writeFile(
      path.join(pluginsDir, "node_modules", LEGACY_APP, "package.json"),
      JSON.stringify(appManifest, null, 2)
    );
    await fs.symlink(
      path.join(runtimeNm, "zod"),
      path.join(pluginsDir, "node_modules", "zod"),
      "dir"
    );

    const report = await migrate();
    expect(report.migrated).toBe(true);
    expect(report.missing).toEqual([]);
    const link = path.join(appNodeModulesDir(pluginsDir, LEGACY_APP), "zod");
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    expect(await fs.readlink(link)).toBe(path.join(runtimeNm, "zod"));
  });

  it("无旧树（全新安装）→ no-legacy-tree，不落标记", async () => {
    const fresh = path.join(tmpDir, "fresh-plugins");
    await fs.mkdir(fresh, { recursive: true });
    const report = await migrateLegacyPluginTree({
      pluginsDir: fresh,
      runtimeNm,
      packages: [LEGACY_APP],
    });
    expect(report).toMatchObject({ migrated: false, reason: "no-legacy-tree" });
    expect(fssync.existsSync(path.join(fresh, MIGRATION_MARKER))).toBe(false);
  });

  it("应急回退开关：GINKGO_PLUGINS_LAYOUT=flat → 跳过迁移且路径助手退回旧扁平布局", async () => {
    process.env.GINKGO_PLUGINS_LAYOUT = "flat";
    expect(isLegacyFlatLayout()).toBe(true);
    expect(appRootDir(pluginsDir, LEGACY_APP)).toBe(pluginsDir);
    expect(appNodeModulesDir(pluginsDir, LEGACY_APP)).toBe(path.join(pluginsDir, "node_modules"));
    expect(appPackageDir(pluginsDir, LEGACY_APP)).toBe(
      path.join(pluginsDir, "node_modules", "@test", "legacy-app")
    );

    const report = await migrate();
    expect(report).toMatchObject({ migrated: false, reason: "layout=flat" });
    // 旧树原样保留
    expect(fssync.existsSync(path.join(pluginsDir, "node_modules", "@test", "legacy-app"))).toBe(true);
    expect(fssync.existsSync(path.join(pluginsDir, MIGRATION_MARKER))).toBe(false);
  });
});

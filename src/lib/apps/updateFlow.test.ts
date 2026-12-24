// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPackageManager } from "./packageManager";
import {
  collectPendingRestartApps,
  compareAppVersions,
  resetPendingRestartForTesting,
} from "./appUpdater";
import { appNodeModulesDir, appPackageDir } from "./pluginTree";
import { appRegistry } from "./registry";
import { loadAppsState } from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";

// 全文件用例含真实 npm pack（并行高压下 >5s 属常态）：统一 30s 超时
vi.setConfig({ testTimeout: 30_000 });

/**
 * updatePackage 集成回归（docs/app-update-plan.md §4.3 v2 流程）：
 * stage → 版本闸/兼容/权限握手（盘上零变化）→ rename 事务 commit →
 * fresh 载入新代码 → onUpdate（失败回滚代码树）→ 配置刷新（注册表不动）。
 *
 * fixture 三个版本：v0.9.0 / v1.0.0 / v1.1.0（v1.1.0 新增权限做 delta 握手；
 * onUpdate 写 marker 文件验证 fresh 加载与迁移执行；另有 onUpdate 必抛的
 * 回滚专用版本）。
 */

const hasTool = (cmd: string, args: string[]): boolean => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const canPack = hasTool("npm", ["--version"]) && hasTool("tar", ["--version"]);

const APP_ID = "update_flow_app";
const APP_PKG = "@test/update-flow";
const MARKER = "onupdate-marker";

interface VersionFixture {
  version: string;
  tarball: string;
  /** manifest 声明的权限（打包时写入） */
  permissions: string[];
  /** onUpdate 是否抛错（回滚专用 fixture） */
  failOnUpdate: boolean;
}

describe("updatePackage（两阶段更新集成）", () => {
  const originalEnv = process.env;
  let tmpHome: string;
  let tmpFixture: string;
  let pluginsDir: string;
  let versions: Record<string, VersionFixture> = {};

  /** 打一个版本 fixture：完整 install 入口（含 onUpdate）+ 纯数据 manifestMeta */
  async function packVersion(
    version: string,
    permissions: string[],
    failOnUpdate = false,
    /** phantom 外置依赖：install.mjs 顶部静态 import 该裸说明符（R-2 验证） */
    phantomExternal?: string,
    /** manifest.version 字面量（缺省与包版本一致；传旧值制造漂移包） */
    manifestVersion?: string
  ): Promise<VersionFixture> {
    // 变体后缀防同版本 fixture 互相覆盖（v110 与 v110ext/v110drift 同版本不同内容）
    const variant = `${version.replace(/\./g, "-")}${failOnUpdate ? "-fail" : ""}${phantomExternal ? "-ext" : ""}${
      manifestVersion && manifestVersion !== version ? `-mv${manifestVersion.replace(/\./g, "-")}` : ""
    }`;
    const dir = path.join(tmpFixture, `app-${variant}`);
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: APP_PKG,
        version,
        type: "module",
        // 顶层 exports 与真实发布形态同构（npm pack 不重写 publishConfig）
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      })
    );
    const manifestLiteral = [
      "const manifest = {",
      `  id: "${APP_ID}",`,
      '  name: "更新流应用",',
      `  version: "${manifestVersion ?? version}",`,
      `  package: "${APP_PKG}",`,
      `  permissions: [${permissions.map((p) => `"${p}"`).join(", ")}],`,
      '  engines: { platform: ">=0.3.0 <0.4.0" },',
      "  clientAbi: 1,",
      "  bundledDeps: [],",
      "};",
    ].join("\n");
    await fs.writeFile(path.join(dir, "dist", "manifestMeta.js"), `exports.appManifest = ${manifestLiteral.replace("const manifest = ", "").replace(/\n/g, " ")}`);
    const updateBody = failOnUpdate
      ? 'throw new Error("迁移必抛（回滚测试）");'
      : 'const fs = await import("node:fs/promises");\n        await fs.writeFile(ctx.configDir + "/onupdate-marker", from + "->" + to);';
    await fs.writeFile(
      path.join(dir, "dist", "install.mjs"),
      [
        ...(phantomExternal ? [`import "${phantomExternal}";`] : []),
        manifestLiteral,
        "export default {",
        "  manifest,",
        '  client: { welcomeMessage: "hi" },',
        "  server: {},",
        "  manifest: { ...manifest,",
        "    lifecycle: {",
        `      onUpdate: async (ctx, from, to) => { ${updateBody} },`,
        "    },",
        "  },",
        "};",
      ].join("\n")
    );
    const dest = path.join(tmpFixture, `packed-${variant}`);
    await fs.mkdir(dest, { recursive: true });
    execFileSync("npm", ["pack", dir, "--json", "--pack-destination", dest], {
      encoding: "utf-8",
      env: { ...process.env, npm_config_cache: path.join(tmpFixture, "npm-cache") },
    });
    const filename = (await fs.readdir(dest)).find((f) => f.endsWith(".tgz"))!;
    return {
      version,
      tarball: path.join(dest, filename),
      permissions,
      failOnUpdate,
    };
  }

  /** 读盘上已安装版本 */
  const diskVersion = async () => {
    const raw = await fs.readFile(
      path.join(appPackageDir(pluginsDir, APP_PKG), "package.json"),
      "utf-8"
    );
    return (JSON.parse(raw) as { version?: string }).version;
  };

  beforeEach(async () => {
    if (!canPack) return;
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-update-home-"));
    tmpFixture = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-update-fx-"));
    process.env.GINKGO_HOME = tmpHome;
    process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
    process.env.npm_config_cache = path.join(tmpFixture, "npm-cache");
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetPendingRestartForTesting(); // 待重启集合跨用例隔离（模拟每个用例新进程）

    versions = {
      v090: await packVersion("0.9.0", ["workspace.read"]),
      v100: await packVersion("1.0.0", ["workspace.read"]),
      v110: await packVersion("1.1.0", ["workspace.read", "datasources.read"]),
      v110fail: await packVersion("1.1.0", ["workspace.read", "datasources.read"], true),
      v110ext: await packVersion(
        "1.1.0", ["workspace.read", "datasources.read"], false, "@test/ext-lib"
      ),
      v110drift: await packVersion(
        "1.1.0", ["workspace.read", "datasources.read"], false, undefined, "1.0.0"
      ),
    };
    pluginsDir = await AppPackageManager.ensurePluginsDir();
    // 安装基线 v1.0.0（声明权限 → 显式确认）
    const install = await AppPackageManager.installPackage(`file:${versions.v100.tarball}`, {
      acknowledgedPermissions: ["workspace.read"],
    });
    if (!install.success) {
      throw new Error(`基线安装失败: ${install.message}`);
    }
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpFixture, { recursive: true, force: true }).catch(() => {});
  });

  it.skipIf(!canPack)(
    "新增权限 → 409 delta 握手，盘上零变化（版本/磁盘/marker 均不动）",
    async () => {
      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("permissions_required");
      expect(result.requiredPermissions).toEqual(["datasources.read"]);
      // 盘上零变化
      expect(await diskVersion()).toBe("1.0.0");
      expect(fssync.existsSync(path.join(tmpHome, "config", MARKER))).toBe(false);
      // D2：权限留痕在 data/apps-state.json（config 只剩声明面）
      const state = await loadAppsState();
      expect(state.apps[APP_ID]?.permissions).toEqual(["workspace.read"]);
    }
  );

  it.skipIf(!canPack)(
    "更新包 manifest.version 与 package.json 漂移 → 版本身份校验拒绝（盘上不动）",
    async () => {
      // v110drift：package.json 1.1.0，manifest 字面量仍写 1.0.0——
      // 放行会让重启后的应用中心显示构建期旧版本（种子链路同款不变量）
      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110drift.tarball,
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("install_failed");
      expect(result.message).toContain("版本不一致");
      expect(result.message).toContain("1.1.0");
      // 拒绝发生在 staging 阶段（rename 事务之前）→ 盘上零变化
      expect(await diskVersion()).toBe("1.0.0");
    }
  );

  it.skipIf(!canPack)(
    "确认 delta 后更新成功：fresh 载入新代码执行 onUpdate、pendingRestart、注册表不动、权限留痕合并",
    async () => {
      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(result.success).toBe(true);
      expect(result.fromVersion).toBe("1.0.0");
      expect(result.toVersion).toBe("1.1.0");
      expect(result.pendingRestart).toBe(true);
      // 盘上新版本
      expect(await diskVersion()).toBe("1.1.0");
      // onUpdate 以 fresh 模块执行（from→to 写入 marker）
      const marker = await fs
        .readFile(path.join(tmpHome, "config", MARKER), "utf-8")
        .catch(() => null);
      expect(marker).toBe("1.0.0->1.1.0");
      // 注册表不动（进程内旧定义服务至重启——pendingRestart 语义的根基）
      expect(appRegistry.get(APP_ID)?.manifest.version).toBe("1.0.0");
      // 待重启集合：更新 commit 成功即标记（动作驱动，非版本比对）
      const pending = await collectPendingRestartApps();
      expect(pending.find((p) => p.appId === APP_ID)?.diskVersion).toBe("1.1.0");
      // 「重启」= 进程内存清空 → 徽标消失（动作驱动免疫版本来源漂移）
      resetPendingRestartForTesting();
      expect(await collectPendingRestartApps()).toEqual([]);
      // 权限留痕合并（旧 ∪ 本次确认）——D2 起在 data/apps-state.json
      const mergedState = await loadAppsState();
      expect(mergedState.apps[APP_ID]?.permissions).toEqual([
        "workspace.read",
        "datasources.read",
      ]);
      // 备份已随事务 commit 清除
      const appsEntries = await fs.readdir(path.join(pluginsDir, "apps"));
      expect(appsEntries.filter((n) => n.startsWith(".update-backup-"))).toEqual([]);
    }
  );

  it.skipIf(!canPack)(
    "同版本更新 → already_current（无 force 通道；盘上不动）",
    async () => {
      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v100.tarball,
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("already_current");
      expect(result.fromVersion).toBe("1.0.0");
      expect(result.toVersion).toBe("1.0.0");
      expect(await diskVersion()).toBe("1.0.0");
    }
  );

  it.skipIf(!canPack)(
    "降级需显式 force：无 force 拒绝、force 放行到 0.9.0",
    async () => {
      const denied = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v090.tarball,
      });
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("already_current");
      expect(denied.message).toContain("force");

      const forced = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v090.tarball,
        force: true,
      });
      expect(forced.success).toBe(true);
      expect(forced.toVersion).toBe("0.9.0");
      expect(await diskVersion()).toBe("0.9.0");
    }
  );

  it.skipIf(!canPack)(
    "onUpdate 抛错 → 代码树回滚到旧版（marker 不落、盘上版本还原）",
    async () => {
      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110fail.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("install_failed");
      expect(result.message).toContain("onUpdate");
      // 代码树已回滚（盘上版本还原 + 旧文件在位）
      expect(await diskVersion()).toBe("1.0.0");
      expect(fssync.existsSync(path.join(tmpHome, "config", MARKER))).toBe(false);
      // 备份已由 rollback 还原（无孤儿）
      const appsEntries = await fs.readdir(path.join(pluginsDir, "apps"));
      expect(appsEntries.filter((n) => n.startsWith(".update-backup-"))).toEqual([]);
    }
  );

  it.skipIf(!canPack)(
    "Tier 3 外置依赖经既有闭包解析（R-2：staging 父级 node_modules 链接 appNm）",
    async () => {
      // 既有闭包中手工放置外置模块（模拟 commit 前旧树里已有的真实依赖）
      const extDir = path.join(
        appNodeModulesDir(pluginsDir, APP_PKG), "@test", "ext-lib"
      );
      await fs.mkdir(extDir, { recursive: true });
      await fs.writeFile(
        path.join(extDir, "package.json"),
        JSON.stringify({ name: "@test/ext-lib", version: "1.0.0", type: "module", main: "index.mjs" })
      );
      await fs.writeFile(path.join(extDir, "index.mjs"), "export const ok = true;");

      const result = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110ext.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      if (!result.success) console.log("DBG-EXT:", JSON.stringify(result).slice(0, 500));
      expect(result.success).toBe(true);
      // 静态 import 成功解析 → onUpdate 执行（marker 证明新代码完整载入）
      const marker = await fs
        .readFile(path.join(tmpHome, "config", MARKER), "utf-8")
        .catch(() => null);
      expect(marker).toBe("1.0.0->1.1.0");
    }
  );

  it.skipIf(!canPack)(
    "种子应用拒绝更新；不存在应用 404",
    async () => {
      // 404
      const missing = await AppPackageManager.updatePackage("no_such_app", {});
      expect(missing.code).toBe("not_found");
      // seeded
      const { mutateAppsConfig } = await import("./appConfigServer");
      await mutateAppsConfig((cfg) => {
        const entry = cfg.apps.find((a) => a.id === APP_ID);
        if (entry) entry.seeded = true;
      });
      const seeded = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(seeded.code).toBe("seeded_rejected");
      expect(await diskVersion()).toBe("1.0.0");
    }
  );

  it("compareAppVersions：prerelease 语义（1.2.3-beta < 1.2.3；段级 numeric 优先）", () => {
    expect(compareAppVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareAppVersions("1.2.3-beta", "1.2.3")).toBeLessThan(0);
    expect(compareAppVersions("1.2.3", "1.2.3-beta")).toBeGreaterThan(0);
    expect(compareAppVersions("1.2.3-beta.2", "1.2.3-beta.10")).toBeLessThan(0);
    expect(compareAppVersions("1.2.3-alpha", "1.2.3-beta")).toBeLessThan(0);
    expect(compareAppVersions("0.9.0", "1.0.0")).toBeLessThan(0);
    expect(compareAppVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
  });
});

// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPackageManager } from "./packageManager";
import { appPackageDir, appRootDir } from "./pluginTree";
import { loadAppsConfig } from "./appConfigServer";
import { loadAppsState } from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";

// 全文件用例含真实 npm pack（并行高压下 >5s 属常态）：统一 30s 超时
vi.setConfig({ testTimeout: 30_000 });

/**
 * 安装流握手前置（stage → 409 盘上零写入 → commit）的集成回归。
 *
 * 核心场景（docs/app-update-plan.md §2 问题 1 的修复验证）：声明权限的应用
 * 在 409 permissions_required 时**盘上零落盘**——旧单段流水线「先物理落地
 * 后握手」在首装虽安全（config 无条目、孤儿包不被载入），但两阶段后这是
 * 明确不变量；后续 updatePackage（TASK-089）依赖此不变量才能安全回滚。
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

const APP_ID = "staged_flow_app";
const APP_PKG = "@test/staged-flow";

describe("安装流握手前置（staged 路径集成）", () => {
  const originalEnv = process.env;
  let tmpHome: string;
  let tmpFixture: string;
  let tarball: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-staged-home-"));
    tmpFixture = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-staged-fixture-"));
    process.env.GINKGO_HOME = tmpHome;
    // tarball 形态安装需要显式开启（与生产一致的门禁）
    process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
    // stage 内部 fetchPackageTarball 会 spawn npm pack——独立缓存避免与
    // 并行 worker 的 npm 进程争用默认 ~/.npm（EEXIST _cacache 假性失败）
    process.env.npm_config_cache = path.join(tmpFixture, "npm-cache");
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();

    // 打包带纯数据 manifest 的 fixture（声明 permissions → 必然走 409 握手）
    const dir = path.join(tmpFixture, "app");
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: APP_PKG,
        version: "1.0.0",
        type: "module",
        // 顶层 exports：宿主装载经 require.resolve(包名) 解析根出口——
        // 真实 tarball 由发布流程（write-dist-manifest → publish）写入该字段，
        // npm pack 不会重写 publishConfig，fixture 必须与发布形态同构
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      })
    );
    // 入口用 .mjs：vitest vm 桥接 require 对 .js+type-module 不走 require(esm)，
    // .mjs 才能被 require 通道加载（devAppLoader fixture 同款取舍）
    // 入口 default-export 完整应用定义（真实应用形态：宿主取 mod.default 装载）
    await fs.writeFile(
      path.join(dir, "dist", "install.mjs"),
      [
        "const manifest = {",
        `  id: "${APP_ID}",`,
        '  name: "握手前置应用",',
        '  version: "1.0.0",',
        `  package: "${APP_PKG}",`,
        '  permissions: ["datasources.read"],',
        '  engines: { platform: ">=0.3.0 <0.4.0" },',
        "  clientAbi: 1,",
        "};",
        "export default { manifest, client: { welcomeMessage: \"hi\" }, server: {} };",
      ].join("\n"));
    await fs.writeFile(
      path.join(dir, "dist", "manifestMeta.js"),
      [
        "exports.appManifest = {",
        `  id: "${APP_ID}",`,
        '  name: "握手前置应用",',
        '  version: "1.0.0",',
        `  package: "${APP_PKG}",`,
        '  permissions: ["datasources.read"],',
        '  engines: { platform: ">=0.3.0 <0.4.0" },',
        "  clientAbi: 1,",
        "  bundledDeps: [],",
        "};",
      ].join("\n")
    );
    const dest = path.join(tmpFixture, "packed");
    await fs.mkdir(dest, { recursive: true });
    execFileSync("npm", ["pack", dir, "--json", "--pack-destination", dest], {
      encoding: "utf-8",
      env: { ...process.env, npm_config_cache: path.join(tmpFixture, "npm-cache") },
    });
    const filename = (await fs.readdir(dest)).find((f) => f.endsWith(".tgz"));
    if (!filename) throw new Error("npm pack 未产出 tarball");
    tarball = path.join(dest, filename);
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpFixture, { recursive: true, force: true }).catch(() => {});
  });

  it.skipIf(!canPack)(
    "409 permissions_required 时盘上零落盘（stage 握手前置核心断言）",
    async () => {
      const result = await AppPackageManager.installPackage(`file:${tarball}`);
      expect(result.success).toBe(false);
      expect(result.code).toBe("permissions_required");
      expect(result.appId).toBe(APP_ID);
      // 握手前不执行包代码 → 409 不携带 envCheck 矩阵
      expect(result.envCheck).toBeUndefined();
      // **核心断言**：409 时插件树零落盘
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      expect(fssync.existsSync(appRootDir(pluginsDir, APP_PKG))).toBe(false);
      // apps.json 也不落条目
      const config = await loadAppsConfig();
      expect(config.apps.find((a) => a.id === APP_ID)).toBeUndefined();
    }
  );

  it.skipIf(!canPack)(
    "确认权限后重试 → commit 成功 + apps.json 权限留痕",
    async () => {
      const result = await AppPackageManager.installPackage(`file:${tarball}`, {
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(result.success).toBe(true);
      expect(result.appId).toBe(APP_ID);
      // 物理落地在位
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      expect(fssync.existsSync(appRootDir(pluginsDir, APP_PKG))).toBe(true);
      // 权限留痕（审计）——D2 起运行态在 data/apps-state.json（config 只剩声明面）
      const state = await loadAppsState();
      const entryState = state.apps[APP_ID];
      expect(entryState?.permissions).toContain("datasources.read");
      expect(entryState?.installSource).toBe("tarball");
    }
  );

  it.skipIf(!canPack)(
    "manifestMeta.version 与 package.json 漂移 → 握手前拒绝（盘上零落盘）",
    async () => {
      // 打一个漂移包：package.json 已 bump 到 2.0.0，manifestMeta 字面量仍写 1.0.0
      const driftDir = path.join(tmpFixture, "drift-app");
      await fs.mkdir(path.join(driftDir, "dist"), { recursive: true });
      await fs.writeFile(
        path.join(driftDir, "package.json"),
        JSON.stringify({
          name: APP_PKG,
          version: "2.0.0",
          type: "module",
          exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
        })
      );
      await fs.writeFile(
        path.join(driftDir, "dist", "install.mjs"),
        [
          "const manifest = {",
          `  id: "${APP_ID}",`,
          '  name: "漂移应用",',
          '  version: "1.0.0",',
          `  package: "${APP_PKG}",`,
          '  permissions: ["datasources.read"],',
          '  engines: { platform: ">=0.3.0 <0.4.0" },',
          "  clientAbi: 1,",
          "};",
          "export default { manifest, client: { welcomeMessage: \"hi\" }, server: {} };",
        ].join("\n")
      );
      await fs.writeFile(
        path.join(driftDir, "dist", "manifestMeta.js"),
        [
          "exports.appManifest = {",
          `  id: "${APP_ID}",`,
          '  name: "漂移应用",',
          '  version: "1.0.0",',
          `  package: "${APP_PKG}",`,
          '  permissions: ["datasources.read"],',
          '  engines: { platform: ">=0.3.0 <0.4.0" },',
          "  clientAbi: 1,",
          "  bundledDeps: [],",
          "};",
        ].join("\n")
      );
      const driftDest = path.join(tmpFixture, "drift-packed");
      await fs.mkdir(driftDest, { recursive: true });
      execFileSync("npm", ["pack", driftDir, "--json", "--pack-destination", driftDest], {
        encoding: "utf-8",
        env: { ...process.env, npm_config_cache: path.join(tmpFixture, "npm-cache") },
      });
      const driftFile = (await fs.readdir(driftDest)).find((f) => f.endsWith(".tgz"));
      if (!driftFile) throw new Error("npm pack 未产出漂移 tarball");

      const result = await AppPackageManager.installPackage(
        `file:${path.join(driftDest, driftFile)}`,
        { acknowledgedPermissions: ["datasources.read"] }
      );
      expect(result.success).toBe(false);
      expect(result.code).toBe("install_failed");
      expect(result.message).toContain("版本不一致");
      expect(result.message).toContain("2.0.0");
      // 拒绝发生在握手前置（commit 之前）→ 盘上零落盘
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      expect(fssync.existsSync(appRootDir(pluginsDir, APP_PKG))).toBe(false);
    }
  );

  it.skipIf(!canPack)(
    "legacy 通道（旧构建无 manifestMeta）握手失败 → rollback 还原旧版（不整树删除）",
    async () => {
      // 1. 先正常安装 v1.0.0（带 manifestMeta，staged 握手前置路径）
      const first = await AppPackageManager.installPackage(`file:${tarball}`, {
        acknowledgedPermissions: ["datasources.read"],
      });
      if (!first.success) console.log("DBG-FIRST:", JSON.stringify(first).slice(0, 400));
      expect(first.success).toBe(true);
      const pluginsDir = await AppPackageManager.ensurePluginsDir();
      const pkgJson = path.join(appPackageDir(pluginsDir, APP_PKG), "package.json");
      expect(JSON.parse(await fs.readFile(pkgJson, "utf-8")).version).toBe("1.0.0");

      // 2. 打包 v2.0.0 旧构建（无 manifestMeta.js → legacy 通道；
      //    engines 要求 >=999 → 握手必失败）
      const legacyDir = path.join(tmpFixture, "legacy-app");
      await fs.mkdir(path.join(legacyDir, "dist"), { recursive: true });
      await fs.writeFile(
        path.join(legacyDir, "package.json"),
        JSON.stringify({
          name: APP_PKG,
          version: "2.0.0",
          type: "module",
          exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
        })
      );
      await fs.writeFile(
        path.join(legacyDir, "dist", "install.mjs"),
        [
          "const manifest = {",
          `  id: "${APP_ID}",`,
          '  name: "旧构建应用",',
          '  version: "2.0.0",',
          `  package: "${APP_PKG}",`,
          '  permissions: ["datasources.read"],',
          '  engines: { platform: ">=999.0.0" },',
          "};",
          "export default { manifest, client: { welcomeMessage: \"hi\" }, server: {} };",
        ].join("\n")
      );
      const legacyDest = path.join(tmpFixture, "legacy-packed");
      await fs.mkdir(legacyDest, { recursive: true });
      execFileSync("npm", ["pack", legacyDir, "--json", "--pack-destination", legacyDest], {
        encoding: "utf-8",
        env: { ...process.env, npm_config_cache: path.join(tmpFixture, "npm-cache") },
      });
      const legacyFile = (await fs.readdir(legacyDest)).find((f) => f.endsWith(".tgz"));
      if (!legacyFile) throw new Error("npm pack 未产出 legacy tarball");

      // 3. 升级到旧构建 → legacy 后置握手 → incompatible → **还原 v1.0.0**（O-4）
      const result = await AppPackageManager.installPackage(
        `file:${path.join(legacyDest, legacyFile)}`,
        { acknowledgedPermissions: ["datasources.read"] }
      );
      expect(result.success).toBe(false);
      expect(result.code).toBe("incompatible_app");
      // 核心断言：旧版本仍在盘上（旧实现会 removeAppPackage 整树删除 → 丢应用）
      expect(JSON.parse(await fs.readFile(pkgJson, "utf-8")).version).toBe("1.0.0");
    }
  );
});
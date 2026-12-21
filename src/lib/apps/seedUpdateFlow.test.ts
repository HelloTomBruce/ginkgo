// @vitest-environment node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preinstallSeedApps } from "./seedInstaller";
import { mutateAppsConfig } from "./appConfigServer";
import { loadAppsState } from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";

// 全文件用例含真实 npm pack（并行高压下 >5s 属常态）：统一 30s 超时
vi.setConfig({ testTimeout: 30_000 });

/**
 * 种子升级通道 onUpdate 回归（docs/app-update-plan.md §7）：
 * 预置 v1.0.0 种子安装态 → seeds manifest 升到 v1.1.0 → 首启幂等预装触发
 * 重装 → onUpdate 以新种子代码执行（写 marker）→ config seedVersion 推进。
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

const SEED_ID = "seed_upd";
const SEED_PKG = "@test/seed-upd";
const MARKER = "onupdate-seed-marker";

async function packSeed(
  dir: string,
  version: string,
  failOnUpdate: boolean,
  destDir: string
): Promise<{ file: string; sha256: string }> {
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: SEED_PKG,
      version,
      type: "module",
      exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
    })
  );
  await fs.writeFile(path.join(dir, "dist", "client-runtime.global.js"), "var __GINKGO_PLUGIN__ = {};\n");
  await fs.writeFile(path.join(dir, "dist", "install.mjs"), "export default {};");
  const manifestLiteral = [
    "const manifest = {",
    `  id: "${SEED_ID}",`,
    `  version: "${version}",`,
    `  package: "${SEED_PKG}",`,
    '  permissions: ["workspace.read"],',
    '  engines: { platform: ">=0.3.0 <0.4.0" },',
    "  clientAbi: 1,",
    "  bundledDeps: [],",
    '  clientEntry: "dist/client-runtime.global.js",',
    "  lifecycle: {",
    failOnUpdate
      ? '    onUpdate: async () => { throw new Error("种子迁移必抛"); },'
      : `    onUpdate: async (ctx, from, to) => {
        const fs = await import("node:fs/promises");
        await fs.writeFile(ctx.configDir + "/${MARKER}", from + "->" + to);
      },`,
    "  },",
    "};",
  ].join("\n");
  await fs.writeFile(path.join(dir, "dist", "install.mjs"),
    `${manifestLiteral}\nexport default { manifest, client: { welcomeMessage: "hi" }, server: {} };`);
  await fs.writeFile(
    path.join(dir, "dist", "manifestMeta.js"),
    `exports.appManifest = ${manifestLiteral.replace("const manifest = ", "").replace(/\n/g, " ")}`
      .replace("lifecycle: {...},", "")
  );
  const dest = path.join(destDir, `seed-upd-${version}${failOnUpdate ? "-fail" : ""}`);
  await fs.mkdir(dest, { recursive: true });
  execFileSync("npm", ["pack", dir, "--json", "--pack-destination", dest], {
    encoding: "utf-8",
    env: { ...process.env, npm_config_cache: path.join(destDir, "npm-cache") },
  });
  const filename = (await fs.readdir(dest)).find((f) => f.endsWith(".tgz"))!;
  // seedInstaller 按 manifest.file 从 seeds 根读取——tarball 移到根
  await fs.rename(path.join(dest, filename), path.join(destDir, filename));
  const tarball = path.join(destDir, filename);
  const sha256 = createHash("sha256")
    .update(await fs.readFile(tarball))
    .digest("hex");
  return { file: filename, sha256 };
}

describe("seedInstaller onUpdate（种子升级通道）", () => {
  const originalEnv = process.env;
  let tmpHome: string;
  let tmpSeeds: string;

  beforeEach(async () => {
    if (!canPack) return;
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-seedupd-home-"));
    tmpSeeds = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-seedupd-seeds-"));
    process.env.GINKGO_HOME = tmpHome;
    process.env.GINKGO_SEEDS_DIR = tmpSeeds;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpSeeds, { recursive: true, force: true }).catch(() => {});
  });

  it.skipIf(!canPack)(
    "seedVersion 落后 → 重装触发 onUpdate（from→to 写 marker）+ seedVersion 推进",
    async () => {
      // 1. 打包 v1.1.0 新种子并布置 seeds 目录
      const seed = await packSeed(
        path.join(tmpSeeds, "fixture"), "1.1.0", false, tmpSeeds
      );
      await fs.writeFile(
        path.join(tmpSeeds, "manifest.json"),
        JSON.stringify({
          generatedAt: new Date().toISOString(),
          apps: [
            { id: SEED_ID, name: "升级种子", package: SEED_PKG, version: "1.1.0", ...seed },
          ],
        })
      );

      // 2. 预置 v1.0.0 安装态（模拟上一版种子已装）
      const appRoot = path.join(tmpHome, "plugins", "apps", "_test_seed_upd");
      const pkgDir = path.join(appRoot, "node_modules", SEED_PKG);
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, "package.json"),
        JSON.stringify({ name: SEED_PKG, version: "1.0.0" })
      );
      await mutateAppsConfig((cfg) => {
        cfg.apps.push({
          id: SEED_ID,
          name: "升级种子",
          package: SEED_PKG,
          enabled: true,
          seeded: true,
          seedVersion: "1.0.0",
        });
      });

      // 3. 首启幂等预装：判定陈旧 → 重装 + onUpdate
      const report = await preinstallSeedApps();
      expect(report?.failures ?? []).toEqual([]);
      expect(report?.installed.map((i) => i.version)).toContain("1.1.0");

      // onUpdate 以新种子代码执行（marker 写入 from→to）
      const marker = await fs
        .readFile(path.join(tmpHome, "config", MARKER), "utf-8")
        .catch(() => null);
      expect(marker).toBe("1.0.0->1.1.0");

      // seedVersion 推进（幂等判定的依据）——D2 起游标在 data/apps-state.json
      const state = await loadAppsState();
      expect(state.apps[SEED_ID]?.seedVersion).toBe("1.1.0");

      // 幂等：再次预装跳过（不再触发 onUpdate——marker 不变）
      const markerBefore = marker;
      const again = await preinstallSeedApps();
      expect(again?.skipped.map((s) => s.id)).toContain(SEED_ID);
      const markerAfter = await fs.readFile(
        path.join(tmpHome, "config", MARKER), "utf-8"
      );
      expect(markerAfter).toBe(markerBefore);
    },
    30_000
  );

  it.skipIf(!canPack)(
    "首装（无旧 seedVersion）不触发 onUpdate",
    async () => {
      const seed = await packSeed(
        path.join(tmpSeeds, "fixture"), "1.1.0", false, tmpSeeds
      );
      await fs.writeFile(
        path.join(tmpSeeds, "manifest.json"),
        JSON.stringify({
          generatedAt: new Date().toISOString(),
          apps: [
            { id: SEED_ID, name: "升级种子", package: SEED_PKG, version: "1.1.0", ...seed },
          ],
        })
      );
      const report = await preinstallSeedApps();
      expect(report?.installed.map((i) => i.version)).toContain("1.1.0");
      // 无旧版本 → 不触发 onUpdate（marker 不存在）
      const marker = await fs
        .readFile(path.join(tmpHome, "config", MARKER), "utf-8")
        .catch(() => null);
      expect(marker).toBeNull();
    },
    30_000
  );
});

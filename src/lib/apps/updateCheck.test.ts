// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkAppUpdate,
  checkAllAppUpdates,
  resetUpdateCheckCacheForTesting,
} from "./updateCheck";
import { AppPackageManager } from "./packageManager";
import { appPackageDir } from "./pluginTree";
import { mutateAppsConfig } from "./appConfigServer";
import { upsertAppState } from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * 检查更新服务回归（只读面）：npm view 查询（mock，零网络）、TTL 缓存、
 * 离线降级、跳过语义（种子/tarball）、批量并发与顺序。
 */

// npm 调用全部拦在进程外（零网络）
vi.mock("node:child_process", () => ({
  execFile: vi.fn(
    (
      _cmd: string,
      args: readonly string[],
      _opts: unknown,
      cb: (err: unknown, res?: { stdout: string }) => void
    ) => {
      const pkg = String(args[1] ?? "");
      if (pkg === "@test/offline") {
        cb(new Error("network timeout: ETIMEDOUT"));
        return;
      }
      if (pkg === "@test/gone") {
        cb({ code: 1, stderr: "npm error code E404\nnpm error 404 Not Found" });
        return;
      }
      cb(null, { stdout: JSON.stringify("2.0.0") });
    }
  ),
  execFileSync: vi.fn(),
  spawn: vi.fn(),
  fork: vi.fn(),
  exec: vi.fn(),
  spawnSync: vi.fn(),
}));

const makeApp = (over: Record<string, unknown> = {}): AppPackageDefinition => ({
  manifest: {
    id: "check_app",
    name: "检查应用",
    description: "",
    icon: "Box",
    version: "1.0.0",
    ...over,
  },
  client: { welcomeMessage: "hi", presetQueries: [] },
  server: {},
});

describe("updateCheck（检查更新，只读）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-check-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetUpdateCheckCacheForTesting();
    vi.mocked(execFile).mockClear();

    // 安装一个 registry 源应用（v1.0.0）
    const install = await AppPackageManager.installPackage("@test/check-app", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp(),
    });
    expect(install.success).toBe(true);
    // mock 安装不落盘——手动模拟已提交树（updateCheck 读盘上 package.json 事实）
    const pluginsDir = await AppPackageManager.ensurePluginsDir();
    const pkgDir = appPackageDir(pluginsDir, "@test/check-app");
    await fs.mkdir(pkgDir, { recursive: true });
    await fs.writeFile(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "@test/check-app", version: "1.0.0" })
    );
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    vi.restoreAllMocks();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("registry 源：npm view latest 高于盘上版本 → hasUpdate true", async () => {
    const info = await checkAppUpdate("check_app");
    expect(info.latestVersion).toBe("2.0.0");
    expect(info.currentVersion).toBe("1.0.0");
    expect(info.hasUpdate).toBe(true);
    expect(info.error).toBeUndefined();
  });

  it("盘上版本缺失（mock 安装）→ hasUpdate false 且不抛出", async () => {
    await AppPackageManager.installPackage("@test/nodisk", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "nodisk_app" }),
    });
    const info = await checkAppUpdate("nodisk_app");
    expect(info.currentVersion).toBeUndefined();
    expect(info.hasUpdate).toBe(false);
    expect(info.error).toBeUndefined();
  });

  it("TTL 缓存：同包重复检查不再查询 registry", async () => {
    await checkAppUpdate("check_app");
    const calls = vi.mocked(execFile).mock.calls.length;
    await checkAppUpdate("check_app");
    expect(vi.mocked(execFile).mock.calls.length).toBe(calls);
  });

  it("离线降级：error 可读、hasUpdate false、不抛出", async () => {
    // 安装一个映射到离线 fixture 的应用
    await AppPackageManager.installPackage("@test/offline", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "offline_app" }),
    });
    const info = await checkAppUpdate("offline_app");
    expect(info.hasUpdate).toBe(false);
    expect(info.error).toContain("registry");
  });

  it("失败结果短 TTL：15s 后重试（不再吃满 5 分钟成功 TTL）", async () => {
    await AppPackageManager.installPackage("@test/offline", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "offline_app" }),
    });
    vi.useFakeTimers();
    try {
      const first = await checkAppUpdate("offline_app");
      expect(first.error).toBeTruthy();
      const callsAfterFirst = vi.mocked(execFile).mock.calls.length;

      // 10s（< 15s 错误 TTL）→ 命中缓存，不再扇出
      vi.advanceTimersByTime(10_000);
      await checkAppUpdate("offline_app");
      expect(vi.mocked(execFile).mock.calls.length).toBe(callsAfterFirst);

      // 16s（> 15s 错误 TTL）→ 缓存过期，重新查询
      vi.advanceTimersByTime(6_000);
      await checkAppUpdate("offline_app");
      expect(vi.mocked(execFile).mock.calls.length).toBeGreaterThan(callsAfterFirst);
    } finally {
      vi.useRealTimers();
    }
  });

  it("E404 降级：包不存在 → 可读 error", async () => {
    await AppPackageManager.installPackage("@test/gone", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "gone_app" }),
    });
    const info = await checkAppUpdate("gone_app");
    expect(info.error).toContain("不存在");
    expect(info.hasUpdate).toBe(false);
  });

  it("批量检查：registry 源查询、tarball 源跳过、输出保持 config 顺序", async () => {
    // 追加一个 tarball 源应用
    await AppPackageManager.installPackage("@test/tar-src", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "tar_app" }),
    });
    await mutateAppsConfig((cfg) => {
      const entry = cfg.apps.find((a) => a.id === "tar_app");
      if (entry) {
        entry.package = "@test/tar-src";
      }
    });
    // D2：安装来源是运行态（install 时 mock 通道已写 registry → 显式改 tarball）
    await upsertAppState("tar_app", { installSource: "tarball" });

    const results = await checkAllAppUpdates();
    // config 首条为种子 general（缺省配置）→ skipped 而非查询
    expect(results[0].appId).toBe("general");
    expect(results[0].skipped).toContain("种子");
    const checkEntry = results.find((r) => r.appId === "check_app");
    expect(checkEntry?.hasUpdate).toBe(true);
    const tar = results.find((r) => r.appId === "tar_app");
    expect(tar?.skipped).toContain("tarball");
  });
});

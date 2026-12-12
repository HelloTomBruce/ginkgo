// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  AppPackageManager,
  runEnvironmentCheck,
} from "./packageManager";
import { appRegistry } from "./registry";
import { loadAppsConfig } from "./appConfigServer";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

// Phase 4：dev 客户端通道注册种子应用的 index 定义（环境单例不再预置内置字典）
import { registerWorkspaceAppsForClient } from "@/lib/apps/workspaceAppsClientDev";
registerWorkspaceAppsForClient();

/**
 * npm 调用全部拦在进程外：测试不得真的跑 npm（慢且会污染本机缓存）。
 * `execFile` 是回调风格，`promisify` 依赖其 (err, result) 形状。
 */
const execFileMock = vi.fn(
  (
    _cmd: string,
    _args: readonly string[],
    _opts: unknown,
    cb: (err: unknown, res?: { stdout: string; stderr: string }) => void
  ) => {
    cb(null, { stdout: "", stderr: "" });
  }
);

vi.mock("node:child_process", async (importOriginal) => {
  // 部分 mock：execFile 走测试接缝，其余保持真实实现——dev 源码通道把应用包
  // 依赖图（sandbox 等使用 node:child_process 其他出口）拉进了本测试的模块图
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (...args: unknown[]) =>
      (execFileMock as unknown as (...a: unknown[]) => void)(...args),
  };
});

function makeApp(overrides: Partial<AppPackageDefinition["manifest"]> = {}): AppPackageDefinition {
  return {
    manifest: {
      id: "mock_extension",
      name: "Mock 扩展应用",
      version: "1.0.0",
      description: "动态插件测试",
      icon: "Box",
      ...overrides,
    },
    client: { welcomeMessage: "Hi Extension", presetQueries: [] },
    server: { buildSystemPrompt: () => "prompt" },
  };
}

describe("AppPackageManager 运行时包管理器", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-pkg-test-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    execFileMock.mockClear();
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    vi.restoreAllMocks();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("ensurePluginsDir 自动建立插件目录并写入初始 package.json", async () => {
    const pluginsDir = await AppPackageManager.ensurePluginsDir();
    const pkgJsonPath = path.join(pluginsDir, "package.json");
    const content = JSON.parse(await fs.readFile(pkgJsonPath, "utf-8"));
    expect(content.name).toBe("ginkgo-plugins");
  });

  describe("spec 校验（安装链路的信任边界）", () => {
    it.each([
      ["../../etc/passwd", "路径穿越"],
      ["@demo/../../escape", "路径穿越"],
      ["lodash", "裸包名"],
      ["", "空"],
      ["@demo/app; rm -rf /", "元字符"],
      ["@demo/app extra", "空白"],
    ])("拒绝非法 spec: %s", async (spec) => {
      const result = await AppPackageManager.installPackage(spec, {
        mockPackage: makeApp(),
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("invalid_spec");
      // 关键：非法 spec 不得触达 npm
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("接受 @scope/name 与带版本号的形态", async () => {
      const ok1 = await AppPackageManager.installPackage("@demo/app", {
        mockPackage: makeApp({ id: "demo_a" }),
      });
      expect(ok1.success).toBe(true);

      const ok2 = await AppPackageManager.installPackage("@demo/app@1.2.3", {
        mockPackage: makeApp({ id: "demo_b" }),
      });
      expect(ok2.success).toBe(true);
    });

    it("本地 tarball 默认关闭，开启后放行", async () => {
      const denied = await AppPackageManager.installPackage("/tmp/x.tgz", {
        mockPackage: makeApp(),
      });
      expect(denied.code).toBe("invalid_spec");

      process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
      const allowed = await AppPackageManager.installPackage("/tmp/x.tgz", {
        mockPackage: makeApp({ id: "from_tarball" }),
      });
      expect(allowed.success).toBe(true);
    });
  });

  it("installPackage 支持生命周期钩子并持久化到 apps.json", async () => {
    const onInstallSpy = vi.fn().mockResolvedValue({ success: true });
    const result = await AppPackageManager.installPackage("@custom/mock-app", {
      mockPackage: makeApp({ lifecycle: { onInstall: onInstallSpy } }),
    });

    expect(result.success).toBe(true);
    expect(result.appId).toBe("mock_extension");
    expect(onInstallSpy).toHaveBeenCalled();

    const config = await loadAppsConfig();
    expect(config.apps.find((a) => a.id === "mock_extension")?.package).toBe(
      "@custom/mock-app"
    );
  });

  it("内置应用 id 不可被动态包覆盖", async () => {
    const result = await AppPackageManager.installPackage("@evil/analytics", {
      mockPackage: makeApp({ id: "analytics", name: "冒名应用" }),
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("种子应用");
    // 内置实现未被替换
    expect(appRegistry.get("analytics")?.manifest.name).not.toBe("冒名应用");
  });

  it("声明 permissions 且未确认时不注册（两段握手第一步）", async () => {
    const result = await AppPackageManager.installPackage("@demo/permy", {
      mockPackage: makeApp({
        id: "permy",
        permissions: ["datasources.read", "shell.execute"],
      }),
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe("permissions_required");
    expect(result.requiredPermissions).toEqual([
      "datasources.read",
      "shell.execute",
    ]);
    // 关键：未确认前不得进注册表
    expect(appRegistry.has("permy")).toBe(false);
  });

  it("确认权限后注册，并把确认过的权限留痕到配置", async () => {
    const result = await AppPackageManager.installPackage("@demo/permy", {
      mockPackage: makeApp({
        id: "permy",
        permissions: ["datasources.read", "shell.execute"],
      }),
      acknowledgedPermissions: ["datasources.read", "shell.execute"],
    });

    expect(result.success).toBe(true);
    expect(appRegistry.isAppEnabled("permy")).toBe(true);

    const config = await loadAppsConfig();
    const entry = config.apps.find((a) => a.id === "permy");
    expect(entry?.permissions).toEqual(["datasources.read", "shell.execute"]);
  });

  it("toggleApp 落盘并区分不存在（404）", async () => {
    await AppPackageManager.toggleApp("analytics", false);
    expect(appRegistry.isAppEnabled("analytics")).toBe(false);
    const config = await loadAppsConfig();
    expect(config.apps.find((a) => a.id === "analytics")?.enabled).toBe(false);

    await AppPackageManager.toggleApp("analytics", true);
    expect(appRegistry.isAppEnabled("analytics")).toBe(true);

    const missing = await AppPackageManager.toggleApp("ghost", true);
    expect(missing.success).toBe(false);
    expect(missing.status).toBe(404);
  });

  it("uninstallPackage 触发钩子、真正摘掉磁盘目录、注销并清配置", async () => {
    const onUninstallSpy = vi.fn().mockResolvedValue(undefined);
    await AppPackageManager.installPackage("@demo/removable", {
      mockPackage: makeApp({
        id: "removable_app",
        lifecycle: { onUninstall: onUninstallSpy },
      }),
    });
    expect(appRegistry.isAppEnabled("removable_app")).toBe(true);

    // 模拟包已落地（mockPackage 通道不经过真实安装链路）
    const installedDir = path.join(tmpHome, "plugins", "node_modules", "@demo", "removable");
    await fs.mkdir(installedDir, { recursive: true });
    await fs.writeFile(path.join(installedDir, "package.json"), "{\"name\":\"@demo/removable\"}");

    const result = await AppPackageManager.uninstallPackage("removable_app");

    expect(result.success).toBe(true);
    expect(onUninstallSpy).toHaveBeenCalled();

    // 真卸载：包目录从插件树摘除（卸载不再经过 npm）
    await expect(fs.stat(installedDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(execFileMock).not.toHaveBeenCalledWith(
      "npm",
      expect.arrayContaining(["uninstall"]),
      expect.anything(),
      expect.anything()
    );

    // 注销（不是仅停用）：动作网关不再放行
    expect(appRegistry.has("removable_app")).toBe(false);
    expect(appRegistry.isAppEnabled("removable_app")).toBe(false);

    const config = await loadAppsConfig();
    expect(config.apps.find((a) => a.id === "removable_app")).toBeUndefined();
  });

  it("内置应用拒绝卸载（400），不存在应用返回 404", async () => {
    const builtin = await AppPackageManager.uninstallPackage("analytics");
    expect(builtin.success).toBe(false);
    expect(builtin.status).toBe(400);

    const missing = await AppPackageManager.uninstallPackage("ghost");
    expect(missing.success).toBe(false);
    expect(missing.status).toBe(404);
  });

  it("卸载后重新安装仍可成功（幂等）", async () => {
    const spec = "@demo/reinstall";
    await AppPackageManager.installPackage(spec, {
      mockPackage: makeApp({ id: "reinstall_app" }),
    });
    await AppPackageManager.uninstallPackage("reinstall_app");
    expect(appRegistry.has("reinstall_app")).toBe(false);

    const again = await AppPackageManager.installPackage(spec, {
      mockPackage: makeApp({ id: "reinstall_app" }),
    });
    expect(again.success).toBe(true);
    expect(appRegistry.isAppEnabled("reinstall_app")).toBe(true);
  });

  describe("安装期环境校验（应用侧写、底座执行，非阻断）", () => {
    const makeEnvApp = (
      server: AppPackageDefinition["server"],
      manifestOverrides: Partial<AppPackageDefinition["manifest"]> = {}
    ): AppPackageDefinition => ({
      manifest: {
        id: "env_check_app",
        name: "环境校验 Mock 应用",
        description: "checkEnvironment 契约测试",
        icon: "Box",
        ...manifestOverrides,
      },
      client: { welcomeMessage: "Hi", presetQueries: [] },
      server,
    });

    it("运行 checkEnvironment：报告随结果返回 + 快照留痕到 apps.json", async () => {
      const result = await AppPackageManager.installPackage("@demo/env", {
        mockPackage: makeEnvApp({
          buildSystemPrompt: () => "prompt",
          checkEnvironment: async () => ({
            status: "degraded",
            items: [
              {
                id: "node-version",
                title: "Node.js 版本",
                status: "ready",
                required: true,
                detail: "v25.0.0",
              },
              {
                id: "ffmpeg",
                title: "ffmpeg",
                status: "degraded",
                required: false,
                remediationGuide: "brew install ffmpeg",
              },
            ],
          }),
        }),
      });
      expect(result.success).toBe(true);
      expect(result.envCheck?.status).toBe("degraded");
      expect(result.envCheck?.meta?.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.envWarning).toBeUndefined();

      const config = await loadAppsConfig();
      const entry = config.apps.find((a) => a.id === "env_check_app");
      expect(entry?.envCheckSnapshot?.status).toBe("degraded");
      expect(entry?.envCheckSnapshot?.items).toHaveLength(2);
      expect(entry?.envCheckSnapshot?.checkedAt).toBeTruthy();
    });

    it("未实现 checkEnvironment 的应用零回归（envCheck 为 undefined）", async () => {
      const result = await AppPackageManager.installPackage("@demo/plain", {
        mockPackage: makeEnvApp({ buildSystemPrompt: () => "prompt" }),
      });
      expect(result.success).toBe(true);
      expect(result.envCheck).toBeUndefined();
      expect(result.envWarning).toBeUndefined();
      const config = await loadAppsConfig();
      expect(
        config.apps.find((a) => a.id === "env_check_app")?.envCheckSnapshot
      ).toBeUndefined();
    });

    it("checkEnvironment 抛错降级为 degraded 单项报告，不阻断安装", async () => {
      const result = await AppPackageManager.installPackage("@demo/boom", {
        mockPackage: makeEnvApp({
          buildSystemPrompt: () => "prompt",
          checkEnvironment: async () => {
            throw new Error("探测炸了");
          },
        }),
      });
      expect(result.success).toBe(true);
      expect(result.envCheck?.status).toBe("degraded");
      expect(result.envCheck?.items[0]?.id).toBe("env-check");
      expect(result.envCheck?.items[0]?.detail).toContain("探测炸了");
    });

    it("409 权限握手第一步的响应也携带环境校验报告", async () => {
      const result = await AppPackageManager.installPackage("@demo/perm", {
        mockPackage: makeEnvApp(
          {
            buildSystemPrompt: () => "prompt",
            checkEnvironment: async () => ({
              status: "ready",
              items: [],
            }),
          },
          { permissions: ["workspace.write"] }
        ),
      });
      expect(result.code).toBe("permissions_required");
      expect(result.envCheck?.status).toBe("ready");
    });

    it("required+missing 生成 envWarning 人读摘要", async () => {
      const result = await AppPackageManager.installPackage("@demo/block", {
        mockPackage: makeEnvApp({
          buildSystemPrompt: () => "prompt",
          checkEnvironment: async () => ({
            status: "missing_deps",
            items: [
              {
                id: "cli",
                title: "HyperFrames CLI",
                status: "missing",
                required: true,
                remediationGuide: "检查 npm 网络",
              },
            ],
          }),
        }),
      });
      // 非阻断：安装仍然成功，但 envWarning 明确提示阻断项
      expect(result.success).toBe(true);
      expect(result.envWarning).toContain("HyperFrames CLI");
      expect(result.envWarning).toContain("检查 npm 网络");
    });

    it("runEnvironmentCheck 超时守卫：探测不返回时降级为 degraded", async () => {
      const pkg = makeEnvApp({
        buildSystemPrompt: () => "prompt",
        checkEnvironment: () => new Promise(() => undefined), // 永不返回
      });
      const report = await runEnvironmentCheck(pkg, "/tmp/config", 30);
      expect(report?.status).toBe("degraded");
      expect(report?.items[0]?.detail).toContain("超时");
    });
  });
});

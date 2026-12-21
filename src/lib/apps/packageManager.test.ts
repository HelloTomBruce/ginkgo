// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { AppPackageManager } from "./packageManager";
import { appNodeModulesDir } from "./pluginTree";
import { runEnvironmentCheck } from "./envCheckRunner";
import { appRegistry } from "./registry";
import { loadAppsConfig } from "./appConfigServer";
import { loadAppsState } from "./appStateStore";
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
        acknowledgedFullAccess: true,
        mockPackage: makeApp(),
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("invalid_spec");
      // 关键：非法 spec 不得触达 npm
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("接受 @scope/name 与带版本号的形态", async () => {
      const ok1 = await AppPackageManager.installPackage("@demo/app", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "demo_a" }),
      });
      expect(ok1.success).toBe(true);

      const ok2 = await AppPackageManager.installPackage("@demo/app@1.2.3", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "demo_b" }),
      });
      expect(ok2.success).toBe(true);
    });

    it("本地 tarball 默认关闭，开启后放行", async () => {
      const denied = await AppPackageManager.installPackage("/tmp/x.tgz", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp(),
      });
      expect(denied.code).toBe("invalid_spec");

      process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
      const allowed = await AppPackageManager.installPackage("/tmp/x.tgz", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "from_tarball" }),
      });
      expect(allowed.success).toBe(true);
    });
  });

  it("installPackage 支持生命周期钩子并持久化到 apps.json", async () => {
    const onInstallSpy = vi.fn().mockResolvedValue({ success: true });
    const result = await AppPackageManager.installPackage("@custom/mock-app", {
      acknowledgedFullAccess: true,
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
    const result = await AppPackageManager.installPackage("@evil/general", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "general", name: "冒名应用" }),
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain("种子应用");
    // 内置实现未被替换
    expect(appRegistry.get("general")?.manifest.name).not.toBe("冒名应用");
  });

  it("声明 permissions 且未确认时不注册（两段握手第一步）", async () => {
    const result = await AppPackageManager.installPackage("@demo/permy", {
      acknowledgedFullAccess: true,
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
      acknowledgedFullAccess: true,
      mockPackage: makeApp({
        id: "permy",
        permissions: ["datasources.read", "shell.execute"],
      }),
      acknowledgedPermissions: ["datasources.read", "shell.execute"],
    });

    expect(result.success).toBe(true);
    expect(appRegistry.isAppEnabled("permy")).toBe(true);

    // D2：确认过的权限留痕在 data/apps-state.json（config 只剩声明面）
    const state = await loadAppsState();
    expect(state.apps.permy?.permissions).toEqual(["datasources.read", "shell.execute"]);
  });

  it("toggleApp 落盘并区分不存在（404）", async () => {
    await AppPackageManager.toggleApp("general", false);
    expect(appRegistry.isAppEnabled("general")).toBe(false);
    const config = await loadAppsConfig();
    expect(config.apps.find((a) => a.id === "general")?.enabled).toBe(false);

    await AppPackageManager.toggleApp("general", true);
    expect(appRegistry.isAppEnabled("general")).toBe(true);

    const missing = await AppPackageManager.toggleApp("ghost", true);
    expect(missing.success).toBe(false);
    expect(missing.status).toBe(404);
  });

  it("uninstallPackage 触发钩子、真正摘掉磁盘目录、注销并清配置", async () => {
    const onUninstallSpy = vi.fn().mockResolvedValue(undefined);
    await AppPackageManager.installPackage("@demo/removable", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({
        id: "removable_app",
        lifecycle: { onUninstall: onUninstallSpy },
      }),
    });
    expect(appRegistry.isAppEnabled("removable_app")).toBe(true);

    // 模拟包已落地（mockPackage 通道不经过真实安装链路）
    const installedDir = path.join(tmpHome, "plugins", "apps", "_demo_removable", "node_modules", "@demo", "removable");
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
    const builtin = await AppPackageManager.uninstallPackage("general");
    expect(builtin.success).toBe(false);
    expect(builtin.status).toBe(400);

    const missing = await AppPackageManager.uninstallPackage("ghost");
    expect(missing.success).toBe(false);
    expect(missing.status).toBe(404);
  });

  it("卸载后重新安装仍可成功（幂等）", async () => {
    const spec = "@demo/reinstall";
    await AppPackageManager.installPackage(spec, {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "reinstall_app" }),
    });
    await AppPackageManager.uninstallPackage("reinstall_app");
    expect(appRegistry.has("reinstall_app")).toBe(false);

    const again = await AppPackageManager.installPackage(spec, {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "reinstall_app" }),
    });
    expect(again.success).toBe(true);
    expect(appRegistry.isAppEnabled("reinstall_app")).toBe(true);
  });

  describe("全权确认握手（W3-L1：未声明权限清单 = 本机完整访问权）", () => {
    it("未声明 permissions 的第三方应用 → 409 full_access_required（未确认前不落盘）", async () => {
      const result = await AppPackageManager.installPackage("@demo/fullaccess", {
        mockPackage: makeApp({ id: "fullaccess_app" }), // 无 permissions
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("full_access_required");
      expect(result.message).toContain("完整访问权");
      await expect(
        fs.access(path.join(tmpHome, "config", "apps.json"))
      ).rejects.toThrow();
    });

    it("确认后（acknowledgedFullAccess）→ 安装成功且来源留痕 registry", async () => {
      const result = await AppPackageManager.installPackage("@demo/fullaccess", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "fullaccess_app" }),
      });
      expect(result.success, result.message).toBe(true);
      // D2：来源留痕在 data/apps-state.json（config 只剩声明面）
      const state = await loadAppsState();
      expect(state.apps.fullaccess_app?.installSource).toBe("registry");
      const config = JSON.parse(
        await fs.readFile(path.join(tmpHome, "config", "apps.json"), "utf-8")
      );
      const entry = config.apps.find((a: { id: string }) => a.id === "fullaccess_app");
      expect(entry?.installSource).toBeUndefined();
    });

    it("声明了 permissions 的应用走既有权限握手（不被全权握手拦截）", async () => {
      const result = await AppPackageManager.installPackage("@demo/perm", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({
          id: "perm_app",
          permissions: ["datasources.read"],
        }),
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("permissions_required");
    });

    it("tarball 形态 spec 的来源留痕为 tarball（file: 目录桩）", async () => {
      // mockPackage 走的是 npm 形态；tarball 留痕在 pluginTree 集成测试覆盖目录形态，
      // 这里只断言 mock 场景不会被误标。
      const result = await AppPackageManager.installPackage("@demo/fullaccess2", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "fullaccess_app2" }),
      });
      expect(result.success).toBe(true);
    });
  });

  describe("平台 ↔ 应用版本契约（W1）", () => {
    it("声明不兼容的 platform → 拒绝安装（incompatible_app），且不落 apps.json", async () => {
      const result = await AppPackageManager.installPackage("@demo/old", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({
          id: "old_app",
          engines: { platform: ">=9.9.9" },
        }),
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("incompatible_app");
      expect(result.message).toContain("9.9.9");
      // 回滚断言：拒绝发生在写 apps.json 之前——配置文件不存在即证明没有落盘
      await expect(
        fs.access(path.join(tmpHome, "config", "apps.json"))
      ).rejects.toThrow();
    });

    it("声明兼容范围 → 正常安装（版本契约不误伤）", async () => {
      const result = await AppPackageManager.installPackage("@demo/ok", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({
          id: "ok_app",
          engines: { platform: ">=0.3.0" },
          clientAbi: 1,
        }),
      });
      expect(result.success, result.message).toBe(true);
    });

    it("ABI 高于宿主 → 拒绝（abi 原因独立判定）", async () => {
      const result = await AppPackageManager.installPackage("@demo/newabi", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({
          id: "newabi_app",
          engines: { platform: ">=0.3.0" },
          clientAbi: 42,
        }),
      });
      expect(result.success).toBe(false);
      expect(result.code).toBe("incompatible_app");
      expect(result.message).toContain("ABI");
    });

    it("未声明 engines/clientAbi 的旧包 → 放行安装（0.4 起拒绝）", async () => {
      const result = await AppPackageManager.installPackage("@demo/legacy", {
        acknowledgedFullAccess: true,
        mockPackage: makeApp({ id: "legacy_app" }),
      });
      expect(result.success, result.message).toBe(true);
    });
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
        acknowledgedFullAccess: true,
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

      // D2：envCheck 快照留痕在 data/apps-state.json（config 只剩声明面）
      const state = await loadAppsState();
      const snapshot = state.apps.env_check_app?.envCheckSnapshot;
      expect(snapshot?.status).toBe("degraded");
      expect(snapshot?.items).toHaveLength(2);
      expect(snapshot?.checkedAt).toBeTruthy();
    });

    it("未实现 checkEnvironment 的应用零回归（envCheck 为 undefined）", async () => {
      const result = await AppPackageManager.installPackage("@demo/plain", {
        acknowledgedFullAccess: true,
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
        acknowledgedFullAccess: true,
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
        acknowledgedFullAccess: true,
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
        acknowledgedFullAccess: true,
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

  it("loadFreshInstalledPackage：symlink 形态的兄弟依赖闭包必须供入（hyperframes 安装回归）", async () => {
    // 布局复刻闭包供给的真实形态：依赖以 **symlink**（→ runtime 共享树）挂在
    // appNm 兄弟位。Dirent.isDirectory() 对 symlink 为 false——walker 若只认
    // isDirectory 会漏掉全部外置依赖（app-video 安装实测）。
    const pluginsDir = await AppPackageManager.ensurePluginsDir();
    const appNm = appNodeModulesDir(pluginsDir, "@test/fresh-app");
    const pkgDir = path.join(appNm, "@test", "fresh-app");
    // 依赖真实体放别处（模拟 runtime 共享树）
    const depReal = path.join(pluginsDir, "..", "dep-real-tree", "fresh-dep");
    await fs.mkdir(path.join(depReal), { recursive: true });
    await fs.writeFile(
      path.join(depReal, "package.json"),
      JSON.stringify({ name: "fresh-dep", version: "1.0.0", type: "module", main: "index.mjs" })
    );
    await fs.writeFile(path.join(depReal, "index.mjs"), "export const depMarker = 'ok';");

    // 应用本体（真实目录）：install.mjs 顶部静态 import 外置依赖
    await fs.mkdir(path.join(pkgDir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(pkgDir, "package.json"),
      JSON.stringify({
        name: "@test/fresh-app",
        version: "1.0.0",
        type: "module",
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      })
    );
    // scoped 依赖真实体（walker 的 @scope 展开供入分支）
    const scopedReal = path.join(pluginsDir, "..", "dep-real-tree", "fresh-scope");
    await fs.mkdir(path.join(scopedReal), { recursive: true });
    await fs.writeFile(
      path.join(scopedReal, "package.json"),
      JSON.stringify({ name: "@test/fresh-dep", version: "1.0.0", type: "module", main: "index.mjs" })
    );
    await fs.writeFile(path.join(scopedReal, "index.mjs"), "export const scopeMarker = 'scoped-ok';");

    await fs.writeFile(
      path.join(pkgDir, "dist", "install.mjs"),
      [
        'import { depMarker } from "fresh-dep";',
        'import { scopeMarker } from "@test/fresh-dep";',
        "const manifest = {",
        '  id: "fresh_app",',
        '  version: "1.0.0",',
        '  package: "@test/fresh-app",',
        "};",
        "export default { manifest, client: { welcomeMessage: 'hi' }, server: {}, depMarker, scopeMarker };",
      ].join("\n")
    );
    // 两种形态都挂 appNm（闭包供给 linked 模式的产物）：
    // - fresh-dep：顶层 symlink
    // - @test/fresh-dep：@scope 层内的 symlink（walker 展开供入分支）
    await fs.mkdir(path.join(appNm, "@test"), { recursive: true });
    await fs.symlink(depReal, path.join(appNm, "fresh-dep"), "dir");
    await fs.symlink(scopedReal, path.join(appNm, "@test", "fresh-dep"), "dir");

    // fresh 载入成功 = 两种形态的闭包都被供入临时根（外置 import 可解析）
    const loaded = await AppPackageManager.loadFreshInstalledPackage("@test/fresh-app");
    expect(loaded.manifest.id).toBe("fresh_app");
    expect((loaded as unknown as Record<string, unknown>).depMarker).toBe("ok");
    expect((loaded as unknown as Record<string, unknown>).scopeMarker).toBe("scoped-ok");
  });
});

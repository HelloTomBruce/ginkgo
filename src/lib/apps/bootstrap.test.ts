// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  bootstrapApps,
  getAppLoadFailure,
  getAppsBootstrapReport,
  resetAppsBootstrapForTesting,
} from "./bootstrap";
import { appRegistry } from "./registry";
import { saveAppsConfig } from "./appConfigServer";
import { AppPackageManager } from "./packageManager";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetDevLinksForTesting, listDevLinks } from "./devLinks";

/**
 * 引导期的 D1 自愈会去 registry 取包；单元测试必须与网络隔离（否则在满负载的
 * 全量跑里会踩测试超时）。这里让"重装"立即失败，断言仍覆盖「失败原因可查询」。
 */
vi.mock("./pluginTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pluginTree")>();
  return {
    ...actual,
    installAppPackage: async () => ({
      ok: false,
      code: "fetch_failed" as const,
      message: "测试环境不联网：跳过自愈重装",
    }),
  };
});

/**
 * 启动引导的核心承诺（对应 R1 / R3）：
 *   1. 磁盘配置是唯一事实来源——引导后注册表与之对齐；
 *   2. 已安装的第三方应用重启后重新注册（安装不等于一次性有效）；
 *   3. 单个应用载入失败不阻断引导，失败原因可被查询；
 *   4. 幂等单飞（dev 热重载 / 多入口调用不会重复注册）。
 */
/**
 * 夹具用 **CJS**（`module.exports`）而不是 ESM。
 *
 * 原因：`createRequire` 在 vitest 的 vm 沙箱里不会走 Node 的 require(esm) 通道，
 * 对 `.mjs` 会尝试按 CJS 解析并抛 SyntaxError（CI 上就是这样红的，本地 Node 25
 * 的 require(esm) 掩盖了它）。CJS 夹具在任何 Node 版本与沙箱里都稳定；
 * ESM 入口的加载策略由 `appSpec.test.ts` 单独覆盖（不可用时跳过）。
 */
const FAKE_APP_SOURCE = `
module.exports = {
  manifest: {
    id: "demo",
    name: "演示插件",
    version: "1.0.0",
    description: "启动引导测试用",
    icon: "Bot",
    // 0.4 收紧：合法应用必须声明兼容字段
    engines: { platform: ">=0.3.0 <0.5.0" },
    clientAbi: 1,
  },
  client: { welcomeMessage: "hi", presetQueries: [] },
  server: { buildSystemPrompt: () => "demo prompt" },
};
`;

describe("应用启动引导 bootstrapApps", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  async function writeConfig(apps: Array<Record<string, unknown>>) {
    await saveAppsConfig({ apps } as never);
  }

  async function installFakePackage(packageName: string) {
    const dir = path.join(
      tmpHome,
      "plugins",
      "node_modules",
      ...packageName.split("/")
    );
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify(
        {
          name: packageName,
          version: "1.0.0",
          main: "index.cjs",
        },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(path.join(dir, "index.cjs"), FAKE_APP_SOURCE, "utf-8");
  }

  beforeEach(async () => {
    process.env = { ...originalEnv };
    // realpath：macOS /var → /private/var，dev-link 加载器按 realpath 记录 appRoot，
    // 断言与 fixture 路径必须同源
    tmpHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-bootstrap-")));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetDevLinksForTesting();
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetDevLinksForTesting();
    vi.restoreAllMocks();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("磁盘配置为唯一事实来源：引导后启用态与顺序与配置一致", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      { id: "demo", package: "@demo/app", enabled: false, builtin: false },
      { id: "ghost", package: "@ghost/missing", enabled: true, builtin: false },
    ]);

    await bootstrapApps();

    expect(appRegistry.list().map((a) => a.manifest.id)).toEqual([
      "general",
    ]);
    // ghost 不在 dev/install 通道（包不存在）→ 未注册，启用态不影响
    expect(appRegistry.isAppEnabled("ghost")).toBe(false);
    // demo 已安装但停用 → 停用态仍在注册表（initFromConfig 语义），list() 不含
    expect(appRegistry.get("demo")).toBeDefined();
    expect(appRegistry.isAppEnabled("demo")).toBe(false);
    expect(getAppsBootstrapReport()?.storageRoot).toBe(tmpHome);

    // Phase 4 server 富化：bootstrap 后注册表内每个应用自带全量 server
    // （runtimeServers 透传的前提）；client 为纯数据投影（安装形态语义）——
    // dev 的组件侧由 workspaceAppsClientDev 在浏览器注册（registry.test 覆盖）
    const general = appRegistry.get("general");
    expect(general?.server.getTools).toBeTypeOf("function");
    expect(general?.server.buildSystemPrompt).toBeTypeOf("function");
    // demo 被 disable → 停用态仍在注册表（initFromConfig 语义），但 list() 不含
    expect(appRegistry.get("demo")).toBeDefined();
    expect(appRegistry.isAppEnabled("demo")).toBe(false);
  });

  it("已安装的第三方应用在重启后重新注册（安装不等于一次性有效）", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      { id: "demo", package: "@demo/app", enabled: true, builtin: false },
    ]);

    const report = await bootstrapApps();

    expect(report.failures).toEqual([]);
    expect(report.registeredAppIds).toContain("demo");
    expect(appRegistry.has("demo")).toBe(true);
    expect(appRegistry.isAppEnabled("demo")).toBe(true);
    expect(appRegistry.getEnabled("demo")?.manifest.name).toBe("演示插件");
  });

  it("单个应用载入失败不阻断引导，失败原因可查询", async () => {
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      { id: "ghost", package: "@ghost/missing", enabled: true, builtin: false },
    ]);

    const report = await bootstrapApps();

    // 引导本身成功、内置应用照常在位
    expect(appRegistry.isAppEnabled("general")).toBe(true);
    expect(report.registeredAppIds).not.toContain("ghost");
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].id).toBe("ghost");
    expect(getAppLoadFailure("ghost")).toContain("无法在插件目录解析包");
  });

  it("配置声明的 id 与包 manifest.id 不一致时拒绝注册（防冒名）", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      // 配置写 demo2，但包内 manifest.id 是 demo
      { id: "demo2", package: "@demo/app", enabled: true, builtin: false },
    ]);

    const report = await bootstrapApps();

    expect(appRegistry.has("demo2")).toBe(false);
    expect(report.failures[0].message).toContain("不一致");
  });

  it("第三方包不得占用种子 id（防覆盖平台能力）", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      // builtin:false 但 id 与种子 general 冲突（重复 id 条目）
      { id: "general", package: "@demo/app", enabled: true, builtin: false },
    ]);

    const report = await bootstrapApps();

    // 种子 general 仍是 dev/install 实现
    expect(appRegistry.get("general")?.manifest.name).not.toBe("演示插件");
    expect(report.failures.some((f) => f.message.includes("重复 id 条目"))).toBe(
      true
    );
  });

  it("幂等单飞：重复调用复用同一 Promise，只解析一次包", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      { id: "demo", package: "@demo/app", enabled: true, builtin: false },
    ]);

    const resolveSpy = vi.spyOn(AppPackageManager, "resolveInstalledPackage");

    const p1 = bootstrapApps();
    const p2 = bootstrapApps();
    expect(p1).toBe(p2);

    await Promise.all([p1, p2]);
    await bootstrapApps();

    expect(resolveSpy).toHaveBeenCalledTimes(1);
  });

  it("配置损坏时降级引导：仍注册内置应用并记录告警", async () => {
    const configPath = path.join(tmpHome, "config", "apps.json");
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, "{ broken", "utf-8");

    const report = await bootstrapApps();

    expect(report.warning).toContain("损坏");
    expect(report.registeredAppIds).toContain("general");
    expect(appRegistry.isAppEnabled("general")).toBe(true);
  });

  // ---------- dev-link 通道（GINKGO_DEV_APPS=1） ----------

  /** 写一个构建产物形态的 linked 应用 fixture（ESM install.mjs，可直接 import） */
  async function writeLinkedApp(
    dir: string,
    appId: string,
    options?: { clientEntry?: string; writeClient?: boolean }
  ): Promise<string> {
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    const manifest: Record<string, unknown> = {
      id: appId,
      name: `Linked ${appId}`,
      version: "0.1.0",
      description: "dev-link fixture",
      icon: "Bot",
      package: `@scope/app-${appId}`,
      // 0.4 兑现收紧：未声明兼容字段的链接应用拒绝装载
      engines: { platform: ">=0.3.0 <0.5.0" },
      clientAbi: 1,
    };
    if (options?.clientEntry) manifest.clientEntry = options.clientEntry;
    await fs.writeFile(
      path.join(dir, "dist", "install.mjs"),
      `export default { manifest: ${JSON.stringify(manifest)}, client: { welcomeMessage: "linked", presetQueries: [] }, server: {} };`
    );
    if (options?.writeClient && options.clientEntry) {
      await fs.writeFile(
        path.join(dir, "dist", path.basename(options.clientEntry)),
        "var __GINKGO_PLUGIN__ = {}; __GINKGO_PLUGIN__;"
      );
    }
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: `@scope/app-${appId}`,
        type: "module",
        publishConfig: {
          exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
        },
      })
    );
    return dir;
  }

  it("dev 关闭（默认）：即使存在 GINKGO_DEV_APP_PATHS 也不加载链接应用", async () => {
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-app"), "linkedapp");
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    await bootstrapApps();

    expect(appRegistry.has("linkedapp")).toBe(false);
    expect(listDevLinks()).toHaveLength(0);
  });

  it("dev 开启：临时路径链接应用注册成功，manifest/package 一致", async () => {
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-app"), "linkedapp");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const report = await bootstrapApps();

    expect(appRegistry.has("linkedapp")).toBe(true);
    expect(appRegistry.getEnabled("linkedapp")?.manifest.name).toBe("Linked linkedapp");
    expect(report.devLinks).toEqual({ ready: 1, failed: 0, source: "env" });
  });

  it("dev 开启：linked 覆盖同 id 已安装非种子应用，卸载配置不动", async () => {
    await installFakePackage("@demo/app");
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, builtin: true },
      { id: "demo", package: "@demo/app", enabled: true, builtin: false },
    ]);
    // fixture 的 linked manifest.id 必须与已安装 id 一致：直接写 demo id
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-demo"), "demo");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const report = await bootstrapApps();

    expect(appRegistry.getEnabled("demo")?.manifest.name).toBe("Linked demo");
    expect(appRegistry.getEnabled("demo")?.client.welcomeMessage).toBe("linked");
    const record = listDevLinks().find((r) => r.appId === "demo");
    expect(record?.overrideInstalled).toBe(true);
    // 安装目录与配置都没动
    expect(report.failures).toHaveLength(0);
  });

  it("dev 开启：链接 id 命中种子应用 → 拒绝覆盖、种子态零变更并引导换 id（G10/DEC-1798179612172）", async () => {
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, seeded: true },
    ]);
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-general"), "general");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const report = await bootstrapApps();

    // G10（DEC-1798179612172-6b8f5e）：种子目录 id 受保护，dev-link 不得覆盖
    // （种子身份不可冒充）——注册被拒绝，种子实现保持原样
    expect(appRegistry.getEnabled("general")?.manifest.name).not.toBe("Linked general");
    const record = listDevLinks().find((r) => r.appRoot === linkDir);
    expect(record?.status).toBe("error");
    expect(record?.error).toContain("manifest.id");
    expect(record?.error).toContain("DEC-1798179612172");
    // 拒绝不是应用载入失败（dev-link 通道自有诊断面）；config 种子标记不动
    expect(report.failures).toHaveLength(0);
    expect(report.devLinks?.failed).toBe(1);
  });

  it("dev 开启：两个链接同 id 冲突 → 都不注册且可诊断", async () => {
    const dirA = await writeLinkedApp(path.join(tmpHome, "link-a"), "clash");
    const dirB = await writeLinkedApp(path.join(tmpHome, "link-b"), "clash");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([dirA, dirB]);

    await bootstrapApps();

    expect(appRegistry.has("clash")).toBe(false);
    const errors = listDevLinks().filter((r) => r.status === "error");
    expect(errors).toHaveLength(2);
    expect(errors.every((r) => r.error?.includes("冲突"))).toBe(true);
  });

  it("dev 开启：持久链接（config/dev-apps.json）在无临时路径时生效", async () => {
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-saved"), "savedapp");
    const configFile = path.join(tmpHome, "config", "dev-apps.json");
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.writeFile(
      configFile,
      JSON.stringify({ version: 1, links: [{ path: linkDir, addedAt: "2026-12-15T00:00:00.000Z" }] })
    );
    process.env.GINKGO_DEV_APPS = "1";

    const report = await bootstrapApps();

    expect(appRegistry.has("savedapp")).toBe(true);
    expect(report.devLinks?.source).toBe("config");
  });
  // ===== C8 升级路径端到端（research 清单）：旧 config 运行态字段 → 启动迁移 =====
  it("启动即迁移：旧 config/apps.json 的运行态字段迁入 apps-state 且声明面清洗、注册不受影响", async () => {
    // 旧形态：config/apps.json 条目携带运行态字段（seedVersion/envCheckSnapshot/
    // installSource/permissions——0.4 前的写面）
    await installFakePackage("@demo/app");
    await writeConfig([
      {
        id: "demo",
        package: "@demo/app",
        enabled: true,
        seedVersion: "0.4.0",
        envCheckSnapshot: { ok: true, items: [] },
        installSource: "registry",
        permissions: ["workspace.read"],
      },
    ]);
    // 确保迁移前 apps-state 为空态（升级起点）
    await fs.rm(path.join(tmpHome, "apps-state.json"), { force: true });

    await bootstrapApps();

    // 运行态字段已迁入 state（存储布局：<GINKGO_HOME>/data/apps-state.json）
    const state = JSON.parse(
      await fs.readFile(path.join(tmpHome, "data", "apps-state.json"), "utf-8"),
    );
    const entry = state.apps.demo;
    expect(entry).toBeDefined();
    expect(entry.seedVersion).toBe("0.4.0");
    expect(entry.installSource).toBe("registry");
    expect(entry.permissions).toEqual(["workspace.read"]);
    expect(entry.envCheckSnapshot).toEqual({ ok: true, items: [] });

    // 声明面清洗：config/apps.json 不再携带运行态字段
    const config = JSON.parse(
      await fs.readFile(path.join(tmpHome, "config", "apps.json"), "utf-8"),
    );
    const configEntry = config.apps.find((a: { id: string }) => a.id === "demo");
    for (const key of ["seedVersion", "envCheckSnapshot", "installSource", "permissions"]) {
      expect(configEntry?.[key], `config 残留运行态字段 ${key}`).toBeUndefined();
    }

    // 幂等：二次启动零迁移（重复迁移 = 升级路径不收敛）
    const before = JSON.stringify(state);
    await bootstrapApps();
    const state2 = JSON.parse(
      await fs.readFile(path.join(tmpHome, "data", "apps-state.json"), "utf-8"),
    );
    expect(JSON.stringify(state2.apps.demo)).toBe(
      JSON.stringify(JSON.parse(before).apps.demo),
    );
  });
});

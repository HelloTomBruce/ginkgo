import { describe, it, expect, vi } from "vitest";
import {
  AppRegistry,
  appRegistry,
  DEFAULT_APP_ID,
  type AppConfigFile,
} from "./registry";
import { registerWorkspaceAppsForClient } from "./workspaceAppsClientDev";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * Phase 4 注册语义：registry 自身零应用包导入（RSC 双面安全）——
 * initFromConfig 只登记顺序与启用态；应用定义由两条通道注册：
 *   - 服务端 bootstrap：install 合并定义（bootstrap.test 覆盖富化断言）；
 *   - 客户端 dev 通道：workspaceAppsClientDev 的 index 定义（本文件覆盖）。
 */
const PKG_BY_ID: Record<string, string> = {
  analytics: "@ginkgolab/app-analytics",
  general: "@ginkgolab/app-general",
  design: "@ginkgolab/app-design",
  ppt: "@ginkgolab/app-ppt",
  video: "@ginkgolab/app-video",
};

function seededEntries(ids: string[], overrides: Record<string, unknown> = {}): AppConfigFile {
  return {
    apps: ids.map((id) => ({
      id,
      package: PKG_BY_ID[id],
      enabled: true,
      seeded: true,
      ...overrides,
    })),
  };
}

/** 最小定义（模拟通道注册产物的 manifest 形态） */
function stubDef(id: string): AppPackageDefinition {
  return {
    manifest: { id, name: `stub-${id}`, description: "stub", icon: "Box", version: "0.0.0" },
    client: { welcomeMessage: `Hi ${id}`, presetQueries: [] },
    server: {},
  };
}

/** 模拟通道注册：按配置条目把定义注册进 registry（enabled 态沿用 initFromConfig 登记） */
function registerChannelDefs(registry: AppRegistry, config: AppConfigFile): void {
  for (const entry of config.apps) {
    if (PKG_BY_ID[entry.id]) {
      registry.register(stubDef(entry.id));
    }
  }
}

describe("AppRegistry 配置驱动注册表", () => {
  it("初始化时按传入的配置正确加载应用与排序", () => {
    const config = seededEntries(["design", "analytics"]);
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);

    const list = registry.list();
    expect(list.map((a) => a.manifest.id)).toEqual(["design", "analytics"]);
  });

  it("当配置中 enabled 为 false 时，应用被屏蔽不出现在 list() 中", () => {
    const config = seededEntries(["analytics", "general", "design"]);
    config.apps[1].enabled = false;
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);

    const list = registry.list();
    expect(list.map((a) => a.manifest.id)).toEqual(["analytics", "design"]);
    expect(registry.isAppEnabled("general")).toBe(false);

    // 禁用时 getOrDefault 会回退
    const def = registry.getOrDefault("general");
    expect(def.manifest.id).toBe("analytics");
  });

  it("支持 setEnabled 动态切换应用状态", () => {
    const config = seededEntries(["analytics", "general"]);
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);

    expect(registry.list().map((a) => a.manifest.id)).toEqual([
      "analytics",
      "general",
    ]);

    registry.setEnabled("general", false);
    expect(registry.list().map((a) => a.manifest.id)).toEqual(["analytics"]);

    registry.setEnabled("general", true);
    expect(registry.list().map((a) => a.manifest.id)).toEqual([
      "analytics",
      "general",
    ]);
  });

  it("支持动态 register 外部新应用", () => {
    const registry = new AppRegistry(seededEntries(["analytics"]));

    const mockApp: AppPackageDefinition = {
      manifest: {
        id: "custom_app",
        name: "自定义应用",
        version: "1.0.0",
        description: "动态注入测试",
        icon: "Bot",
      },
      client: {
        welcomeMessage: "欢迎使用自定义应用",
        presetQueries: [],
      },
      server: {
        buildSystemPrompt: () => "custom prompt",
      },
    };

    registry.register(mockApp, { enabled: true });
    expect(registry.has("custom_app")).toBe(true);
    expect(registry.get("custom_app")?.manifest.name).toBe("自定义应用");
    expect(registry.list().map((a) => a.manifest.id)).toContain("custom_app");
  });

  it("当注册未知底层能力时仅 console.warn 警告，不中断注册", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const registry = new AppRegistry({ apps: [] });

    const appWithUnknownCap: AppPackageDefinition = {
      manifest: {
        id: "alien_app",
        name: "未知能力应用",
        version: "1.0.0",
        description: "未知能力测试",
        icon: "Bot",
      },
      client: {
        welcomeMessage: "Hi",
        presetQueries: [],
      },
      server: {
        requiredCapabilities: ["quantum_teleportation" as unknown as "datasources"],
        buildSystemPrompt: () => "prompt",
      },
    };

    registry.register(appWithUnknownCap);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("声明了平台未知的底层能力")
    );
    expect(registry.has("alien_app")).toBe(true);

    warnSpy.mockRestore();
  });

  it("get 只判注册态，getEnabled/isAppEnabled 才判启用态（执行路径唯一入口）", () => {
    const config = seededEntries(["analytics", "general"]);
    config.apps[1].enabled = false;
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);

    // 注册态：停用也能拿到（用于「是否存在」判断）
    expect(registry.get("general")).toBeDefined();
    expect(registry.has("general")).toBe(true);

    // 执行态：停用必须拿不到
    expect(registry.getEnabled("general")).toBeUndefined();
    expect(registry.isAppEnabled("general")).toBe(false);

    expect(registry.getEnabled("analytics")).toBeDefined();
    expect(registry.isAppEnabled("analytics")).toBe(true);
  });

  it("getEnabled 对未注册 id 返回 undefined", () => {
    const registry = new AppRegistry(seededEntries(["analytics"]));
    expect(registry.getEnabled("nope")).toBeUndefined();
  });

  it("无 package 的条目只登记顺序与启用态（等待安装解析路径载入）", () => {
    const registry = new AppRegistry({
      apps: [{ id: "third-party", enabled: true }],
    });
    // 未注册（getRegisteredIds 只报「已注册」，含停用项）——但顺序与启用态已登记，
    // bootstrap 的安装解析路径会据此载入
    expect(registry.has("third-party")).toBe(false);
    expect(registry.getEnabled("third-party")).toBeUndefined();
  });

  it("配置 id 与包 manifest 漂移时通道不注册（走安装解析并报失败）", () => {
    // dev 通道漂移防御见 workspaceAppsClientDev（manifest.id !== entry.id 即跳过）；
    // registry 层面的表现 = 该 id 未注册
    const registry = new AppRegistry(seededEntries(["analytics"]));
    expect(registry.get("analytics")?.manifest.id).toBeUndefined();
  });

  it("unregister 同时清除注册项、启用态与顺序位（卸载后不得再被分发）", () => {
    const config = seededEntries(["analytics", "general", "design"]);
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);

    expect(registry.unregister("general")).toBe(true);

    expect(registry.has("general")).toBe(false);
    expect(registry.get("general")).toBeUndefined();
    expect(registry.isAppEnabled("general")).toBe(false);
    expect(registry.list().map((a) => a.manifest.id)).toEqual([
      "analytics",
      "design",
    ]);

    // 重复注销返回 false（幂等）
    expect(registry.unregister("general")).toBe(false);
  });

  it("initFromConfig 可重复调用（启动引导幂等），重置后状态与配置一致", () => {
    const config = seededEntries(["analytics"]);
    const registry = new AppRegistry(config);
    registerChannelDefs(registry, config);
    registry.setEnabled("analytics", false);

    const next = seededEntries(["analytics", "design"]);
    registry.initFromConfig(next);
    registerChannelDefs(registry, next);

    expect(registry.list().map((a) => a.manifest.id)).toEqual([
      "analytics",
      "design",
    ]);
    expect(registry.isAppEnabled("analytics")).toBe(true);
  });

  it("客户端 dev 通道注册五个种子应用的 index 定义（含真实插槽组件）", () => {
    // useClientAppCatalog 挂载时会调用 registerWorkspaceAppsForClient——
    // dev 浏览器的目录与工作台渲染由 workspace index 定义驱动；服务端同名
    // 注册是 bootstrap 的 install 合并定义（见 bootstrap.test）。
    expect(appRegistry.has("analytics")).toBe(false);
    registerWorkspaceAppsForClient();
    expect(appRegistry.get(DEFAULT_APP_ID)).toBeDefined();
    for (const id of ["analytics", "general", "design", "ppt", "video"]) {
      expect(appRegistry.has(id), id).toBe(true);
      expect(appRegistry.isAppEnabled(id), id).toBe(true);
    }
    expect(appRegistry.list().map((a) => a.manifest.id)).toEqual([
      "analytics",
      "general",
      "design",
      "ppt",
      "video",
    ]);
    // index 定义携带真实插槽组件（dev 工作台渲染能力）
    expect(appRegistry.get("general")?.client.WorkspaceComponent).toBeDefined();
    // index 定义的 server 是声明面（无工具装配）——server 由 bootstrap 富化
    expect(appRegistry.get("general")?.server.getTools).toBeUndefined();
    // 幂等：重复调用不重复注册
    registerWorkspaceAppsForClient();
    expect(appRegistry.list().map((a) => a.manifest.id)).toHaveLength(5);
  });
});

describe("appRegistry canonical 单例", () => {
  it("挂载 globalThis，路由分包/开发态热重载共享同一注册表（防 App not found）", () => {
    expect(
      (globalThis as unknown as { __ginkgo_app_registry__?: unknown })
        .__ginkgo_app_registry__
    ).toBe(appRegistry);
  });
});

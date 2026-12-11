// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkAppHealth,
  clearHealthCheckCache,
} from "./capabilityNegotiator";
import {
  PLATFORM_CAPABILITY_PROBES,
  setPlatformCapabilityProbesForTesting,
} from "./platformCapabilityProbes";
import { PLATFORM_PROVIDED_CAPABILITIES } from "@ginkgolab/app-sdk";
import { appRegistry } from "./registry";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

// Phase 4：dev 客户端通道注册种子应用的 index 定义（环境单例不再预置内置字典）
import { registerWorkspaceAppsForClient } from "@/lib/apps/workspaceAppsClientDev";
registerWorkspaceAppsForClient();

/**
 * 宿主零领域语义的硬约束：
 *   - 平台内置能力 → 宿主直接判定为就绪；
 *   - 外部能力（CLI 等）→ 只认应用自己的 healthCheck，**宿主编不出安装命令**；
 *   - 结果按 TTL 缓存，避免每次列表请求都探测外部命令。
 */
function makeApp(
  overrides: Partial<AppPackageDefinition["manifest"]> = {},
  server: Partial<AppPackageDefinition["server"]> = {}
): AppPackageDefinition {
  return {
    manifest: {
      id: "probe_app",
      name: "探测应用",
      description: "",
      icon: "Bot",
      ...overrides,
    },
    client: { welcomeMessage: "hi", presetQueries: [] },
    server: { buildSystemPrompt: () => "p", ...server },
  };
}

describe("checkAppHealth 能力协商（宿主零领域语义）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-health-test-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    clearHealthCheckCache();
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    setPlatformCapabilityProbesForTesting(null);
    clearHealthCheckCache();
    vi.restoreAllMocks();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("只声明平台内置能力且无自定义探测 → ready", async () => {
    const result = await checkAppHealth(
      makeApp(
        { id: "platform_only" },
        { requiredCapabilities: ["sql_query", "chart_spec", "methodology"] }
      )
    );
    expect(result.status).toBe("ready");
    expect(result.healthy).toBe(true);
  });

  it("声明平台未提供的能力但没有 healthCheck → degraded 且只提示应用补探测", async () => {
    const result = await checkAppHealth(
      makeApp(
        { id: "external_no_hook" },
        { requiredCapabilities: ["some_external_cli" as never] }
      )
    );

    expect(result.status).toBe("degraded");
    expect(result.missingCapabilities).toContain("unverified:some_external_cli");
    // 红线：宿主编不出安装命令，只要求应用实现探测
    expect(result.remediationGuide).toContain("server.healthCheck");
    expect(result.remediationGuide).not.toContain("npm install -g");
  });

  it("应用声明 healthCheck 时以其结果为准（可返回 missing_deps + 修复指引）", async () => {
    const healthCheck = vi.fn().mockResolvedValue({
      healthy: false,
      status: "missing_deps",
      missingCapabilities: ["cli:lark-cli"],
      remediationGuide: "npm install -g lark-cli",
      message: "缺 CLI",
    });

    const result = await checkAppHealth(
      makeApp({ id: "with_hook" }, { healthCheck })
    );

    expect(healthCheck).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("missing_deps");
    expect(result.missingCapabilities).toEqual(["cli:lark-cli"]);
  });

  it("healthCheck 抛错时降级为 degraded，不把异常抛给列表接口", async () => {
    const result = await checkAppHealth(
      makeApp(
        { id: "boom" },
        {
          healthCheck: async () => {
            throw new Error("probe crashed");
          },
        }
      )
    );

    expect(result.status).toBe("degraded");
    expect(result.message).toContain("probe crashed");
  });

  it("结果按 TTL 缓存：连续两次调用只探测一次", async () => {
    const healthCheck = vi.fn().mockResolvedValue({
      healthy: true,
      status: "ready",
    });
    const app = makeApp({ id: "cached" }, { healthCheck });

    await checkAppHealth(app);
    await checkAppHealth(app);

    expect(healthCheck).toHaveBeenCalledTimes(1);
  });

  it("清空缓存后重新探测", async () => {
    const healthCheck = vi.fn().mockResolvedValue({
      healthy: true,
      status: "ready",
    });
    const app = makeApp({ id: "cache_reset" }, { healthCheck });

    await checkAppHealth(app);
    clearHealthCheckCache();
    await checkAppHealth(app);

    expect(healthCheck).toHaveBeenCalledTimes(2);
  });

  it("内置应用 design 走组合根注入的 healthCheck（远端 CLI 缺失 → missing_deps）", async () => {
    // 仅在注册表已按默认配置引导时有效；此处直接验证 registry 中的 design 存在
    const design = appRegistry.get("design");
    expect(design).toBeDefined();

    const result = await checkAppHealth(design!);
    // 结果取决于本机是否安装 claude-design —— 只断言形态，不断言具体值
    expect(["ready", "missing_deps", "degraded"]).toContain(result.status);
    if (result.status === "missing_deps") {
      expect(result.missingCapabilities?.some((c) => c.startsWith("cli:"))).toBe(
        true
      );
      expect(result.remediationGuide).toContain("npm install -g");
    }
  });

  it("探测注册表与平台自供能力词表一一对应（防双源漂移）", () => {
    expect(new Set(Object.keys(PLATFORM_CAPABILITY_PROBES))).toEqual(
      new Set(PLATFORM_PROVIDED_CAPABILITIES)
    );
  });

  it("平台能力探测失败 → degraded 且 missingCapabilities 带证据（非 unverified 占位）", async () => {
    setPlatformCapabilityProbesForTesting({
      ...PLATFORM_CAPABILITY_PROBES,
      sql_query: () => ({
        ok: false,
        detail: "存储根不可访问：EACCES（模拟探测失败）",
      }),
    });
    clearHealthCheckCache();

    const result = await checkAppHealth(
      makeApp(
        { id: "probe_fail" },
        { requiredCapabilities: ["sql_query", "chart_spec"] }
      )
    );

    expect(result.status).toBe("degraded");
    expect(result.missingCapabilities).toEqual(["sql_query"]);
    expect(result.remediationGuide).toContain("sql_query: 存储根不可访问");
    // 有真实证据的能力不再打 unverified 占位
    expect(result.remediationGuide).not.toContain("unverified");
  });

  it("探测器抛错按不就绪计，不把异常抛给列表接口", async () => {
    setPlatformCapabilityProbesForTesting({
      ...PLATFORM_CAPABILITY_PROBES,
      methodology: () => {
        throw new Error("probe crashed");
      },
    });
    clearHealthCheckCache();

    const result = await checkAppHealth(
      makeApp({ id: "probe_boom" }, { requiredCapabilities: ["methodology"] })
    );

    expect(result.status).toBe("degraded");
    expect(result.missingCapabilities).toEqual(["methodology"]);
    expect(result.remediationGuide).toContain("probe crashed");
  });

  it("应用声明 healthCheck 时平台探针仍运行并合并证据（不短路证据链）", async () => {
    setPlatformCapabilityProbesForTesting({
      ...PLATFORM_CAPABILITY_PROBES,
      bash: () => ({
        ok: false,
        detail: "存储根不可访问：EACCES（模拟探测失败）",
      }),
    });
    clearHealthCheckCache();

    const healthCheck = vi.fn().mockResolvedValue({
      healthy: true,
      status: "ready",
      message: "diagram 就绪",
    });

    const result = await checkAppHealth(
      makeApp(
        { id: "composed" },
        {
          requiredCapabilities: ["bash", "diagram"],
          healthCheck,
        }
      )
    );

    // 应用探测照常运行
    expect(healthCheck).toHaveBeenCalledTimes(1);
    // 平台探针失败不因 healthCheck 存在而被短路：degraded + 双侧证据合并
    expect(result.healthy).toBe(false);
    expect(result.status).toBe("degraded");
    expect(result.missingCapabilities).toContain("bash");
    expect(result.remediationGuide).toContain("bash: 存储根不可访问");
    // 注册表外能力（diagram）在有 healthCheck 时委托应用，不再打 unverified 占位
    expect(result.remediationGuide ?? "").not.toContain("unverified");
    expect(result.remediationGuide ?? "").not.toContain("server.healthCheck");
  });

  it("探针全过时应用 healthCheck 结果原样生效（应用知道自己缺什么）", async () => {
    const healthCheck = vi.fn().mockResolvedValue({
      healthy: false,
      status: "missing_deps",
      missingCapabilities: ["diagram"],
      remediationGuide: "python3 缺失时仅导入降级",
      message: "diagram 探测未过",
    });

    const result = await checkAppHealth(
      makeApp(
        { id: "app_verdict" },
        { requiredCapabilities: ["sql_query", "diagram"], healthCheck }
      )
    );

    expect(result.status).toBe("missing_deps");
    expect(result.missingCapabilities).toEqual(["diagram"]);
    expect(result.message).toContain("diagram 探测未过");
  });
});

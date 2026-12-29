// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppPermission } from "@ginkgolab/app-sdk";
import { gateAppTools, previewToolGateDegradation } from "./permissionGate";
import { recordTrustClass, clearTrustAnnotations } from "./trustClass";
import { mutateAppsState } from "./appStateStore";
import { suggestedToolPermissions } from "@ginkgolab/app-kit";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";

/**
 * 门禁契约（strict default-deny，TASK-116 / RFC-2 F4.1+F6.1）：
 *   - trust 通道（platform-seed/dev-workspace/dev-link）豁免剥离，工具集不变；
 *   - third-party（含未标注 id 的 fail-closed 缺省）按 apps-state grants 权威判定；
 *   - 拒绝带结构化原因（F4.2 七值枚举）+ [permissions] 结构化遥测。
 *
 * **既有用例改写注记**：v1 的「未声明 permissions = 放行」（声明即授权）与
 * 「已停用应用视为未声明→不剥离」两条用例已按 G1 裁决改写——声明面不再是
 * 运行时权威（F6.1），未标注 id 一律 third-party fail-closed（F4.5）。
 */
describe("gateAppTools 工具权限门禁（strict）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  const tools = {
    sql_query: { name: "sql_query" },
    shell_run: { name: "shell_run" },
    undeclared: { name: "undeclared" },
  };
  const toolPermissions = {
    sql_query: "datasources.read" as const,
    shell_run: "shell.execute" as const,
  };

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-gate-test-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    clearTrustAnnotations();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    clearTrustAnnotations();
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  /** 直接写 apps-state grants 权威字段（F6.1 读取源的真值注入） */
  async function seedGrants(
    appId: string,
    grants: Record<string, unknown>
  ): Promise<void> {
    await mutateAppsState((state) => {
      state.apps[appId] = {
        ...(state.apps[appId] ?? {}),
        ...grants,
      } as (typeof state.apps)[string];
    });
  }

  it("守卫一：seed 豁免（platform-seed trust）⇒ 空 grants 下工具全保留", async () => {
    recordTrustClass("seeded_app", "platform-seed");
    const result = await gateAppTools("seeded_app", undefined, tools);
    expect(Object.keys(result.tools)).toEqual([
      "sql_query",
      "shell_run",
      "undeclared",
    ]);
    expect(result.stripped).toEqual({});
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("[permissions]")
    );
  });

  it("守卫二：third-party + 空 grants ⇒ 全剥离，原因结构化 + 遥测带 trustClass", async () => {
    const result = await gateAppTools("third_app", toolPermissions, tools);
    expect(result.tools).toEqual({});
    expect(Object.keys(result.stripped).sort()).toEqual([
      "shell_run",
      "sql_query",
      "undeclared",
    ]);
    expect(result.stripped.sql_query).toEqual({
      reason: "permission-not-granted",
      detail: expect.stringContaining("datasources.read"),
    });
    expect(result.stripped.shell_run).toEqual({
      reason: "permission-not-granted",
      detail: expect.stringContaining("shell.execute"),
    });
    expect(result.stripped.undeclared?.reason).toBe("policy-missing");
    // [permissions] 结构化遥测：appId/toolName/reason/trustClass 四字段齐备
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "[permissions] 工具剥离 appId=third_app toolName=sql_query " +
          "reason=permission-not-granted trustClass=third-party"
      )
    );
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("[permissions] 装配降级汇总 appId=third_app")
    );
  });

  it("守卫三：third-party + grants 有限集 ⇒ 按 grants 放行", async () => {
    await seedGrants("limited_app", {
      grantedPermissions: ["datasources.read"],
      grantsSource: "install",
    });
    const result = await gateAppTools("limited_app", toolPermissions, tools);
    expect(Object.keys(result.tools)).toEqual(["sql_query"]);
    expect(result.stripped.shell_run?.reason).toBe("permission-not-granted");
    expect(result.stripped.undeclared?.reason).toBe("policy-missing");
  });

  it("守卫四：third-party + fullAccess 通配 ⇒ 权限要求全放行（未映射仍剥离）", async () => {
    await seedGrants("full_app", { fullAccess: true, grantsSource: "install" });
    const result = await gateAppTools("full_app", toolPermissions, tools);
    expect(Object.keys(result.tools)).toEqual(["sql_query", "shell_run"]);
    expect(result.stripped.undeclared?.reason).toBe("policy-missing");
  });

  it("守卫五：未标注 id 一律 third-party（fail-closed，无豁免）", async () => {
    const result = await gateAppTools("never_registered", toolPermissions, tools);
    expect(result.tools).toEqual({});
    expect(result.stripped.sql_query?.reason).toBe("permission-not-granted");
  });

  it("已停用的第三方应用按 grants fail-closed 判定（改写：v1 视为未声明放行）", async () => {
    // 改写理由：G1 移除「未声明→放行」分支后，启用态门禁（真实路径上停用应用
    // 不会装配出工具）与权限判定解耦——gate 本身不再读 registry 启用态，
    // 未标注 id 即 third-party，空 grants 全剥（fail-closed 无放大面）。
    const result = await gateAppTools("disabled_third", toolPermissions, tools);
    expect(result.tools).toEqual({});
    expect(Object.keys(result.stripped)).toHaveLength(3);
  });

  it("A5 旗舰演练：全量快照映射 + grants 全授权 → 零剥离；移除一条映射 → 该工具被剥", async () => {
    // 详设 security-track-a-plan.md §5（评审 R2 重写）：**直接用全量快照映射**
    // （含未装配的 browser_*/diagram_* 键——映射冗余无害语义），不做预过滤——
    // 预过滤会让「快照丢键」场景断言恒真（测试空转）。快照丢键由 app-kit
    // 的 parity 测试兜底，本测试锁门禁行为本身。
    const generalTools = {
      run_command: { name: "run_command" },
      write_file: { name: "write_file" },
      edit_file: { name: "edit_file" },
      read_file: { name: "read_file" },
      list_dir: { name: "list_dir" },
      request_build_permission: { name: "request_build_permission" },
      web_fetch: { name: "web_fetch" },
    };
    // 首轮：grants 覆盖映射所需全部权限 → 零剥离（映射冗余键不产生噪音）
    await seedGrants("app-general", {
      grantedPermissions: [
        "shell.execute",
        "workspace.read",
        "workspace.write",
        "network.outbound",
        "mcp.tools",
      ],
      grantsVersion: 1,
      sourceChannel: "install",
    });
    const full = await gateAppTools("app-general", suggestedToolPermissions, generalTools);
    expect(Object.keys(full.tools).sort()).toEqual(Object.keys(generalTools).sort());
    expect(Object.keys(full.stripped)).toHaveLength(0);

    // 次轮：人为移除一条映射 → 该工具按 policy-missing 剥离 + 审计在案
    const { read_file: _omitted, ...partialMapping } = suggestedToolPermissions;
    void _omitted;
    const stripped = await gateAppTools("app-general", partialMapping, generalTools);
    expect(stripped.tools.read_file).toBeUndefined();
    expect(stripped.stripped.read_file?.reason).toBe("policy-missing");
  });
});

describe("previewToolGateDegradation（装配降级 UI 透出预览）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-preview-test-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    clearTrustAnnotations();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    clearTrustAnnotations();
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  const appDef = (overrides: {
    id: string;
    toolPermissions?: Record<string, AppPermission>;
    withToolFace?: boolean;
  }) => ({
    manifest: {
      id: overrides.id,
      name: overrides.id,
      description: "",
      icon: "Bot" as const,
    },
    server: {
      ...(overrides.withToolFace ? { getTools: async () => ({}) } : {}),
      ...(overrides.toolPermissions ? { toolPermissions: overrides.toolPermissions } : {}),
    },
  });

  it("trust 豁免通道恒不降级", async () => {
    recordTrustClass("seeded_app", "platform-seed");
    const preview = await previewToolGateDegradation(
      appDef({ id: "seeded_app" })
    );
    expect(preview.degraded).toBe(false);
    expect(preview.trustClass).toBe("platform-seed");
  });

  it("无工具面（未声明 getTools）的应用不构成装配降级（健康检查零误报）", async () => {
    const preview = await previewToolGateDegradation(appDef({ id: "bare_app" }));
    expect(preview.degraded).toBe(false);
  });

  it("声明了工具面但未声明映射的 third-party ⇒ 降级 + 指引（工具面整体剥离）", async () => {
    const preview = await previewToolGateDegradation(
      appDef({ id: "bare_app", withToolFace: true })
    );
    expect(preview.degraded).toBe(true);
    expect(preview.message).toContain("strict default-deny");
    expect(preview.trustClass).toBe("third-party");
  });

  it("grants 未覆盖已映射工具 ⇒ 降级并列缺失权限与将剥离工具", async () => {
    const preview = await previewToolGateDegradation(
      appDef({
        id: "partial_app",
        toolPermissions: {
          sql_query: "datasources.read",
          shell_run: "shell.execute",
        },
      })
    );
    expect(preview.degraded).toBe(true);
    expect(preview.strippedToolNames.sort()).toEqual(["shell_run", "sql_query"]);
    expect(preview.missingPermissions.sort()).toEqual([
      "datasources.read",
      "shell.execute",
    ]);
    expect(preview.message).toContain("2 个工具");
  });
});

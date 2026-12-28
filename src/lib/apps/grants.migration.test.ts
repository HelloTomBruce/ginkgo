// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppPackageManager } from "./packageManager";
import { appRegistry } from "./registry";
import { loadAppsConfig } from "./appConfigServer";
import {
  GRANTS_FIELD_KEYS,
  loadAppsState,
  saveAppsState,
  type AppRuntimeStateEntry,
} from "./appStateStore";
import {
  applyUpdateGrants,
  buildInstallGrants,
  deriveBootstrapGrants,
  evaluateUpdateHandshake,
  readAppGrants,
  reconcileAppGrants,
  resolveGrantsView,
} from "./appGrants";
import { getAppsStateFile, resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

vi.setConfig({ testTimeout: 30_000 });

/**
 * grants 状态模型回归（RFC-2 F6.1–F6.3，TASK-114；参照 updateFlow.test.ts 的
 * 集成模式：隔离 GINKGO_HOME + 真实 npm pack fixture）。
 *
 * 覆盖面：
 *   - 四情形全覆盖（增=确认后并集 / 删=即时 revoke 不继承 union /
 *     移除声明=fullAccess 通配落痕 / 旧状态缺失=audit 引导推导或空集 fail-closed）；
 *   - 迁移幂等 + 代际失配 fail-safe + 「无回落」负向断言 + 原子性（中途失败旧态完好）。
 */

// ===== 纯推导单元（无 npm 依赖，任何环境运行） =====

describe("grants 纯推导（RFC-2 §6.2 四情形 / F6.1 无回落）", () => {
  it("buildInstallGrants：有限声明 = 声明 ∪ 确认，grantsVersion 与包代际成对", () => {
    const grants = buildInstallGrants({
      declaredPermissions: ["workspace.read", "datasources.read"],
      acknowledgedPermissions: ["datasources.read", "extra.confirmed"],
      packageVersion: "1.0.0",
      sourceChannel: "third-party",
    });
    expect(grants.grantedPermissions).toEqual([
      "workspace.read",
      "datasources.read",
      "extra.confirmed",
    ]);
    expect(grants.grantsVersion).toBe("1.0.0");
    expect(grants.grantsSource).toBe("install");
    expect(grants.sourceChannel).toBe("third-party");
    expect(grants.grantsUpdatedAt).toBeTruthy();
    expect(grants.fullAccess).toBeUndefined();
  });

  it("buildInstallGrants：空声明 + fullAccess 确认 → 通配落痕（grantedPermissions 缺席）", () => {
    const grants = buildInstallGrants({
      declaredPermissions: [],
      acknowledgedFullAccess: true,
      packageVersion: "2.0.0",
      sourceChannel: "third-party",
    });
    expect(grants.fullAccess).toBe(true);
    expect(grants.grantedPermissions).toBeUndefined();
    expect(grants.grantsVersion).toBe("2.0.0");
  });

  it("buildInstallGrants：声明非空时忽略 fullAccess 标志（防误传通配扩权）", () => {
    const grants = buildInstallGrants({
      declaredPermissions: ["workspace.read"],
      acknowledgedFullAccess: true,
      packageVersion: "1.0.0",
    });
    expect(grants.fullAccess).toBeUndefined();
    expect(grants.grantedPermissions).toEqual(["workspace.read"]);
  });

  it("evaluateUpdateHandshake 情形 1（增）：delta 非空 → 409 permissions_required；确认后放行", () => {
    const denied = evaluateUpdateHandshake({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      auditPermissions: ["workspace.read"],
      nextPermissions: ["workspace.read", "datasources.read"],
    });
    expect(denied).toMatchObject({
      ok: false,
      code: "permissions_required",
      requiredPermissions: ["datasources.read"],
    });
    const confirmed = evaluateUpdateHandshake({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      auditPermissions: ["workspace.read"],
      nextPermissions: ["workspace.read", "datasources.read"],
      acknowledgedPermissions: ["datasources.read"],
    });
    expect(confirmed.ok).toBe(true);
  });

  it("evaluateUpdateHandshake 情形 2（删）：收缩无交互直接放行", () => {
    const verdict = evaluateUpdateHandshake({
      priorGrants: { grantedPermissions: ["workspace.read", "datasources.read"] },
      auditPermissions: ["workspace.read", "datasources.read"],
      nextPermissions: ["workspace.read"],
    });
    expect(verdict.ok).toBe(true);
  });

  it("evaluateUpdateHandshake 情形 3（移除声明）：audit 旧声明非空且 next=[] → full_access_required", () => {
    const denied = evaluateUpdateHandshake({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      auditPermissions: ["workspace.read", "datasources.read"],
      nextPermissions: [],
    });
    expect(denied).toMatchObject({ ok: false, code: "full_access_required" });
    const confirmed = evaluateUpdateHandshake({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      auditPermissions: ["workspace.read"],
      nextPermissions: [],
      acknowledgedFullAccess: true,
    });
    expect(confirmed.ok).toBe(true);
  });

  it("evaluateUpdateHandshake：prior 通配覆盖一切声明变化（不重复确认）", () => {
    const verdict = evaluateUpdateHandshake({
      priorGrants: { fullAccess: true },
      auditPermissions: ["workspace.read", "datasources.read"],
      nextPermissions: ["shell.execute", "network.outbound"],
    });
    expect(verdict.ok).toBe(true);
  });

  it("applyUpdateGrants 情形 1（增）：grants' = 基线 ∪ 本次确认（∩ 新声明）", () => {
    const next = applyUpdateGrants({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      nextPermissions: ["workspace.read", "datasources.read"],
      acknowledgedPermissions: ["datasources.read"],
      targetVersion: "1.1.0",
    });
    expect(next.grantedPermissions).toEqual(["workspace.read", "datasources.read"]);
    expect(next.grantsVersion).toBe("1.1.0");
    expect(next.grantsSource).toBe("update");
  });

  it("applyUpdateGrants 情形 2（删）：∩ 新声明即时 revoke；确认中超出声明的项不入集", () => {
    const revoked = applyUpdateGrants({
      priorGrants: { grantedPermissions: ["workspace.read", "datasources.read"] },
      nextPermissions: ["workspace.read"],
      targetVersion: "1.2.0",
    });
    expect(revoked.grantedPermissions).toEqual(["workspace.read"]);

    const pruned = applyUpdateGrants({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      nextPermissions: ["workspace.read"],
      acknowledgedPermissions: ["ghost.not.declared"],
      targetVersion: "1.2.1",
    });
    expect(pruned.grantedPermissions).toEqual(["workspace.read"]);
  });

  it("applyUpdateGrants：收缩+新增混合——被移除权限立即失效、被确认新增即时生效", () => {
    const next = applyUpdateGrants({
      priorGrants: { grantedPermissions: ["workspace.read", "shell.execute"] },
      nextPermissions: ["workspace.read", "network.outbound"],
      acknowledgedPermissions: ["network.outbound"],
      targetVersion: "1.3.0",
    });
    expect(next.grantedPermissions).toEqual(["workspace.read", "network.outbound"]);
  });

  it("applyUpdateGrants 情形 3（移除声明+确认）：fullAccess=true + grantedPermissions 清空", () => {
    const next = applyUpdateGrants({
      priorGrants: { grantedPermissions: ["workspace.read"] },
      nextPermissions: [],
      acknowledgedFullAccess: true,
      targetVersion: "2.0.0",
    });
    expect(next.fullAccess).toBe(true);
    expect(next.grantedPermissions).toBeUndefined();
    expect(next.grantsVersion).toBe("2.0.0");
  });

  it("applyUpdateGrants：prior 通配保持通配（显式确认不因声明变化回缩）", () => {
    const next = applyUpdateGrants({
      priorGrants: { fullAccess: true, grantsVersion: "2.0.0" },
      nextPermissions: ["workspace.read"],
      targetVersion: "2.1.0",
    });
    expect(next.fullAccess).toBe(true);
    expect(next.grantedPermissions).toBeUndefined();
    expect(next.grantsVersion).toBe("2.1.0");
  });

  it("deriveBootstrapGrants 情形 4：audit 引导；audit 缺席 → 空集 fail-closed（双通道照实记录）", () => {
    const derived = deriveBootstrapGrants({
      auditPermissions: ["workspace.read", "audit.only"],
      diskVersion: "1.0.0",
      sourceChannel: "third-party",
    });
    expect(derived.grantedPermissions).toEqual(["workspace.read", "audit.only"]);
    expect(derived.grantsVersion).toBe("1.0.0");
    expect(derived.grantsSource).toBe("bootstrap-derive");

    const empty = deriveBootstrapGrants({
      auditPermissions: undefined,
      diskVersion: "1.0.0",
      sourceChannel: "platform-seed",
    });
    expect(empty.grantedPermissions).toEqual([]);
    expect(empty.fullAccess).toBeUndefined();
    expect(empty.sourceChannel).toBe("platform-seed");
  });

  it("resolveGrantsView：通配/有限/未物化三态；未物化按 audit 内存引导、绝不回落 manifest", () => {
    expect(resolveGrantsView({ fullAccess: true }).fullAccess).toBe(true);
    expect(
      resolveGrantsView({ grantedPermissions: ["workspace.read"] }).grantedPermissions
    ).toEqual(["workspace.read"]);
    // 未物化 + audit 在场 → audit 引导（bootstrap-derive 内存态）
    const fromAudit = resolveGrantsView({ permissions: ["legacy.audit"] });
    expect(fromAudit.grantedPermissions).toEqual(["legacy.audit"]);
    expect(fromAudit.grantsSource).toBe("bootstrap-derive");
    // 未物化 + audit 缺席 → 空集（D1 fail-closed）
    expect(resolveGrantsView(undefined).grantedPermissions).toEqual([]);
  });
});

// ===== mock 安装通道物化（无需 npm） =====

function makeApp(overrides: Partial<AppPackageDefinition["manifest"]> = {}): AppPackageDefinition {
  return {
    manifest: {
      id: "grants_mock_app",
      name: "Grants Mock 应用",
      version: "1.0.0",
      description: "grants 迁移测试",
      icon: "Box",
      ...overrides,
    },
    client: { welcomeMessage: "Hi", presetQueries: [] },
    server: { buildSystemPrompt: () => "prompt" },
  };
}

describe("grants 安装物化（mock 通道，隔离 GINKGO_HOME）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-grants-mock-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("安装（有限声明）→ grants=声明∪确认，与 audit 同次落盘；F6.1 audit 键零变化", async () => {
    const result = await AppPackageManager.installPackage("@demo/grants-finite", {
      // 握手段 5 要求 ack ⊇ 声明；extra.confirmed 为声明之外的多余确认
      acknowledgedPermissions: [
        "workspace.read",
        "datasources.read",
        "extra.confirmed",
      ],
      mockPackage: makeApp({
        id: "grants_finite",
        permissions: ["workspace.read", "datasources.read"] as AppPackageDefinition["manifest"]["permissions"],
      }),
    });
    expect(result.success, result.message).toBe(true);
    const state = await loadAppsState();
    const entry = state.apps.grants_finite;
    // 权威面
    expect(entry?.grantedPermissions).toEqual([
      "workspace.read",
      "datasources.read",
      "extra.confirmed",
    ]);
    expect(entry?.grantsVersion).toBe("1.0.0");
    expect(entry?.grantsSource).toBe("install");
    expect(entry?.sourceChannel).toBe("third-party");
    expect(entry?.grantsUpdatedAt).toBeTruthy();
    // audit 键保留现状（F6.1：键名/语义/写点零变化——安装=声明快照）
    expect(entry?.permissions).toEqual(["workspace.read", "datasources.read"]);
  });

  it("安装（空声明 + fullAccess 确认）→ 通配落痕：fullAccess=true + grantedPermissions 缺席", async () => {
    const result = await AppPackageManager.installPackage("@demo/grants-full", {
      acknowledgedFullAccess: true,
      mockPackage: makeApp({ id: "grants_full" }),
    });
    expect(result.success, result.message).toBe(true);
    const entry = (await loadAppsState()).apps.grants_full;
    expect(entry?.fullAccess).toBe(true);
    expect(entry?.grantedPermissions).toBeUndefined();
    expect(entry?.grantsSource).toBe("install");
    // 读视图：通配
    const view = await readAppGrants("grants_full");
    expect(view.fullAccess).toBe(true);
    expect(view.grantedPermissions).toEqual([]);
  });
});

// ===== 真实更新链路集成（npm pack fixture，参照 updateFlow.test.ts） =====

const hasTool = (cmd: string, args: string[]): boolean => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const canPack = hasTool("npm", ["--version"]) && hasTool("tar", ["--version"]);
// 原子性用例靠目录权限注入写失败，root/Windows 下不可靠 → 跳过
const canChmod =
  canPack && process.platform !== "win32" && typeof process.getuid === "function"
    ? process.getuid() !== 0
    : false;

const APP_ID = "grants_flow_app";
const APP_PKG = "@test/grants-flow";

interface VersionFixture {
  version: string;
  tarball: string;
}

describe("grants 更新四情形集成 + 迁移/失配/原子性（隔离 GINKGO_HOME）", () => {
  const originalEnv = process.env;
  let tmpHome: string;
  let tmpFixture: string;
  let versions: Record<string, VersionFixture> = {};

  async function packVersion(version: string, permissions: string[]): Promise<VersionFixture> {
    const variant = version.replace(/\./g, "-");
    const dir = path.join(tmpFixture, `app-${variant}`);
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: APP_PKG,
        version,
        type: "module",
        exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
      })
    );
    const manifestLiteral = [
      "const manifest = {",
      `  id: "${APP_ID}",`,
      '  name: "Grants 流应用",',
      `  version: "${version}",`,
      `  package: "${APP_PKG}",`,
      `  permissions: [${permissions.map((p) => `"${p}"`).join(", ")}],`,
      '  engines: { platform: ">=0.3.0 <0.4.0" },',
      "  clientAbi: 1,",
      "  bundledDeps: [],",
      "};",
    ].join("\n");
    await fs.writeFile(
      path.join(dir, "dist", "manifestMeta.js"),
      `exports.appManifest = ${manifestLiteral.replace("const manifest = ", "").replace(/\n/g, " ")}`
    );
    await fs.writeFile(
      path.join(dir, "dist", "install.mjs"),
      [manifestLiteral, "export default {", "  manifest,", '  client: { welcomeMessage: "hi" },', "  server: {},", "};"].join("\n")
    );
    const dest = path.join(tmpFixture, `packed-${variant}`);
    await fs.mkdir(dest, { recursive: true });
    execFileSync("npm", ["pack", dir, "--json", "--pack-destination", dest], {
      encoding: "utf-8",
      env: { ...process.env, npm_config_cache: path.join(tmpFixture, "npm-cache") },
    });
    const filename = (await fs.readdir(dest)).find((f) => f.endsWith(".tgz"))!;
    return { version, tarball: path.join(dest, filename) };
  }

  /** 基线安装 v1.0.0（声明 workspace.read → 显式确认）后更新到目标版本（可选确认参数） */
  async function installBaseline(): Promise<void> {
    const install = await AppPackageManager.installPackage(`file:${versions.v100.tarball}`, {
      acknowledgedPermissions: ["workspace.read"],
    });
    if (!install.success) throw new Error(`基线安装失败: ${install.message}`);
  }

  /** 抹掉 grants 字段（保留 audit），模拟「本卡之前安装的旧版应用」 */
  async function stripGrants(appId: string): Promise<void> {
    const state = await loadAppsState();
    const entry = state.apps[appId];
    if (!entry) return;
    const next: Record<string, unknown> = { ...entry };
    for (const key of GRANTS_FIELD_KEYS) delete next[key];
    state.apps[appId] = next as AppRuntimeStateEntry;
    await saveAppsState(state);
  }

  async function grantEntry(appId: string): Promise<AppRuntimeStateEntry | undefined> {
    return (await loadAppsState()).apps[appId];
  }

  beforeEach(async () => {
    if (!canPack) return;
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-grants-home-"));
    tmpFixture = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-grants-fx-"));
    process.env.GINKGO_HOME = tmpHome;
    process.env.GINKGO_ALLOW_LOCAL_APP_PACKAGE = "1";
    process.env.npm_config_cache = path.join(tmpFixture, "npm-cache");
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();

    versions = {
      v100: await packVersion("1.0.0", ["workspace.read"]),
      v110: await packVersion("1.1.0", ["workspace.read", "datasources.read"]),
      v120: await packVersion("1.2.0", ["workspace.read"]),
      v200: await packVersion("2.0.0", []),
      v210: await packVersion("2.1.0", ["workspace.read"]),
    };
    await installBaseline();
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    if (tmpHome) await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
    if (tmpFixture) await fs.rm(tmpFixture, { recursive: true, force: true }).catch(() => {});
  });

  it.skipIf(!canPack)(
    "安装即物化 grants：权威字段与包代际成对、sourceChannel 留痕（F6.1/F6.3）",
    async () => {
      const entry = await grantEntry(APP_ID);
      expect(entry?.grantedPermissions).toEqual(["workspace.read"]);
      expect(entry?.grantsVersion).toBe("1.0.0");
      expect(entry?.grantsSource).toBe("install");
      expect(entry?.sourceChannel).toBe("third-party");
      expect(entry?.grantsUpdatedAt).toBeTruthy();
      // audit 快照保留现状（F6.1 零变化）
      expect(entry?.permissions).toEqual(["workspace.read"]);
    }
  );

  it.skipIf(!canPack)(
    "情形 1 增：409 delta → 确认后 grants' = 基线 ∪ 确认，grantsVersion 随包代际推进",
    async () => {
      // 未确认：409，grants 不变、盘上不动
      const denied = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
      });
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("permissions_required");
      expect(denied.requiredPermissions).toEqual(["datasources.read"]);
      let entry = await grantEntry(APP_ID);
      expect(entry?.grantedPermissions).toEqual(["workspace.read"]);
      expect(entry?.grantsVersion).toBe("1.0.0");

      // 确认后重试：成功，grants 推进到新代际
      const ok = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(ok.success, ok.message).toBe(true);
      entry = await grantEntry(APP_ID);
      expect(entry?.grantedPermissions).toEqual(["workspace.read", "datasources.read"]);
      expect(entry?.grantsVersion).toBe("1.1.0");
      expect(entry?.grantsSource).toBe("update");
    }
  );

  it.skipIf(!canPack)(
    "情形 2 删：收缩无交互、即时 revoke——grants 不含被删项、audit 保留历史并集（无回落负向断言）",
    async () => {
      await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      // v1.2.0 收缩声明（仅 workspace.read）：无交互直接成功
      const ok = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v120.tarball,
      });
      expect(ok.success, ok.message).toBe(true);
      const entry = await grantEntry(APP_ID);
      // 即时 revoke：datasources.read 不继承 union
      expect(entry?.grantedPermissions).toEqual(["workspace.read"]);
      expect(entry?.grantsVersion).toBe("1.2.0");
      // audit 历史并集不减（「曾经确认过」与「当前授权」分离）
      expect(entry?.permissions).toEqual(["workspace.read", "datasources.read"]);
      // evaluator 读视图（TASK-116 未来唯一读取源）：被删项不可见
      const view = await readAppGrants(APP_ID);
      expect(view.grantedPermissions).toEqual(["workspace.read"]);
      expect(view.grantedPermissions).not.toContain("datasources.read");
    }
  );

  it.skipIf(!canPack)(
    "情形 3 移除声明：409 full_access_required → 确认后 fullAccess 通配落痕 + grantedPermissions 清空",
    async () => {
      await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      // 未确认：409，盘上零变化
      const denied = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v200.tarball,
      });
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("full_access_required");
      expect((await grantEntry(APP_ID))?.grantsVersion).toBe("1.1.0");

      // 确认后：通配落痕
      const ok = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v200.tarball,
        acknowledgedFullAccess: true,
      });
      expect(ok.success, ok.message).toBe(true);
      const entry = await grantEntry(APP_ID);
      expect(entry?.fullAccess).toBe(true);
      expect(entry?.grantedPermissions).toBeUndefined();
      expect(entry?.grantsVersion).toBe("2.0.0");
      // audit 留末次有限集（追溯「全权前曾确认什么」）
      expect(entry?.permissions).toEqual(["workspace.read", "datasources.read"]);
      const view = await readAppGrants(APP_ID);
      expect(view.fullAccess).toBe(true);
    }
  );

  it.skipIf(!canPack)(
    "情形 4 首读迁移：旧版应用由 audit 引导一次性物化；二次复核零写入（幂等）",
    async () => {
      await stripGrants(APP_ID);
      expect((await grantEntry(APP_ID))?.grantsVersion).toBeUndefined();

      // 启动引导（registerInstalledApps 装载路径）物化
      appRegistry.unregister(APP_ID);
      const config = await loadAppsConfig();
      const failures = await AppPackageManager.registerInstalledApps(config);
      expect(failures).toEqual([]);
      const entry = await grantEntry(APP_ID);
      expect(entry?.grantedPermissions).toEqual(["workspace.read"]); // audit 引导
      expect(entry?.grantsVersion).toBe("1.0.0"); // 盘上 package.json 代际
      expect(entry?.grantsSource).toBe("bootstrap-derive");
      const firstStamp = entry?.grantsUpdatedAt;

      // 幂等：代际配对健康 → 零写入（grantsUpdatedAt 不变）
      const again = await reconcileAppGrants({
        appId: APP_ID,
        diskVersion: "1.0.0",
        sourceChannel: "third-party",
      });
      expect(again.written).toBe(false);
      expect((await grantEntry(APP_ID))?.grantsUpdatedAt).toBe(firstStamp);
    }
  );

  it.skipIf(!canPack)(
    "失配 fail-safe：grantsVersion ≠ 盘上版本 → audit 重推导；不静默沿用失配 grants、不回落 manifest 声明",
    async () => {
      // 构造失配态：grants 是旧代际幽灵集合，audit 含 manifest 之外的留痕项
      const state = await loadAppsState();
      state.apps[APP_ID] = {
        ...(state.apps[APP_ID] ?? {}),
        permissions: ["workspace.read", "audit.only"],
        grantedPermissions: ["ghost.legacy"],
        grantsVersion: "0.0.9-ghost",
        sourceChannel: "third-party",
      } as AppRuntimeStateEntry;
      await saveAppsState(state);

      const result = await reconcileAppGrants({
        appId: APP_ID,
        diskVersion: "1.0.0",
        sourceChannel: "third-party",
      });
      expect(result.written).toBe(true);
      expect(result.reason).toBe("version-mismatch");

      const entry = await grantEntry(APP_ID);
      // 不静默沿用：幽灵项出局
      expect(entry?.grantedPermissions).not.toContain("ghost.legacy");
      // 不回落 manifest（盘上声明仅 workspace.read）：取 audit 引导值
      expect(entry?.grantedPermissions).toEqual(["workspace.read", "audit.only"]);
      expect(entry?.grantsVersion).toBe("1.0.0");
      expect(entry?.grantsSource).toBe("bootstrap-derive");
    }
  );

  it.skipIf(!canPack)(
    "情形 4 audit 缺席：third-party 空集 fail-closed（D1）；platform-seed 通道照实记录",
    async () => {
      // audit 与 grants 全缺席 → 空集物化（不回落盘上声明）
      await stripGrants(APP_ID);
      const state = await loadAppsState();
      delete (state.apps[APP_ID] as Record<string, unknown> | undefined)?.permissions;
      await saveAppsState(state);
      appRegistry.unregister(APP_ID);
      const failures = await AppPackageManager.registerInstalledApps(await loadAppsConfig());
      expect(failures).toEqual([]);
      const entry = await grantEntry(APP_ID);
      expect(entry?.grantedPermissions).toEqual([]);
      expect(entry?.grantsVersion).toBe("1.0.0");

      // platform-seed 通道：grants=[] 照实记录 + sourceChannel 留痕
      // （剥离豁免由 trust 接管——F6.8，判定归 TASK-115，本卡只记录）
      await stripGrants(APP_ID);
      const seeded = await reconcileAppGrants({
        appId: APP_ID,
        diskVersion: "9.9.9",
        sourceChannel: "platform-seed",
      });
      expect(seeded.written).toBe(true);
      const seededEntry = await grantEntry(APP_ID);
      expect(seededEntry?.grantedPermissions).toEqual([]);
      expect(seededEntry?.sourceChannel).toBe("platform-seed");
    }
  );

  it.skipIf(!canChmod)(
    "原子性：grants 写失败旧态完好（可重试），恢复后重试成功",
    async () => {
      await stripGrants(APP_ID);
      const stateFile = getAppsStateFile();
      const dataDir = path.dirname(stateFile);
      const before = JSON.parse(await fs.readFile(stateFile, "utf-8")) as {
        apps: Record<string, AppRuntimeStateEntry>;
      };
      expect(before.apps[APP_ID]?.grantsVersion).toBeUndefined();

      // 目录只读 → writeJsonAtomic 落盘失败（rename 前即抛），旧文件不被触碰
      await fs.chmod(dataDir, 0o555);
      try {
        await expect(
          reconcileAppGrants({ appId: APP_ID, diskVersion: "1.0.0", sourceChannel: "third-party" })
        ).rejects.toThrow();
        const afterFailure = JSON.parse(await fs.readFile(stateFile, "utf-8")) as typeof before;
        expect(afterFailure.apps[APP_ID]?.grantsVersion).toBeUndefined();
        expect(afterFailure.apps[APP_ID]?.permissions).toEqual(["workspace.read"]);
      } finally {
        await fs.chmod(dataDir, 0o755);
      }

      // 恢复后重试：物化成功
      const retried = await reconcileAppGrants({
        appId: APP_ID,
        diskVersion: "1.0.0",
        sourceChannel: "third-party",
      });
      expect(retried.written).toBe(true);
      expect((await grantEntry(APP_ID))?.grantedPermissions).toEqual(["workspace.read"]);
    }
  );

  it.skipIf(!canPack)(
    "更新流程内联物化：grants 缺席时握手基线按情形 4 引导（audit 优先），409 后已留痕",
    async () => {
      await stripGrants(APP_ID);
      // 未确认更新：delta 按「audit 引导的 grants 基线」判定 → 409 列增量
      const denied = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
      });
      expect(denied.success).toBe(false);
      expect(denied.code).toBe("permissions_required");
      expect(denied.requiredPermissions).toEqual(["datasources.read"]);
      // 引导物化已落盘（一次性迁移信号路径）
      const entry = await grantEntry(APP_ID);
      expect(entry?.grantsSource).toBe("bootstrap-derive");
      expect(entry?.grantsVersion).toBe("1.0.0");
      expect(entry?.grantedPermissions).toEqual(["workspace.read"]);

      // 确认后成功：grants 推进
      const ok = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v110.tarball,
        acknowledgedPermissions: ["datasources.read"],
      });
      expect(ok.success, ok.message).toBe(true);
      expect((await grantEntry(APP_ID))?.grantedPermissions).toEqual([
        "workspace.read",
        "datasources.read",
      ]);
      expect((await grantEntry(APP_ID))?.grantsVersion).toBe("1.1.0");
    }
  );

  it.skipIf(!canPack)(
    "通配应用更新：声明变化不重复确认、通配保持（grantsVersion 续配对）",
    async () => {
      // 安装空声明包（安装期全权确认）→ 通配
      const reinstall = await AppPackageManager.installPackage(`file:${versions.v200.tarball}`, {
        acknowledgedFullAccess: true,
      });
      expect(reinstall.success, reinstall.message).toBe(true);
      expect((await grantEntry(APP_ID))?.fullAccess).toBe(true);

      // 新版声明了权限：通配覆盖 → 无 409，通配保持
      const ok = await AppPackageManager.updatePackage(APP_ID, {
        packageSpec: versions.v210.tarball,
      });
      expect(ok.success, ok.message).toBe(true);
      const entry = await grantEntry(APP_ID);
      expect(entry?.fullAccess).toBe(true);
      expect(entry?.grantedPermissions).toBeUndefined();
      expect(entry?.grantsVersion).toBe("2.1.0");
    }
  );
});

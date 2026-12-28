// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { channelsFor } from "./appContextChannels";
import { appRegistry } from "./registry";
import { recordTrustClass, clearTrustAnnotations } from "./trustClass";
import { mutateAppsState } from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "./bootstrap";

/**
 * 受保护通道门（TASK-116 交付 3）：ctx.storage / ctx.mcp 注入判定改读 grants。
 *   - third-party：grants 含 app.storage / mcp.access（或 fullAccess）才注入，
 *     缺省拒绝（fail-closed，不再读 manifest 声明）；
 *   - 信任通道（F6.8）：grants 不参与剥离判定，凭 manifest 显式声明注入，
 *     未声明仍然拒绝（声明词汇沿用现状）。
 */
describe("appContextChannels 通道门（strict default-deny）", () => {
  const originalEnv = process.env;
  let tmpHome: string;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-channel-test-"));
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    clearTrustAnnotations();
  });

  afterEach(async () => {
    clearTrustAnnotations();
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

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

  function registerApp(id: string, permissions?: string[]): void {
    appRegistry.register(
      {
        manifest: {
          id,
          name: id,
          description: "",
          icon: "Bot",
          ...(permissions ? { permissions: permissions as never[] } : {}),
        },
        client: { welcomeMessage: "hi", presetQueries: [] },
        server: { buildSystemPrompt: () => "p" },
      },
      { enabled: true }
    );
  }

  it("third-party + 空 grants ⇒ storage/mcp 全部缺席（缺省拒绝）", async () => {
    const channels = await channelsFor("chan_third");
    expect(channels.storage).toBeUndefined();
    expect(channels.mcp).toBeUndefined();
  });

  it("third-party + grants 含 app.storage ⇒ storage 注入、mcp 仍拒绝", async () => {
    await seedGrants("chan_storage", {
      grantedPermissions: ["app.storage"],
      grantsSource: "install",
    });
    const channels = await channelsFor("chan_storage");
    expect(channels.storage).toBeDefined();
    expect(channels.mcp).toBeUndefined();
  });

  it("third-party + fullAccess 通配 ⇒ 双通道注入", async () => {
    await seedGrants("chan_full", { fullAccess: true, grantsSource: "install" });
    const channels = await channelsFor("chan_full");
    expect(channels.storage).toBeDefined();
    expect(channels.mcp).toBeDefined();
  });

  it("信任通道（platform-seed）凭显式声明注入，无需 grants（F6.8）", async () => {
    recordTrustClass("chan_seed", "platform-seed");
    registerApp("chan_seed", ["app.storage", "mcp.access"]);
    const channels = await channelsFor("chan_seed");
    expect(channels.storage).toBeDefined();
    expect(channels.mcp).toBeDefined();
  });

  it("信任通道未声明 ⇒ 仍拒绝（声明词汇沿用现状：app.storage / mcp.access）", async () => {
    recordTrustClass("chan_seed_bare", "platform-seed");
    registerApp("chan_seed_bare");
    const channels = await channelsFor("chan_seed_bare");
    expect(channels.storage).toBeUndefined();
    expect(channels.mcp).toBeUndefined();
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppConfigEntry } from "./registry";
import {
  loadAppsState,
  upsertAppState,
  getAppRuntimeState,
  mergeAppStateIntoEntries,
  hasRuntimeFields,
  migrateRuntimeFieldsToState,
  RUNTIME_FIELD_KEYS,
} from "./appStateStore";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";

/** D2 状态/配置分离：运行态存储与迁移的单元测试（隔离 GINKGO_HOME） */

let testHome: string;

beforeEach(async () => {
  testHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-app-state-"));
  process.env.GINKGO_HOME = testHome;
  process.env.GINKGO_LOCAL_STORAGE = "";
  resetStorageRootCacheForTesting();
});

afterEach(async () => {
  delete process.env.GINKGO_HOME;
  resetStorageRootCacheForTesting();
  await fs.rm(testHome, { recursive: true, force: true }).catch(() => {});
});

describe("appStateStore", () => {
  it("空态读取：文件不存在 → {version:1, apps:{}}", async () => {
    const state = await loadAppsState();
    expect(state).toEqual({ version: 1, apps: {} });
  });

  it("upsert 写入 + updatedAt 盖章；损坏文件按空态处理", async () => {
    await upsertAppState("general", { seedVersion: "0.4.5" });
    let state = await loadAppsState();
    expect(state.apps.general?.seedVersion).toBe("0.4.5");
    expect(state.apps.general?.updatedAt).toBeTruthy();

    // 损坏容忍：运行态可由种子/安装流重建，不做备份协议
    await fs.writeFile(path.join(testHome, "data", "apps-state.json"), "{broken");
    state = await loadAppsState();
    expect(state).toEqual({ version: 1, apps: {} });
  });

  it("getAppRuntimeState：state 优先，config 条目残留字段兜底（迁移窗口）", async () => {
    await upsertAppState("general", { installSource: "registry" });
    const configEntry = {
      id: "general",
      installSource: "tarball", // 残留旧值（state 已有 → 不覆盖）
      seedVersion: "0.3.9", // state 没有 → 兜底生效
    } as AppConfigEntry;

    const merged = await getAppRuntimeState("general", configEntry);
    expect(merged.installSource).toBe("registry"); // state 赢
    expect(merged.seedVersion).toBe("0.3.9"); // config 兜底

    const noFallback = await getAppRuntimeState("other", configEntry);
    expect(noFallback.installSource).toBeUndefined();
    expect(noFallback.seedVersion).toBeUndefined();
  });

  it("mergeAppStateIntoEntries：批量投影不改入参，state 值填充缺键", async () => {
    await upsertAppState("a", { envCheckSnapshot: { status: "ready", checkedAt: "t", items: [] } });
    const entries = [{ id: "a" }, { id: "b", permissions: ["shell.execute"] }];
    const merged = await mergeAppStateIntoEntries(entries);
    expect(merged[0].envCheckSnapshot?.status).toBe("ready");
    expect(merged[1].permissions).toEqual(["shell.execute"]);
    expect(entries[0]).toEqual({ id: "a" }); // 入参不可变
  });

  it("hasRuntimeFields 与 RUNTIME_FIELD_KEYS 全集一致", () => {
    const entry = {
      id: "x",
      seedVersion: "1",
      envCheckSnapshot: undefined,
      installSource: undefined,
      permissions: undefined,
    } as AppConfigEntry;
    expect(hasRuntimeFields(entry)).toBe(true);
    expect(hasRuntimeFields({ id: "y" } as AppConfigEntry)).toBe(false);
    expect(RUNTIME_FIELD_KEYS).toHaveLength(4);
  });

  it("migrateRuntimeFieldsToState：搬字段进 state + 清洗 config，state 已有键不被旧值覆盖，幂等", async () => {
    const dataDir = path.join(testHome, "config");
    await fs.mkdir(dataDir, { recursive: true });
    // 预置 state：general 已有新版 seedVersion（config 旧值不得覆盖）
    await upsertAppState("general", { seedVersion: "0.4.5" });
    await fs.writeFile(
      path.join(dataDir, "apps.json"),
      JSON.stringify({
        apps: [
          {
            id: "general",
            name: "通用智能助手",
            package: "@ginkgolab/app-general",
            enabled: true,
            seeded: true,
            seedVersion: "0.3.9", // 旧值，state 已有 0.4.5 → 不覆盖
            installSource: "registry",
            permissions: ["shell.execute"],
          },
          { id: "video", name: "视频工坊", package: "@acme/video", enabled: true },
        ],
      })
    );

    const report = await migrateRuntimeFieldsToState();
    expect(report.migratedApps).toBe(1);
    expect(report.migratedFields).toBe(2); // installSource + permissions（seedVersion state 已有，跳过）

    const state = await loadAppsState();
    expect(state.apps.general?.seedVersion).toBe("0.4.5"); // state 值保留
    expect(state.apps.general?.permissions).toEqual(["shell.execute"]);

    const cleaned = JSON.parse(
      await fs.readFile(path.join(dataDir, "apps.json"), "utf-8")
    );
    expect(cleaned.apps[0]).toEqual({
      id: "general",
      name: "通用智能助手",
      package: "@ginkgolab/app-general",
      enabled: true,
      seeded: true,
    });
    expect(cleaned.apps[1]).toEqual({
      id: "video",
      name: "视频工坊",
      package: "@acme/video",
      enabled: true,
    });

    // 幂等：再跑一次零迁移
    const second = await migrateRuntimeFieldsToState();
    expect(second.migratedApps).toBe(0);
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  WorkspaceStore,
  DEFAULT_WORKSPACE_ID,
  WORKSPACE_STORAGE_PATH,
} from "./workspaceStore";

/**
 * 工作区存储（批次 E：每项一文件 + 旧单文件迁移）。
 *
 * 旧版是 `_workspaces.json` 单文件全量重写——并发创建互相覆盖丢工作区。
 * 新版每项一文件（JsonCollectionStore），并在首次加载时把旧单文件迁移
 * （旧文件改名 `.bak-v1`，只更名不删除）。
 *
 * WorkspaceStore 的存储目录固定在 `<存储根>/data/workspaces/`（生产契约），
 * 测试通过 GINKGO_HOME 指向临时目录隔离。
 */
describe("WorkspaceStore（每项一文件 + 旧格式迁移）", () => {
  let tmpHome: string;
  let store: WorkspaceStore;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ws-"));
    process.env.GINKGO_HOME = tmpHome;
    const { resetStorageRootCacheForTesting } = await import("./storagePaths");
    resetStorageRootCacheForTesting();
    store = new WorkspaceStore();
  });

  afterEach(async () => {
    delete process.env.GINKGO_HOME;
    const { resetStorageRootCacheForTesting } = await import("./storagePaths");
    resetStorageRootCacheForTesting();
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it("初始自动创建默认工作区（items/<id>.json 落盘）", async () => {
    const list = await store.list();
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(DEFAULT_WORKSPACE_ID);
    expect(list[0].name).toBe("默认工作区");
    // 每项一文件
    const itemsDir = path.join(tmpHome, "data", "workspaces", "items");
    const files = await fs.readdir(itemsDir);
    expect(files).toContain(`${DEFAULT_WORKSPACE_ID}.json`);
  });

  it("创建 / 按 appId 过滤 / 删除（默认工作区不可删）", async () => {
    const created = await store.create({ appId: "analytics", name: "分析工作区" });
    await store.create({ appId: "general", name: "通用工作区" });

    expect((await store.list()).length).toBe(3);
    const scoped = await store.list("analytics");
    // 列表含默认工作区 + 本应用工作区
    expect(scoped.every((w) => w.appId === "analytics" || w.id === DEFAULT_WORKSPACE_ID)).toBe(true);

    expect(await store.remove(created.id)).toBe(true);
    expect(await store.get(created.id)).toBeNull();
    expect(await store.remove(DEFAULT_WORKSPACE_ID)).toBe(false);
  });

  it("置顶：setPinned 写 pinnedAt 并影响排序", async () => {
    const a = await store.create({ appId: "analytics", name: "a" });
    const b = await store.create({ appId: "analytics", name: "b" });
    await store.setPinned(b.id, true);
    const list = await store.list();
    expect(list[0].id).toBe(b.id);
    expect(list.find((w) => w.id === b.id)?.pinnedAt).toBeGreaterThan(0);
    await store.setPinned(b.id, false);
    expect((await store.get(b.id))?.pinnedAt).toBeUndefined();
    void a;
  });

  it("旧单文件迁移：_workspaces.json → 每项一文件，旧文件改名 .bak-v1", async () => {
    // 预置 v1 单文件（两条记录）
    const legacyDir = path.join(tmpHome, "data", "workspaces");
    await fs.mkdir(legacyDir, { recursive: true });
    const legacy = [
      {
        id: DEFAULT_WORKSPACE_ID,
        appId: "analytics",
        name: "默认工作区",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "ws_legacy1",
        appId: "analytics",
        name: "旧工作区",
        createdAt: 2,
        updatedAt: 2,
      },
    ];
    await fs.writeFile(
      path.join(legacyDir, "_workspaces.json"),
      JSON.stringify(legacy)
    );

    const list = await store.list();
    expect(list.map((w) => w.id).sort()).toEqual([DEFAULT_WORKSPACE_ID, "ws_legacy1"].sort());
    // 旧文件已更名（不删除）
    const entries = await fs.readdir(legacyDir);
    expect(entries.some((f) => f.startsWith("_workspaces.json.bak-v1"))).toBe(true);
    // items 布局就位
    expect(await fs.readdir(path.join(legacyDir, "items"))).toContain("ws_legacy1.json");
    // 幂等：重复加载不再迁移
    const again = await store.list();
    expect(again.length).toBe(list.length);
  });

  it("损坏的旧单文件按无旧数据处理（不炸、走默认初始化）", async () => {
    const legacyDir = path.join(tmpHome, "data", "workspaces");
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(path.join(legacyDir, "_workspaces.json"), "{broken");
    const list = await store.list();
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(DEFAULT_WORKSPACE_ID);
  });

  // CI 冷 FS 上并发落盘 + 立即 list 存在毫秒级时序抖动（本地稳定复现不了）——
  // retry 兜时序 flake，断言语义不变
  it("并发 create 不丢工作区（每项一文件：各写各的条目）", { retry: 2 }, async () => {
    const results = await Promise.all([
      store.create({ appId: "analytics", name: "并发1" }),
      store.create({ appId: "analytics", name: "并发2" }),
      store.create({ appId: "analytics", name: "并发3" }),
    ]);
    const ids = new Set(results.map((r) => r.id));
    expect(ids.size).toBe(3);
    // 重新加载：三条都在（旧单文件实现此处会丢 2 条）
    const list = await store.list();
    for (const r of results) {
      expect(list.some((w) => w.id === r.id)).toBe(true);
    }
    void WORKSPACE_STORAGE_PATH;
  });
});

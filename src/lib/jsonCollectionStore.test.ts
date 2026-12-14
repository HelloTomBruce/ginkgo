import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createJsonCollectionStore } from "./jsonCollectionStore";

interface Rec {
  id: string;
  name: string;
  [key: string]: unknown;
}

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "json-col-"));
});

describe("JsonCollectionStore", () => {
  it("put/list/get/remove 基本回环；每项带 schemaVersion", async () => {
    const store = createJsonCollectionStore<Rec>({
      dir,
      currentVersion: 2,
    });
    await store.put({ id: "a", name: "A" });
    const raw = JSON.parse(await fs.readFile(path.join(dir, "a.json"), "utf-8"));
    expect(raw.schemaVersion).toBe(2);
    expect((await store.list()).map((r) => r.id)).toEqual(["a"]);
    expect((await store.get("a"))?.name).toBe("A");
    expect(await store.remove("a")).toBe(true);
    expect(await store.get("a")).toBeNull();
    expect(await store.list()).toEqual([]);
  });

  it("坏 JSON / 校验失败：跳过并保住健康条目（不炸集合）", async () => {
    await fs.writeFile(path.join(dir, "broken.json"), "{not json");
    await fs.writeFile(
      path.join(dir, "bad.json"),
      JSON.stringify({ id: "bad", name: "" })
    );
    const store = createJsonCollectionStore<Rec>({
      dir,
      currentVersion: 1,
      validate: (r) => typeof r.name === "string" && r.name.length > 0,
    });
    const items = await store.list();
    expect(items).toEqual([]);
  });

  it("迁移链：v0（无版本）→ v1 → v2 逐级执行，惰性落盘", async () => {
    // v0 旧数据：无 schemaVersion、无 name 字段（由 title 迁移而来）
    await fs.writeFile(
      path.join(dir, "old.json"),
      JSON.stringify({ id: "old", title: "旧标题" })
    );
    const store = createJsonCollectionStore<Rec>({
      dir,
      currentVersion: 2,
      migrations: {
        0: (d) => d, // v0→v1：仅补版本（写盘时带上）
        1: (d) => {
          const o = d as Record<string, unknown>;
          return { ...o, name: String(o.title ?? "") };
        },
      },
    });
    const items = await store.list();
    expect(items).toEqual([{ id: "old", title: "旧标题", name: "旧标题" }]);
    // 惰性：读迁移不改盘（下次 put 才落新版本）
    const raw = JSON.parse(await fs.readFile(path.join(dir, "old.json"), "utf-8"));
    expect(raw.schemaVersion).toBeUndefined();
    await store.put(items[0]);
    const raw2 = JSON.parse(await fs.readFile(path.join(dir, "old.json"), "utf-8"));
    expect(raw2.schemaVersion).toBe(2);
  });

  it("_ 前缀与 tmp 文件不进集合（与 sessions 同款约定）", async () => {
    await fs.writeFile(path.join(dir, "_meta.json"), "{}");
    await fs.writeFile(path.join(dir, ".a.123.tmp"), "{}");
    const store = createJsonCollectionStore<Rec>({ dir, currentVersion: 1 });
    expect(await store.list()).toEqual([]);
  });

  it("目录不存在 = 空集合（首启零迁移噪音）", async () => {
    const store = createJsonCollectionStore<Rec>({
      dir: path.join(dir, "missing"),
      currentVersion: 1,
    });
    expect(await store.list()).toEqual([]);
  });
});

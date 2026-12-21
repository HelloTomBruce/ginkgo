import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAppStorage } from "./storage";

/** S2 应用私有存储：路径监狱 / 原子写 / 读改写 / 隔离 */

let testHome: string;

beforeEach(async () => {
  testHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-app-storage-"));
  process.env.GINKGO_HOME = testHome;
});

afterEach(async () => {
  delete process.env.GINKGO_HOME;
  await fs.rm(testHome, { recursive: true, force: true }).catch(() => {});
});

describe("createAppStorage", () => {
  it("appId 路径监狱：路径符 / 空串 / 大写 / 超长一律拒绝", () => {
    expect(() => createAppStorage({ appId: "../evil" })).toThrow(/appId 非法/);
    expect(() => createAppStorage({ appId: "" })).toThrow(/appId 非法/);
    expect(() => createAppStorage({ appId: "General" })).toThrow(/appId 非法/);
    expect(() => createAppStorage({ appId: "a".repeat(65) })).toThrow(/appId 非法/);
    expect(() => createAppStorage({ appId: "general" })).not.toThrow();
  });

  it("collection 名监狱：路径符拒绝", () => {
    const storage = createAppStorage({ appId: "general" });
    expect(() => storage.collection("../escape")).toThrow(/collection 名非法/);
    expect(() => storage.collection("")).toThrow(/collection 名非法/);
    expect(() => storage.collection("prefs")).not.toThrow();
  });

  it("get/set/update 往返 + 原子写（无残留 .tmp）", async () => {
    const storage = createAppStorage({ appId: "general" });
    const prefs = storage.collection<{ theme: string }>("prefs");
    expect(await prefs.get()).toBeUndefined();

    await prefs.set({ theme: "dark" });
    expect(await prefs.get()).toEqual({ theme: "dark" });

    const updated = await prefs.update((prev) => ({
      theme: prev?.theme === "dark" ? "light" : "dark",
    }));
    expect(updated).toEqual({ theme: "light" });

    const appDir = path.join(testHome, "data", "apps", "general");
    const files = await fs.readdir(appDir);
    expect(files).toEqual(["prefs.json"]);
  });

  it("应用间隔离：同 collection 名互不可见", async () => {
    const a = createAppStorage({ appId: "app_a" });
    const b = createAppStorage({ appId: "app_b" });
    await a.collection("kv").set({ v: 1 });
    expect(await b.collection("kv").get()).toBeUndefined();
    expect((await b.collection("kv").get()) ?? {}).toEqual({});
  });

  it("落点在 <home>/data/apps/<appId>/ 下", async () => {
    const storage = createAppStorage({ appId: "general" });
    await storage.collection("kv").set({ ok: true });
    const file = path.join(testHome, "data", "apps", "general", "kv.json");
    expect(JSON.parse(await fs.readFile(file, "utf-8"))).toEqual({ ok: true });
  });
});

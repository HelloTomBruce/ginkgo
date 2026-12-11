import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { WorkspaceStore, DEFAULT_WORKSPACE_ID } from "./workspaceStore";

describe("WorkspaceStore", () => {
  let tempFile: string;
  let tempDir: string;
  let store: WorkspaceStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ws-store-"));
    tempFile = path.join(tempDir, "_workspaces.json");
    store = new WorkspaceStore(tempFile);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("初始自动创建默认工作区", async () => {
    const list = await store.list();
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(DEFAULT_WORKSPACE_ID);
    expect(list[0].name).toBe("默认工作区");
  });

  it("支持创建与按应用过滤工作区", async () => {
    await store.create({
      name: "my-project",
      path: "/Users/test/my-project",
      appId: "general",
    });

    const generalList = await store.list("general");
    expect(generalList.some((w) => w.name === "my-project")).toBe(true);

    const analyticsList = await store.list("analytics");
    expect(analyticsList.some((w) => w.name === "my-project")).toBe(false);
  });

  it("路径相同时去重返回已有工作区", async () => {
    const first = await store.create({
      name: "proj",
      path: "/same/path",
      appId: "general",
    });
    const second = await store.create({
      name: "proj-duplicate",
      path: "/same/path",
      appId: "general",
    });
    expect(first.id).toBe(second.id);
  });

  it("同路径跨应用不复用旧记录：新建工作区归属请求方应用", async () => {
    // 回归背景：按 path 跨应用去重会把 A 应用挂载的目录复用给 B 应用，
    // 新会话绑定的 workspaceId 不在 B 应用的工作区列表里，侧栏兜底把它
    // 归入默认工作区（用户报告：选择器挂载成功但会话「跑到」默认工作区）。
    await store.create({ name: "proj", path: "/same/path", appId: "general" });
    const created = await store.create({
      name: "proj",
      path: "/same/path",
      appId: "analytics",
    });
    expect(created.appId).toBe("analytics");
    const analyticsList = await store.list("analytics");
    expect(analyticsList.some((w) => w.id === created.id)).toBe(true);
    const generalList = await store.list("general");
    expect(generalList.some((w) => w.id === created.id)).toBe(false);
  });

  it("选择器尾部斜杠路径与手输路径视为同一目录去重", async () => {
    // osascript POSIX path 自带尾部 "/"，手输入口没有——两个入口必须互认
    const picked = await store.create({
      name: "proj",
      path: "/same/path/",
      appId: "general",
    });
    const typed = await store.create({
      name: "proj",
      path: "/same/path",
      appId: "general",
    });
    expect(picked.id).toBe(typed.id);
  });

  it("创建时存储路径规范化（去尾部斜杠，根目录保留）", async () => {
    const ws = await store.create({
      name: "proj",
      path: "/same/path/",
      appId: "general",
    });
    expect(ws.path).toBe("/same/path");
    const root = await store.create({ name: "root", path: "/", appId: "general" });
    expect(root.path).toBe("/");
  });

  it("默认工作区不可删除", async () => {
    const res = await store.remove(DEFAULT_WORKSPACE_ID);
    expect(res).toBe(false);
  });

  it("支持工作区置顶与取消置顶，置顶项排在最前", async () => {
    const wsA = await store.create({ name: "proj-a", path: "/a", appId: "general" });
    const wsB = await store.create({ name: "proj-b", path: "/b", appId: "general" });

    const pinned = await store.setPinned(wsB.id, true);
    expect(pinned?.pinnedAt).toBeTypeOf("number");

    const list1 = await store.list("general");
    expect(list1.map((w) => w.id)).toEqual([wsB.id, DEFAULT_WORKSPACE_ID, wsA.id]);

    const unpinned = await store.setPinned(wsB.id, false);
    expect(unpinned?.pinnedAt).toBeUndefined();

    const list2 = await store.list("general");
    expect(list2.map((w) => w.id)).toEqual([DEFAULT_WORKSPACE_ID, wsA.id, wsB.id]);

    expect(await store.setPinned("ws_not_exist", true)).toBeNull();
  });
});

import { describe, it, expect } from "vitest";
import { InMemoryCheckpointer } from "./checkpointer";

describe("InMemoryCheckpointer 状态快照隔离（structuredClone）", () => {
  it("Map/Set/Date 等类型在 save/load 往返后保真（回归：JSON 序列化静默丢类型）", async () => {
    const cp = new InMemoryCheckpointer<Map<string, unknown>>();
    await cp.save({
      id: "cp-1",
      runId: "run-1",
      sessionId: "sess-1",
      node: "plan",
      createdAt: new Date("2026-01-01T00:00:00Z").getTime(),
      state: new Map<string, unknown>([
        ["list", new Set(["a", "b"])],
        ["at", new Date("2026-02-03T04:05:06Z")],
        ["nested", { deep: new Map([["k", 1]]) }],
      ]),
    });

    const loaded = await cp.load("cp-1");
    expect(loaded).toBeDefined();
    const state = loaded!.state;
    expect(state).toBeInstanceOf(Map);
    const list = state.get("list");
    expect(list).toBeInstanceOf(Set);
    expect([...(list as Set<string>)]).toEqual(["a", "b"]);
    expect(state.get("at")).toBeInstanceOf(Date);
    expect((state.get("at") as Date).toISOString()).toBe("2026-02-03T04:05:06.000Z");
    expect((state.get("nested") as { deep: Map<string, unknown> }).deep.get("k")).toBe(1);
  });

  it("存取互不共享引用：save 后修改原状态不影响已存快照，load 返回独立副本", async () => {
    const cp = new InMemoryCheckpointer<Record<string, unknown>>();
    const state = { counter: 1, tags: ["x"] };
    await cp.save({
      id: "cp-1",
      runId: "run-1",
      sessionId: "s",
      node: "build",
      createdAt: 1,
      state,
    });

    state.counter = 999;
    state.tags.push("y");

    const loaded = await cp.load("cp-1");
    expect(loaded?.state.counter).toBe(1);
    expect(loaded?.state.tags).toEqual(["x"]);

    // load 副本修改不回写
    loaded!.state.counter = 42;
    const again = await cp.load("cp-1");
    expect(again?.state.counter).toBe(1);
  });

  it("state 含不可克隆值时 save 抛 DataCloneError（契约：state 必须可 structuredClone）", async () => {
    const cp = new InMemoryCheckpointer<Record<string, unknown>>();

    let caught: unknown;
    try {
      await cp.save({
        id: "cp-bad",
        runId: "run-1",
        sessionId: "sess-1",
        node: "plan",
        createdAt: Date.now(),
        state: { fn: () => 1 },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("DataCloneError");
    // 抛错不留半写状态：该检查点不可加载
    await expect(cp.load("cp-bad")).resolves.toBeUndefined();
  });
});

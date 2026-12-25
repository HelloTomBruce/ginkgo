import { describe, it, expect, vi, afterEach } from "vitest";
import { SessionStreamHub } from "./streamHub";
import { InMemoryTaskStore } from "./taskStore";

/**
 * 多副本内存后端：声明 multiReplica 让构造器启动定时清扫链（继承 InMemory 的
 * no-op sweepOrphans 即可——本文件只关心定时器链拓扑，不关心回收结果）。
 */
class MultiReplicaMemoryStore extends InMemoryTaskStore {
  readonly multiReplica = true;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionStreamHub 定时清扫链拓扑", () => {
  it("构造（多副本）恰好启动 1 条清扫定时器链", () => {
    vi.useFakeTimers();
    const hub = new SessionStreamHub({
      store: new MultiReplicaMemoryStore(),
      instanceId: "instance-a",
      sweepIntervalMs: 1000,
    });
    expect(vi.getTimerCount()).toBe(1);
    // 单机后端不启动清扫器
    const single = new SessionStreamHub({
      store: new InMemoryTaskStore(),
      instanceId: "instance-b",
      sweepIntervalMs: 1000,
    });
    expect(vi.getTimerCount()).toBe(1);
    void single;
    void hub;
  });

  it("手动 sweepOnce 为单次清扫：重复调用不叠加定时器链（回归：旧实现在 finally 无条件续链）", async () => {
    vi.useFakeTimers();
    const hub = new SessionStreamHub({
      store: new MultiReplicaMemoryStore(),
      instanceId: "instance-a",
      sweepIntervalMs: 1000,
    });

    // 修复前的缺陷：每手动调一次 sweepOnce 就在 finally 里 scheduleSweep，
    // 与构造链叠加成多条永续定时器；修复后手动调用只清扫、不续链。
    await hub.sweepOnce();
    await hub.sweepOnce();
    await hub.sweepOnce();
    expect(vi.getTimerCount()).toBe(1);
  });

  it("自动续链仅存在于启动链路：定时器触发后重新排程，始终恰好 1 个", async () => {
    vi.useFakeTimers();
    // 仅需构造副作用（启动清扫链）；本用例不直接操作 hub 实例
    void new SessionStreamHub({
      store: new MultiReplicaMemoryStore(),
      instanceId: "instance-a",
      sweepIntervalMs: 1000,
    });

    // 连续推进 3 个周期（含 ±20% 抖动余量）：runSweep 清扫后 scheduleSweep 重排，
    // scheduleSweep 先 clearTimeout 旧 timer 再挂新的——定时器数恒为 1，不累积。
    for (let round = 0; round < 3; round++) {
      await vi.advanceTimersByTimeAsync(1300);
      expect(vi.getTimerCount()).toBe(1);
    }
  });

  it("scheduleSweep 覆盖前清理旧 timer：手动触发与自动链交错也不会翻倍", async () => {
    vi.useFakeTimers();
    const hub = new SessionStreamHub({
      store: new MultiReplicaMemoryStore(),
      instanceId: "instance-a",
      sweepIntervalMs: 1000,
    });

    // 手动清扫与自动链推进交错进行（回归：旧 scheduleSweep 直接覆盖 sweepTimer 造成泄漏）
    await hub.sweepOnce();
    await vi.advanceTimersByTimeAsync(1300);
    await hub.sweepOnce();
    await vi.advanceTimersByTimeAsync(1300);
    expect(vi.getTimerCount()).toBe(1);
  });
});

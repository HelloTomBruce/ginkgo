import { describe, it, expect } from "vitest";
import { createAdmissionGate } from "./admission";

describe("createAdmissionGate 并发准入闸门", () => {
  it("齐发请求不会同时穿透：limit=2 时 5 个并发只放行 2 个", async () => {
    const gate = createAdmissionGate({ limit: 2, runningCount: async () => 0 });
    const results = await Promise.all(Array.from({ length: 5 }, () => gate.tryAcquire()));
    expect(results.filter((lease) => lease !== null)).toHaveLength(2);
    expect(gate.reservedCount()).toBe(2);
  });

  it("存储层已 running 的任务计入上限", async () => {
    const gate = createAdmissionGate({ limit: 2, runningCount: async () => 2 });
    expect(await gate.tryAcquire()).toBeNull();
    expect(gate.reservedCount()).toBe(0);
  });

  it("租约释放后可再次准入，且 release 幂等", async () => {
    const gate = createAdmissionGate({ limit: 1, runningCount: async () => 0 });
    const lease = await gate.tryAcquire();
    expect(lease).not.toBeNull();
    expect(await gate.tryAcquire()).toBeNull();

    lease!.release();
    lease!.release(); // 幂等：重复释放不得把占位减成负数或误放行
    expect(gate.reservedCount()).toBe(0);

    expect(await gate.tryAcquire()).not.toBeNull();
    expect(gate.reservedCount()).toBe(1);
  });

  it("runningCount 抛错不毒化后续准入（锁链自愈）", async () => {
    let fail = true;
    const gate = createAdmissionGate({
      limit: 1,
      runningCount: async () => {
        if (fail) throw new Error("boom");
        return 0;
      },
    });
    await expect(gate.tryAcquire()).rejects.toThrow("boom");
    fail = false;
    expect(await gate.tryAcquire()).not.toBeNull();
  });

  it("注册成功后的任务与未注册占位合计不超限", async () => {
    let running = 0;
    const gate = createAdmissionGate({ limit: 2, runningCount: async () => running });
    const first = await gate.tryAcquire();
    const second = await gate.tryAcquire();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    // 第一个任务注册成功：真实计数 +1，占位 -1，合计仍为 2
    running = 1;
    first!.release();
    expect(await gate.tryAcquire()).toBeNull();

    running = 0;
    second!.release();
    expect(await gate.tryAcquire()).not.toBeNull();
  });
});

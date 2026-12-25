import { describe, it, expect } from "vitest";
import { HarnessCore } from "./core";
import { InMemoryTaskStore } from "./stream/taskStore";
import { InMemoryCostLedger } from "./finops/costLedger";

describe("HarnessCore 统一门面底座", () => {
  it("默认配置实例化 HarnessCore，各子系统正常初始化", () => {
    const harness = new HarnessCore();

    expect(harness.config.resilience.timeoutMs).toBe(30000);
    expect(harness.config.stream.storeType).toBe("memory");
    expect(harness.mcp).toBeDefined();
    expect(harness.streamHub).toBeDefined();
    expect(harness.taskStore).toBeInstanceOf(InMemoryTaskStore);
    expect(harness.costLedger).toBeInstanceOf(InMemoryCostLedger);
  });

  it("支持传入部分配置并正确覆盖", () => {
    const harness = new HarnessCore({
      graph: {
        maxSteps: 30,
      },
      resilience: {
        timeoutMs: 15000,
      },
    });

    expect(harness.config.graph.maxSteps).toBe(30);
    expect(harness.config.resilience.timeoutMs).toBe(15000);
    // 未覆盖的保留默认值
    expect(harness.config.resilience.maxRetries).toBe(3);
  });

  it("updateConfig 支持运行时热更新补丁", () => {
    const harness = new HarnessCore();
    expect(harness.config.graph.maxSteps).toBe(25);

    const updated = harness.updateConfig({
      graph: {
        maxSteps: 50,
      },
    });

    expect(updated.graph.maxSteps).toBe(50);
    expect(harness.config.graph.maxSteps).toBe(50);
  });

  it("unimplemented 配置字段仅解析透传（不出现在行为断言中）", () => {
    // 调研确认的运行时零消费字段（taskTtlMs / maxConcurrent / maxPoolSize /
    // sampleRate / pricingOverrides 等）：schema 合法、可写入、可读回，
    // 但调整它们不改变任何运行时行为——此处只断言解析透传不抛错。
    const harness = new HarnessCore({
      stream: { taskTtlMs: 60_000 },
      mcp: { maxPoolSize: 9 },
    });
    expect(harness.config.stream.taskTtlMs).toBe(60_000);
    expect(harness.config.mcp.maxPoolSize).toBe(9);
  });
});

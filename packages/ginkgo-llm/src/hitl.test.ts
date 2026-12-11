// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { createHumanInputTool } from "./hitl";

/**
 * HITL 挂起工具的编排接缝：挂起生效（onSuspended）的调用时机与零回归面。
 *
 * 背景缺陷（2026-12 实测）：execute 只持久化+下发 annotation，编排层无终止
 * 动作——模型若不在工具返回后自觉收尾，流持续悬挂，客户端输入框被
 * streaming 态锁死（用户无法回复，死锁）。onSuspended 接线 = 切断 provider
 * 生成让流自然收尾（budget 熔断同款通道）。
 */

const noopTelemetry = { emit: vi.fn() } as never;

function makeDeps(overrides: Record<string, unknown> = {}) {
  const writes: string[] = [];
  return {
    deps: {
      telemetry: noopTelemetry,
      runId: "run_hitl" as never,
      dataStream: {
        writeData: vi.fn(() => writes.push("writeData")),
        writeMessageAnnotation: vi.fn(() => writes.push("writeMessageAnnotation")),
        write: vi.fn(),
      } as never,
      sessions: undefined,
      clientSessionId: undefined,
      ...overrides,
    },
    writes,
  };
}

describe("createHumanInputTool 挂起生效接缝", () => {
  it("execute 触发 onSuspended（编排层切断 provider 生成的信号）", async () => {
    const onSuspended = vi.fn();
    const { deps } = makeDeps({ onSuspended });
    const tool = createHumanInputTool(deps as never);

    const result = (await tool.execute!(
      { purpose: "question", instruction: "请补充缺失参数" },
      { toolCallId: "t1", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result.success).toBe(true);
    expect(result.pending).toBe(true);
    expect(onSuspended).toHaveBeenCalledTimes(1);
  });

  it("调用顺序：持久化与时间线下发先于 onSuspended（回调抛错也不丢挂起态）", async () => {
    const order: string[] = [];
    const sessions = {
      getContext: vi.fn(async () => undefined),
      updateContext: vi.fn(async () => {
        order.push("persist");
      }),
    };
    const onSuspended = vi.fn(() => order.push("suspend"));
    const { deps } = makeDeps({ onSuspended, sessions, clientSessionId: "sess_1" });
    const tool = createHumanInputTool(deps as never);

    await tool.execute!(
      { purpose: "credentials", instruction: "请提供 API Key" },
      { toolCallId: "t2", messages: [] } as never
    );

    expect(order).toEqual(["persist", "suspend"]);
  });

  it("onSuspended 抛错不得让工具失败（吞掉 + 遥测告警，避免模型重试产生第二张卡片）", async () => {
    const telemetry = { emit: vi.fn() };
    const { deps } = makeDeps({
      telemetry,
      onSuspended: () => {
        throw new Error("hook boom");
      },
    });
    const tool = createHumanInputTool(deps as never);

    const result = (await tool.execute!(
      { purpose: "question", instruction: "请补充缺失参数" },
      { toolCallId: "t4", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result).toMatchObject({ success: true, pending: true });
    expect(telemetry.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "warn", code: "SUSPEND_HOOK_FAILED" })
    );
  });

  it("未注入 onSuspended（旧消费方）零回归：execute 正常返回 pending", async () => {
    const { deps } = makeDeps();
    const tool = createHumanInputTool(deps as never);

    const result = (await tool.execute!(
      { purpose: "confirmation", instruction: "确认发布？" },
      { toolCallId: "t3", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result).toMatchObject({ success: true, pending: true });
  });
});

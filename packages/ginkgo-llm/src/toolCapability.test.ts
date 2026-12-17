// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { jsonSchema, type LlmTool } from "./ai";
import { instrumentTools } from "./toolCapability";
import type { TelemetrySink } from "@ginkgolab/harness-core";

/** 空遥测槽（不关心事件的用例用） */
const silentSink: TelemetrySink = { emit: () => {} };

function baseCtx(toolTimeoutMs?: number) {
  return {
    runId: "run-test-1" as const,
    sessionId: "sess-test-1",
    sourceId: "test",
    telemetry: silentSink,
    toolTimeoutMs,
  };
}

function makeTool(execute: (args: unknown) => Promise<unknown>, extra?: Record<string, unknown>): LlmTool {
  return {
    description: "test tool",
    inputSchema: jsonSchema({ type: "object", properties: {}, additionalProperties: true }),
    execute: execute as never,
    ...extra,
  } as LlmTool;
}

describe("instrumentTools: 统一超时兜底（T2）", () => {
  it("未声明 hasOwnTimeout 的慢工具超时后收敛为 toolFailure（模型可见，不抛流级异常）", async () => {
    const tools = {
      slow_tool: makeTool(async () => {
        await new Promise((r) => setTimeout(r, 80));
        return "done";
      }),
    };
    const wrapped = instrumentTools(tools, baseCtx(20));

    const res = (await wrapped.slow_tool.execute!(
      {},
      { messages: [], toolCallId: "c1" }
    )) as { isError?: boolean; error?: string };

    expect(res.isError).toBe(true);
    expect(res.error).toContain("slow_tool");
    expect(res.error).toContain("timed out after 20ms");
    // 文案红线：必须明确禁止原样重试（与 deadlockGuard 的签名计数语义对齐），
    // 引导换工具/缩范围/如实收尾
    expect(res.error).toContain("不要用相同参数原样重试");
    expect(res.error).not.toContain("请重试");
  });

  it("声明 hasOwnTimeout 的慢工具跳过统一上限（即使执行时间超过 toolTimeoutMs）", async () => {
    const tools = {
      own_timeout_tool: makeTool(async () => {
        await new Promise((r) => setTimeout(r, 80));
        return "own-timeout-ok";
      }, { hasOwnTimeout: true }),
    };
    const wrapped = instrumentTools(tools, baseCtx(20));

    const res = await wrapped.own_timeout_tool.execute!(
      {},
      { messages: [], toolCallId: "c1" }
    );
    expect(res).toBe("own-timeout-ok");
  });

  it("toolTimeoutMs 缺省或 <=0 时不挂超时切面（慢工具原样完成）", async () => {
    const tools = {
      slow_tool: makeTool(async () => {
        await new Promise((r) => setTimeout(r, 40));
        return "slow-ok";
      }),
    };
    for (const timeout of [undefined, 0, -1]) {
      const wrapped = instrumentTools(tools, baseCtx(timeout));
      const res = await wrapped.slow_tool.execute!(
        {},
        { messages: [], toolCallId: "c1" }
      );
      expect(res).toBe("slow-ok");
    }
  });

  it("普通异常仍被 safeExecutionAspect 收敛为 toolFailure；AbortError 透传", async () => {
    const tools = {
      boom_tool: makeTool(async () => {
        throw new Error("boom");
      }),
      abort_tool: makeTool(async () => {
        throw Object.assign(new Error("canceled"), { name: "AbortError" });
      }),
    };
    const wrapped = instrumentTools(tools, baseCtx(5000));

    const boomRes = (await wrapped.boom_tool.execute!(
      {},
      { messages: [], toolCallId: "c1" }
    )) as { isError?: boolean; error?: string };
    expect(boomRes.isError).toBe(true);
    expect(boomRes.error).toContain("boom");

    await expect(
      wrapped.abort_tool.execute!({}, { messages: [], toolCallId: "c2" })
    ).rejects.toThrow("canceled");
  });

  it("mutating 声明经 metadata 传递，plan 档拦截 mutating 工具（切面共存回归）", async () => {
    const tools = {
      write_tool: makeTool(async () => "written", { mutating: true }),
    };
    const wrapped = instrumentTools(tools, { ...baseCtx(5000), mode: "plan" });

    const res = (await wrapped.write_tool.execute!(
      {},
      { messages: [], toolCallId: "c1" }
    )) as { isError?: boolean; error?: string };
    expect(res.isError).toBe(true);
    expect(res.error).toContain("Plan");
  });
});

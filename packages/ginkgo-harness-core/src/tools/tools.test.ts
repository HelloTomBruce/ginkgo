import { describe, it, expect } from "vitest";
import type { HcTool } from "../ai";
import { z } from "zod";
import {
  composeToolInterceptors,
  createTelemetryInterceptor,
  createTimeoutInterceptor,
  ToolTimeoutError,
} from "./index";
import type { RunId, TelemetrySink } from "../telemetry/telemetry";

const dummyParameters = z.object({});

describe("harness-core: tools interceptors", () => {
  it("passes through tools unmodified if interceptor list is empty", () => {
    const rawTools: Record<string, HcTool> = {
      test: {
        description: "demo",
        inputSchema: dummyParameters,
        execute: async () => "ok",
      },
    };
    const wrapped = composeToolInterceptors(rawTools, []);
    expect(wrapped).toBe(rawTools);
  });

  it("chains interceptors in onion order and preserves arguments", async () => {
    const callOrder: string[] = [];

    const interceptorA = async (args: unknown, _ctx: unknown, next: (a?: unknown) => Promise<unknown>) => {
      callOrder.push("A_in");
      const res = await next(args);
      callOrder.push("A_out");
      return res;
    };

    const interceptorB = async (args: unknown, _ctx: unknown, next: (a?: unknown) => Promise<unknown>) => {
      callOrder.push("B_in");
      const res = await next(args);
      callOrder.push("B_out");
      return res;
    };

    const rawTools: Record<string, HcTool> = {
      compute: {
        description: "add",
        inputSchema: dummyParameters,
        execute: async (args: unknown) => {
          callOrder.push("execute");
          return ((args as { val: number }).val) * 2;
        },
      },
    };

    const wrapped = composeToolInterceptors(rawTools, [interceptorA, interceptorB]);
    const res = await wrapped.compute.execute!({ val: 5 }, { messages: [], toolCallId: "c1" });

    expect(res).toBe(10);
    expect(callOrder).toEqual(["A_in", "B_in", "execute", "B_out", "A_out"]);
  });

  it("telemetry interceptor records duration, bytes, and ok status", async () => {
    const emittedEvents: Array<Record<string, unknown>> = [];
    const sink: TelemetrySink = {
      emit: (e) => emittedEvents.push(e as Record<string, unknown>),
    };

    const interceptor = createTelemetryInterceptor({
      telemetry: sink,
      runId: "run_test_123" as RunId,
    });

    const rawTools: Record<string, HcTool> = {
      successTool: {
        inputSchema: dummyParameters,
        execute: async () => ({ hello: "world" }),
      },
      failureTool: {
        inputSchema: dummyParameters,
        execute: async () => {
          throw new Error("tool failed");
        },
      },
    };

    const wrapped = composeToolInterceptors(rawTools, [interceptor]);

    await wrapped.successTool.execute!({}, { messages: [], toolCallId: "c1" });
    expect(emittedEvents.length).toBe(1);
    expect(emittedEvents[0].type).toBe("tool_result");
    expect(emittedEvents[0].ok).toBe(true);
    expect((emittedEvents[0].bytes as number)).toBeGreaterThan(0);
    expect((emittedEvents[0].durationMs as number)).toBeGreaterThanOrEqual(0);

    await expect(wrapped.failureTool.execute!({}, { messages: [], toolCallId: "c1" })).rejects.toThrow("tool failed");
    expect(emittedEvents.length).toBe(2);
    expect(emittedEvents[1].ok).toBe(false);
  });

  it("timeout interceptor throws ToolTimeoutError on slow tools", async () => {
    const interceptor = createTimeoutInterceptor(20);

    const rawTools: Record<string, HcTool> = {
      slowTool: {
        inputSchema: dummyParameters,
        execute: async () => {
          await new Promise((r) => setTimeout(r, 100));
          return "slow";
        },
      },
      fastTool: {
        inputSchema: dummyParameters,
        execute: async () => "fast",
      },
    };

    const wrapped = composeToolInterceptors(rawTools, [interceptor]);

    const fastRes = await wrapped.fastTool.execute!({}, { messages: [], toolCallId: "c1" });
    expect(fastRes).toBe("fast");

    await expect(wrapped.slowTool.execute!({}, { messages: [], toolCallId: "c1" })).rejects.toThrow(ToolTimeoutError);
  });

  it("timeout interceptor passes through tools declaring hasOwnTimeout (T2)", async () => {
    const interceptor = createTimeoutInterceptor(20);

    const rawTools: Record<string, HcTool> = {
      // T2：自带执行超时的工具（如 run_command / MCP callTool）。上层 instrumentTools
      // 经 getContext 把工具的 hasOwnTimeout 声明注入 ctx.metadata，切面必须放行，
      // 即使执行时间超过统一上限也不误杀
      ownTimeoutTool: {
        inputSchema: dummyParameters,
        hasOwnTimeout: true,
        execute: async () => {
          await new Promise((r) => setTimeout(r, 60));
          return "own-timeout-ok";
        },
      } as HcTool,
    };

    const wrapped = composeToolInterceptors(rawTools, [interceptor], (toolName) => {
      const t = rawTools[toolName] as { hasOwnTimeout?: unknown } | undefined;
      return t?.hasOwnTimeout === true ? { metadata: { hasOwnTimeout: true } } : {};
    });

    const res = await wrapped.ownTimeoutTool.execute!({}, { messages: [], toolCallId: "c1" });
    expect(res).toBe("own-timeout-ok");
  });

  it("timeout interceptor is a no-op when timeoutMs <= 0", async () => {
    const interceptor = createTimeoutInterceptor(0);

    const rawTools: Record<string, HcTool> = {
      slowTool: {
        inputSchema: dummyParameters,
        execute: async () => {
          await new Promise((r) => setTimeout(r, 40));
          return "slow-ok";
        },
      },
    };

    const wrapped = composeToolInterceptors(rawTools, [interceptor]);
    const res = await wrapped.slowTool.execute!({}, { messages: [], toolCallId: "c1" });
    expect(res).toBe("slow-ok");
  });
});

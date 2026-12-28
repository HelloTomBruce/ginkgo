// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { createFinishStage } from "./finishPipeline";

/**
 * TASK-124 · hook outcome 遥测（llm 段）：onTaskFinish fire-and-forget 链路
 * 的 outcome 以 HOOK_OUTCOME 遥测事件落流（detail = 结构化 JSON：
 * hook/appId/sessionId/ok/error/durationMs；runId/sessionId 同在事件顶层）。
 *
 * T0.4 F6：此前 `.catch(() => {})` 把应用收尾钩子的异常静默吞掉——plan 交接
 * 断腿（high criticality）无任何报错信号。本文件固化两型 outcome：
 *   - 成功：ok:true + durationMs（正常收尾的时延观测点）；
 *   - 失败：ok:false + error，且不再产生 unhandled rejection（fire-and-forget
 *     纪律保持：遥测 sink 自身异常也被兜底）。
 */

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeStage(onTaskFinish?: () => Promise<void>) {
  const writes: Array<Record<string, unknown>> = [];
  const telemetry = { emit: vi.fn() };
  const stage = createFinishStage({
    telemetry,
    runId: "run_hook" as never,
    sessionIdForEvents: "sess_hook",
    dataStream: {
      write: (chunk: Record<string, unknown>) => writes.push(chunk),
    } as never,
    deliverable: {
      evidenceMarkers: [],
      planModeMarkers: [],
      toolDescription: "终态",
      rejectReason: "无产出",
      wrapUpWithArtifact: "",
      wrapUpPlainText: "",
    },
    mode: "build",
    confirm: false,
    clientAppId: "demo_app",
    clientSessionId: "sess_hook",
    taskTokenBudget: null,
    budgetAbortController: new AbortController(),
    persistResumable: vi.fn(),
    tenantId: "t",
    model: "m",
    startTs: Date.now(),
    onTaskFinish,
  });
  return { stage, telemetry };
}

function hookOutcomeEvents(telemetry: { emit: ReturnType<typeof vi.fn> }) {
  return telemetry.emit.mock.calls
    .map((c) => c[0] as { code?: string; detail?: string })
    .filter((e) => e.code === "HOOK_OUTCOME");
}

describe("FinishStage.onTaskFinish outcome 遥测（HOOK_OUTCOME）", () => {
  it("成功型：ok:true + durationMs，runId/sessionId 在事件顶层，fire-and-forget 不阻塞 onFinish", async () => {
    const { stage, telemetry } = makeStage(async () => {});

    // onFinish 同步返回（不等待钩子）——默认不阻塞流
    expect(() => stage.onFinish({ usage: { inputTokens: 100, outputTokens: 10 } })).not.toThrow();

    await flushAsync();

    const events = hookOutcomeEvents(telemetry);
    expect(events).toHaveLength(1);
    const payload = JSON.parse(events[0].detail!) as {
      hook: string;
      appId: string;
      sessionId: string | null;
      ok: boolean;
      error?: string;
      durationMs: number;
    };
    expect(payload).toMatchObject({
      hook: "onTaskFinish",
      appId: "demo_app",
      sessionId: "sess_hook",
      ok: true,
    });
    expect(payload.error).toBeUndefined();
    expect(typeof payload.durationMs).toBe("number");
    // 事件顶层关联字段（可按 run 聚合）
    const rawEvent = telemetry.emit.mock.calls.find(
      (c) => (c[0] as { code?: string }).code === "HOOK_OUTCOME"
    )![0] as { type: string; runId: string; sessionId?: string };
    expect(rawEvent.type).toBe("warn");
    expect(rawEvent.runId).toBe("run_hook");
    expect(rawEvent.sessionId).toBe("sess_hook");
  });

  it("失败型：ok:false + error 结构化落遥测，且不产生 unhandled rejection", async () => {
    const { stage, telemetry } = makeStage(async () => {
      throw new Error("app hook failed");
    });

    stage.onFinish({ usage: { inputTokens: 100, outputTokens: 10 } });
    await flushAsync();

    const events = hookOutcomeEvents(telemetry);
    expect(events).toHaveLength(1);
    const payload = JSON.parse(events[0].detail!) as {
      ok: boolean;
      error?: string;
    };
    expect(payload.ok).toBe(false);
    expect(payload.error).toBe("app hook failed");
  });

  it("未注入 onTaskFinish：零 HOOK_OUTCOME 事件（无消费者不产生噪声）", async () => {
    const { stage, telemetry } = makeStage(undefined);
    stage.onFinish({ usage: { inputTokens: 1, outputTokens: 1 } });
    await flushAsync();
    expect(hookOutcomeEvents(telemetry)).toHaveLength(0);
  });

  it("遥测 sink 自身抛错：链路不产生 unhandled rejection（fire-and-forget 纪律）", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const stage = createFinishStage({
      // 仅在 HOOK_OUTCOME 事件时抛错（onFinish 前段的既有遥测不受影响——
      // 真实 sink 由 compositeSink 逐下游兜底，这里模拟下游抛错的极端形态）
      telemetry: {
        emit: (event: unknown) => {
          if ((event as { code?: string }).code === "HOOK_OUTCOME") {
            throw new Error("sink down");
          }
        },
      },
      runId: "run_sink" as never,
      sessionIdForEvents: "sess_sink",
      dataStream: { write: (c: Record<string, unknown>) => writes.push(c) } as never,
      deliverable: {
        evidenceMarkers: [],
        planModeMarkers: [],
        toolDescription: "终态",
        rejectReason: "无产出",
        wrapUpWithArtifact: "",
        wrapUpPlainText: "",
      },
      mode: "build",
      confirm: false,
      clientAppId: "demo_app",
      clientSessionId: "sess_sink",
      taskTokenBudget: null,
      budgetAbortController: new AbortController(),
      persistResumable: vi.fn(),
      tenantId: "t",
      model: "m",
      startTs: Date.now(),
      onTaskFinish: async () => {},
    });

    expect(() => stage.onFinish({ usage: { inputTokens: 1, outputTokens: 1 } })).not.toThrow();
    await flushAsync();
    // 无 unhandled rejection 即通过（vitest 默认将其计为测试失败）
  });
});

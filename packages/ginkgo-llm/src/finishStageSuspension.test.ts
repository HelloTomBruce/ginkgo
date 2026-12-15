// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  createFinishStage,
  SUSPENSION_STATUS,
  SUSPENSION_TERMINATION,
} from "./finishPipeline";
import { RESUMABLE_TERMINATIONS } from "./resumable";

/**
 * HITL 挂起终态（回归防线）：挂起必须是**正常暂停**——
 * - 下发 task_finish{awaiting_human_input, paused, resumable:false}；
 * - 清 resumable 标记（用户回复即恢复，不靠"继续"入口）；
 * - 不是可续跑终止原因（否则被当成崩溃/截断处理）；
 * - 幂等，且挂起后到达的 onFinish 不得覆盖终态。
 */
function makeStage() {
  const writes: Array<Record<string, unknown>> = [];
  const persistResumable = vi.fn();
  const telemetry = { emit: vi.fn() };
  const stage = createFinishStage({
    telemetry,
    runId: "run_susp" as never,
    sessionIdForEvents: "sess_1",
    dataStream: {
      // v5 writer：write(UIMessageChunk)；平台载荷统一为 data-ginkgo part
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
    clientAppId: "demo",
    clientSessionId: "sess_1",
    taskTokenBudget: null,
    budgetAbortController: new AbortController(),
    persistResumable,
    tenantId: "t",
    model: "m",
    startTs: Date.now(),
  });
  return { stage, writes, persistResumable, telemetry };
}

describe("FinishStage.markSuspended", () => {
  it("写入挂起终态（awaiting_human_input / paused / 非 resumable）并清 resumable", () => {
    const { stage, writes, persistResumable } = makeStage();
    stage.markSuspended();

    // v5：平台载荷统一为 data-ginkgo part，业务载荷在 .data
    expect(writes).toEqual([
      {
        type: "data-ginkgo",
        id: "task_finish",
        data: {
          type: "task_finish",
          termination: SUSPENSION_TERMINATION,
          status: SUSPENSION_STATUS,
          resumable: false,
        },
      },
    ]);
    expect(persistResumable).toHaveBeenCalledWith(SUSPENSION_TERMINATION, SUSPENSION_STATUS);
    expect(stage.isSuspended()).toBe(true);
  });

  it("挂起不是可续跑终止原因（不得被当成崩溃/截断）", () => {
    expect(RESUMABLE_TERMINATIONS.has(SUSPENSION_TERMINATION)).toBe(false);
  });

  it("幂等：重复标记只下发一次终态", () => {
    const { stage, writes, persistResumable } = makeStage();
    stage.markSuspended();
    stage.markSuspended();
    expect(writes).toHaveLength(1);
    expect(persistResumable).toHaveBeenCalledTimes(1);
  });

  it("挂起后到达的 onFinish 不再二次收尾（不覆盖终态）", () => {
    const { stage, writes, persistResumable } = makeStage();
    stage.markSuspended();
    stage.onFinish({ usage: { inputTokens: 10, outputTokens: 5 } });
    expect(
      writes.filter((chunk) => (chunk.data as { type?: string })?.type === "task_finish")
    ).toHaveLength(1);
    expect(persistResumable).toHaveBeenCalledTimes(1);
  });

  it("未挂起时 onFinish 行为不变（自然终态照旧下发）", () => {
    const { stage, writes } = makeStage();
    stage.onFinish({ usage: { inputTokens: 10, outputTokens: 5 } });
    const finish = (
      writes.find((chunk) => (chunk.data as { type?: string })?.type === "task_finish") as {
        data?: Record<string, unknown>;
      }
    )?.data;
    expect(finish).toMatchObject({ termination: "natural", status: "completed" });
  });
});

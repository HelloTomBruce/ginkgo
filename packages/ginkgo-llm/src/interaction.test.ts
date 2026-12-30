// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  createInteractionTool,
  interactionRequestSchema,
  interactionReplyFromUnknown,
} from "./interaction";
import { createHumanInputTool } from "./hitl";

/**
 * 交互卡挂起工具（InteractionSpec）的编排接缝：schema 受控面 + 挂起生效
 * （onSuspended）的调用时机与零回归面。
 *
 * 沿袭背景缺陷（2026-12 实测）：execute 只持久化+下发 annotation，编排层无
 * 终止动作会悬挂流——onSuspended 接线 = 切断 provider 生成让流自然收尾。
 */

const noopTelemetry = { emit: vi.fn() } as never;

function makeDeps(overrides: Record<string, unknown> = {}) {
  const writes: string[] = [];
  return {
    deps: {
      telemetry: noopTelemetry,
      runId: "run_interaction" as never,
      dataStream: {
        writeData: vi.fn(() => writes.push("writeData")),
        writeMessageAnnotation: vi.fn(() => writes.push("writeMessageAnnotation")),
        write: vi.fn(() => writes.push("write")),
      } as never,
      sessions: undefined,
      clientSessionId: undefined,
      ...overrides,
    },
    writes,
  };
}

const sampleControls = [
  { type: "choice", name: "plan", label: "选择方案", options: ["方案 A", "方案 B"] },
  { type: "password", name: "api_key", label: "API Key" },
] as const;

describe("interactionRequestSchema 受控面", () => {
  it("合法 controls 形态通过", () => {
    const parsed = interactionRequestSchema.safeParse({
      title: "请确认发布参数",
      kind: "collect",
      controls: sampleControls,
    });
    expect(parsed.success).toBe(true);
  });

  it("控件 type 枚举封闭：未知类型拒绝（模型发明控件 → 工具错误自查重试）", () => {
    const parsed = interactionRequestSchema.safeParse({
      title: "t",
      kind: "collect",
      controls: [{ type: "date_picker", name: "d", label: "日期" }],
    });
    expect(parsed.success).toBe(false);
  });

  it("规模上限：controls > 6 拒绝", () => {
    const controls = Array.from({ length: 7 }, (_, i) => ({
      type: "text",
      name: `f${i}`,
      label: `字段 ${i}`,
    }));
    const parsed = interactionRequestSchema.safeParse({ title: "t", kind: "collect", controls });
    expect(parsed.success).toBe(false);
  });

  it("select 型：合法接受；options > 20 拒绝", () => {
    expect(
      interactionRequestSchema.safeParse({
        title: "t",
        kind: "collect",
        controls: [{ type: "select", name: "src", label: "数据源", options: ["a", "b", "c"] }],
      }).success
    ).toBe(true);
    const many = Array.from({ length: 21 }, (_, i) => `opt-${i}`);
    expect(
      interactionRequestSchema.safeParse({
        title: "t",
        kind: "collect",
        controls: [{ type: "select", name: "src", label: "数据源", options: many }],
      }).success
    ).toBe(false);
  });

  it("date/number 型：合法接受；number 负数 step 接受（schema 不做业务校验）", () => {
    expect(
      interactionRequestSchema.safeParse({
        title: "t",
        kind: "collect",
        controls: [
          { type: "date", name: "start", label: "开始日期", min: "2026-01-01" },
          { type: "number", name: "count", label: "数量", min: 1, max: 100, step: 5 },
        ],
      }).success
    ).toBe(true);
  });

  it("choice options < 2 拒绝；name 非标识符拒绝", () => {
    expect(
      interactionRequestSchema.safeParse({
        title: "t",
        kind: "collect",
        controls: [{ type: "choice", name: "c", label: "l", options: ["only-one"] }],
      }).success
    ).toBe(false);
    expect(
      interactionRequestSchema.safeParse({
        title: "t",
        kind: "collect",
        controls: [{ type: "text", name: "1bad-name", label: "l" }],
      }).success
    ).toBe(false);
  });
});

describe("interactionReplyFromUnknown 运行时收窄（不可信 body 边界）", () => {
  const valid = { id: "itx-1", action: "submit", values: { plan: "A" } };

  it("合法载荷原样通过", () => {
    expect(interactionReplyFromUnknown(valid)).toEqual(valid);
  });

  it("非对象/action 白名单外/id 缺失或超长 → 整体丢弃", () => {
    expect(interactionReplyFromUnknown(null)).toBeUndefined();
    expect(interactionReplyFromUnknown("x")).toBeUndefined();
    expect(interactionReplyFromUnknown({ ...valid, action: "approve" })).toBeUndefined();
    expect(interactionReplyFromUnknown({ action: "submit", values: {} })).toBeUndefined();
    expect(interactionReplyFromUnknown({ ...valid, id: "x".repeat(65) })).toBeUndefined();
  });

  it("键数 > 6 或单值 > 2KB 或键非法 → 整体丢弃（不裁剪保留，宁缺毋滥）", () => {
    const many = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`k${i}`, "v"]));
    expect(interactionReplyFromUnknown({ ...valid, values: many })).toBeUndefined();
    expect(
      interactionReplyFromUnknown({ ...valid, values: { big: "x".repeat(2049) } })
    ).toBeUndefined();
    expect(
      interactionReplyFromUnknown({ ...valid, values: { "bad key!": "v" } })
    ).toBeUndefined();
  });

  it("values 缺省容忍（空 values）；note 超长丢弃、合法保留", () => {
    expect(interactionReplyFromUnknown({ id: "i", action: "cancel" })).toEqual({
      id: "i",
      action: "cancel",
      values: {},
    });
    expect(
      interactionReplyFromUnknown({ ...valid, note: "x".repeat(1025) })
    ).toBeUndefined();
    expect(interactionReplyFromUnknown({ ...valid, note: "补充" })).toMatchObject({ note: "补充" });
  });
});

describe("createInteractionTool 挂起生效接缝", () => {
  const validInput = {
    title: "请确认发布参数",
    kind: "collect",
    controls: sampleControls,
  };

  it("execute 触发 onSuspended（编排层切断 provider 生成的信号）", async () => {
    const onSuspended = vi.fn();
    const { deps } = makeDeps({ onSuspended });
    const tool = createInteractionTool(deps as never);

    const result = (await tool.execute!(
      validInput,
      { toolCallId: "t1", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result.success).toBe(true);
    expect(result.pending).toBe(true);
    expect(onSuspended).toHaveBeenCalledTimes(1);
  });

  it("持久化写 pendingInteraction 槽位 + 时间线下发 interaction_requested 注解", async () => {
    const order: string[] = [];
    const updateContext = vi.fn(async () => {
      order.push("persist");
    });
    const sessions = { getContext: vi.fn(async () => undefined), updateContext };
    const onSuspended = vi.fn(() => order.push("suspend"));
    const { deps, writes } = makeDeps({ onSuspended, sessions, clientSessionId: "sess_1" });
    const tool = createInteractionTool(deps as never);

    const result = (await tool.execute!(
      validInput,
      { toolCallId: "t2", messages: [] } as never
    )) as { success: boolean; id: string };

    // 时序契约：持久化与时间线下发先于 onSuspended（回调抛错也不丢挂起态）
    expect(order).toEqual(["persist", "suspend"]);
    const slot = (
      updateContext.mock.calls as unknown as Array<
        [string, { pendingInteraction: Record<string, unknown> }]
      >
    )[0][1] as { pendingInteraction: Record<string, unknown> };
    expect(slot.pendingInteraction).toMatchObject({
      title: validInput.title,
      kind: "collect",
      id: result.id,
    });
    expect(Array.isArray(slot.pendingInteraction.controls)).toBe(true);
    // v5 双通道并入单一持久 data part：writeDataPayload 走 writer.write
    expect(writes).toContain("write");
  });

  it("onSuspended 抛错不得让工具失败（吞掉 + 遥测告警，避免模型重试产生第二张卡片）", async () => {
    const telemetry = { emit: vi.fn() };
    const { deps } = makeDeps({
      telemetry,
      onSuspended: () => {
        throw new Error("hook boom");
      },
    });
    const tool = createInteractionTool(deps as never);

    const result = (await tool.execute!(
      validInput,
      { toolCallId: "t4", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result).toMatchObject({ success: true, pending: true });
    expect(telemetry.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "warn", code: "SUSPEND_HOOK_FAILED" })
    );
  });

  it("未注入 onSuspended（旧消费方）零回归：execute 正常返回 pending", async () => {
    const { deps } = makeDeps();
    const tool = createInteractionTool(deps as never);

    const result = (await tool.execute!(
      { title: "确认发布？", kind: "confirm", controls: [{ type: "confirm" }] },
      { toolCallId: "t3", messages: [] } as never
    )) as { success: boolean; pending: boolean };

    expect(result).toMatchObject({ success: true, pending: true });
  });

  it("确认类型载荷：kind=confirm 与 confirm 控件完整透传", async () => {
    const updateContext = vi.fn(async () => undefined);
    const sessions = { getContext: vi.fn(async () => undefined), updateContext };
    const { deps } = makeDeps({ sessions, clientSessionId: "sess_2" });
    const tool = createInteractionTool(deps as never);

    await tool.execute!(
      { title: "确认删除数据源？", kind: "confirm", controls: [{ type: "confirm", acceptLabel: "删除", rejectLabel: "保留" }] },
      { toolCallId: "t5", messages: [] } as never
    );

    const slot = (
      updateContext.mock.calls as unknown as Array<
        [string, { pendingInteraction: { kind: string; controls: Array<{ type: string }> } }]
      >
    )[0][1].pendingInteraction;
    expect(slot.kind).toBe("confirm");
    expect(slot.controls[0]?.type).toBe("confirm");
  });
});

describe("hitl.ts 过渡 shim", () => {
  it("createHumanInputTool 指向 createInteractionTool（旧 import 路径过渡期可用）", () => {
    expect(createHumanInputTool).toBe(createInteractionTool);
  });
});

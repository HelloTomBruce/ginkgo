import { describe, expect, it } from "vitest";
import {
  CONFIRM_ACTION_TYPES,
  isConfirmAction,
  normalizeRendererAction,
} from "./action";

/**
 * 动作协议契约：
 *   1. 上游 ActionEvent 的结构化字段被保留（不再被压平成一句话）；
 *   2. 只有确认白名单具备模式语义，其余 type 一律无副作用；
 *   3. 脏输入被安全归一，绝不把 JSON 拼成用户消息。
 */
describe("normalizeRendererAction", () => {
  it("裸字符串 → 仅 prompt（历史通道兼容）", () => {
    expect(normalizeRendererAction("继续")).toEqual({ prompt: "继续" });
  });

  it("上游 ActionEvent → 保留 type、可读文案与结构化载荷", () => {
    expect(
      normalizeRendererAction({
        type: "ginkgo.confirm-plan",
        humanFriendlyMessage: "请按上述已确认的分析思路开始执行。",
        params: { methods: ["pareto"] },
      })
    ).toEqual({
      prompt: "请按上述已确认的分析思路开始执行。",
      type: "ginkgo.confirm-plan",
      params: { methods: ["pareto"] },
    });
  });

  it("已是 RendererAction 形状时幂等", () => {
    const action = { prompt: "go", type: "ginkgo.approve-build" };
    expect(normalizeRendererAction(action)).toEqual(action);
  });

  it("prompt 优先于 humanFriendlyMessage/userMessage", () => {
    expect(
      normalizeRendererAction({
        prompt: "A",
        humanFriendlyMessage: "B",
        userMessage: "C",
      })
    ).toEqual({ prompt: "A" });
  });

  it("结构化载荷 params 原样保留（体积与形状受约束）", () => {
    expect(
      normalizeRendererAction({
        prompt: "go",
        type: "ginkgo.confirm-plan",
        params: { methods: ["pareto"], clarifications: [{ question: "周期？", selection: "近90天" }] },
      })
    ).toEqual({
      prompt: "go",
      type: "ginkgo.confirm-plan",
      params: { methods: ["pareto"], clarifications: [{ question: "周期？", selection: "近90天" }] },
    });
  });

  it("非对象 / 数组 / 超限 params 一律丢弃", () => {
    expect(normalizeRendererAction({ prompt: "p", params: "x" }).params).toBeUndefined();
    expect(normalizeRendererAction({ prompt: "p", params: [1, 2] }).params).toBeUndefined();
    expect(
      normalizeRendererAction({ prompt: "p", params: { blob: "x".repeat(40 * 1024) } }).params
    ).toBeUndefined();
    // 控制体积：恰好 32KB 以内的普通对象保留
    expect(
      normalizeRendererAction({ prompt: "p", params: { blob: "x".repeat(1024) } }).params
    ).toEqual({ blob: "x".repeat(1024) });
  });

  it("无可读文案时返回空 prompt（不拼接 JSON），type 仍保留", () => {
    // type 保留：宿主据此判断"这不是对话动作"（如 open_url 由渲染层自行处理）
    expect(normalizeRendererAction({ type: "open_url", params: { url: "x" } })).toEqual({
      prompt: "",
      type: "open_url",
      params: { url: "x" },
    });
    expect(normalizeRendererAction(undefined)).toEqual({ prompt: "" });
    expect(normalizeRendererAction(42)).toEqual({ prompt: "" });
  });

  it("非字符串/空/超长 type 被丢弃", () => {
    expect(normalizeRendererAction({ prompt: "p", type: 1 }).type).toBeUndefined();
    expect(normalizeRendererAction({ prompt: "p", type: "   " }).type).toBeUndefined();
    expect(
      normalizeRendererAction({ prompt: "p", type: "x".repeat(121) }).type
    ).toBeUndefined();
    expect(normalizeRendererAction({ prompt: "p", type: " ginkgo.confirm-plan " }).type).toBe(
      "ginkgo.confirm-plan"
    );
  });
});

describe("isConfirmAction 白名单", () => {
  it("只认两个保留类型", () => {
    for (const type of CONFIRM_ACTION_TYPES) {
      expect(isConfirmAction({ prompt: "p", type })).toBe(true);
    }
    expect(isConfirmAction({ prompt: "p", type: "ginkgo.anything-else" })).toBe(false);
    expect(isConfirmAction({ prompt: "p" })).toBe(false);
    expect(isConfirmAction(null)).toBe(false);
  });
});

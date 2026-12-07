import { describe, expect, it } from "vitest";
import { normalizeUiSpecAction } from "./UiSpecRenderer";

/**
 * 渲染出口契约（回归：动作被压平）：
 * 上游 ActionEvent 的 type 必须原样到达宿主，否则"确认类动作"与普通消息无法区分。
 */
describe("normalizeUiSpecAction", () => {
  it("保留上游 ActionEvent 的 type、可读文案与结构化载荷", () => {
    expect(
      normalizeUiSpecAction({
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

  it("裸字符串兼容", () => {
    expect(normalizeUiSpecAction("继续")).toEqual({ prompt: "继续" });
  });

  it("无文案无类型（如 open_url）返回空动作，由宿主忽略", () => {
    // type 为空被丢弃，但载荷仍随动作透传（由宿主决定是否消费）
    expect(normalizeUiSpecAction({ type: "", params: { url: "x" } })).toEqual({
      prompt: "",
      params: { url: "x" },
    });
    expect(normalizeUiSpecAction(null)).toEqual({ prompt: "" });
  });
});

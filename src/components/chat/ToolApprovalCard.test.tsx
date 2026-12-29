import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  ToolApprovalCard,
  type ToolApprovalRequestedAnnotation,
  type ToolApprovalDecisionPayload,
} from "./ToolApprovalCard";

/**
 * A1 工具审批前置卡渲染契约（详设 security-track-a-plan.md §1.5）：
 * - pending 态 = 裁决入口（批准/拒绝走结构化 onDecision，不再自由文本）；
 * - closed 态（卡后对话已推进）= 只读降级；
 * - 命令类参数直显（run_command 场景用户要看的是命令本身）。
 */

function makeAnnotation(
  over: Partial<ToolApprovalRequestedAnnotation> = {}
): ToolApprovalRequestedAnnotation {
  return {
    type: "tool_approval_requested",
    id: "approval-1",
    toolName: "run_command",
    argsPreview: '{ "command": "rm -rf /tmp/build" }',
    ruleId: "general.high-risk-command",
    riskLevel: "danger",
    askedAt: "2026-12-29T07:00:00.000Z",
    ...over,
  };
}

describe("ToolApprovalCard", () => {
  it("pending 态：参数摘要/规则引用展示，批准单步结构化上行", () => {
    const onDecision = vi.fn();
    render(<ToolApprovalCard annotation={makeAnnotation()} onDecision={onDecision} />);

    const card = screen.getByTestId("tool-approval-card");
    expect(card).toBeDefined();
    expect(card.textContent).toContain("rm -rf /tmp/build");
    expect(card.textContent).toContain("general.high-risk-command");

    const approve = Array.from(card.querySelectorAll("button")).find((b) =>
      /批准执行|approve/i.test(b.textContent ?? "")
    );
    expect(approve).toBeDefined();
    fireEvent.click(approve!);
    expect(onDecision).toHaveBeenCalledTimes(1);
    expect(onDecision).toHaveBeenCalledWith({
      id: "approval-1",
      decision: "approved",
      toolName: "run_command",
    });
    // R3 防重入：裁决后卡片锁定为已提交态（按钮消失）
    expect(screen.getByTestId("tool-approval-card-sent")).toBeDefined();
  });

  it("pending 态：拒绝走两步流（反馈输入 → 确认回传），结构化 feedback 上行", () => {
    const onDecision = vi.fn();
    render(<ToolApprovalCard annotation={makeAnnotation()} onDecision={onDecision} />);

    const card = screen.getByTestId("tool-approval-card");
    const reject = Array.from(card.querySelectorAll("button")).find((b) =>
      /^拒绝$|reject/i.test(b.textContent ?? "")
    );
    expect(reject).toBeDefined();
    fireEvent.click(reject!);
    const confirmReject = Array.from(card.querySelectorAll("button")).find((b) =>
      /确认拒绝/.test(b.textContent ?? "")
    );
    expect(confirmReject).toBeDefined();
    fireEvent.click(confirmReject!);
    const calls = onDecision.mock.calls as Array<[ToolApprovalDecisionPayload]>;
    const rejected = calls.find(([p]) => p.decision === "rejected");
    expect(rejected).toBeDefined();
    expect(rejected![0].id).toBe("approval-1");
    expect(rejected![0].toolName).toBe("run_command");
  });

  it("closed 态：只读降级，无裁决按钮", () => {
    render(<ToolApprovalCard annotation={makeAnnotation()} closed onDecision={vi.fn()} />);
    const card = screen.getByTestId("tool-approval-card-closed");
    expect(card.querySelectorAll("button")).toHaveLength(0);
  });

  it("onDecision 缺省：卡片退化为只读提示（无按钮崩溃路径）", () => {
    render(<ToolApprovalCard annotation={makeAnnotation()} closed={false} />);
    expect(screen.getByTestId("tool-approval-card")).toBeDefined();
  });
});

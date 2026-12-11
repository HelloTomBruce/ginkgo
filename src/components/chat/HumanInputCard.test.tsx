import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  HumanInputCard,
  type HumanInputRequestedAnnotation,
} from "./HumanInputCard";

/**
 * HITL 卡片的 instruction 渲染契约：markdown 指引必须被真实排版
 * （列表/加粗等结构呈现），而不是折叠换行的纯文本（2026-12 交互反馈修复）。
 */

function makeAnnotation(instruction: string): HumanInputRequestedAnnotation {
  return {
    type: "human_input_requested",
    id: "hitl-1",
    purpose: "question",
    instruction,
    askedAt: "2026-12-11T14:00:00.000Z",
  };
}

describe("HumanInputCard", () => {
  it("instruction 中的 markdown 结构被真实排版（有序列表与加粗）", () => {
    render(
      <HumanInputCard
        annotation={makeAnnotation(
          "请补充净收入口径，二选一即可：\n\n1. **计算规则**：例如「净收入 = revenue × (1 − 退款率)」\n2. **直接给数**：提供各月净收入数值"
        )}
        closed={false}
      />
    );

    const card = screen.getByTestId("human-input-card");
    // 有序列表被渲染为真实 ol/li（而非带 "1）" 前缀的纯文本行）
    expect(card.querySelector("ol")).not.toBeNull();
    expect(card.querySelectorAll("li").length).toBeGreaterThanOrEqual(2);
    // 加粗被渲染为 strong
    const strongs = card.querySelectorAll("strong");
    expect(
      [...strongs].some((el) => el.textContent?.includes("计算规则"))
    ).toBe(true);
  });

  it("纯文本 instruction 照常渲染（零回归）", () => {
    render(
      <HumanInputCard
        annotation={makeAnnotation("请在对话中粘贴部署所需的 API Key")}
        closed={false}
      />
    );
    expect(screen.getByTestId("human-input-card")).toHaveTextContent(
      "请在对话中粘贴部署所需的 API Key"
    );
  });

  it("已关闭态同样以排版形态保留历史内容", () => {
    render(
      <HumanInputCard
        annotation={makeAnnotation("步骤：\n\n- 先装 CLI\n- 再授权")}
        closed={true}
      />
    );
    const card = screen.getByTestId("human-input-card");
    expect(card.querySelector("ul")).not.toBeNull();
    expect(card).toHaveTextContent("已随对话推进关闭");
    expect(card).not.toHaveTextContent("需要你补充信息");
  });
});

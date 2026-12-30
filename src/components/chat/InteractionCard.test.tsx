import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InteractionCard, type InteractionRequestedAnnotation } from "./InteractionCard";

/**
 * 交互卡（InteractionSpec 宿主渲染）行为测试：
 * 1. controls 数据驱动渲染——choice 组 / password 遮蔽输入 / confirm 双按钮；
 * 2. 提交语义——choice+field 组合成 values 上行、confirm 控件走 accept/reject
 *    双动作；提交后卡片转已回复态且防重入；
 * 3. closed 降级——卡后存在用户轮次时不可交互。
 * 领域中立红线：卡片只认识控件类型，断言全部围绕结构与交互语义。
 */

function makeAnnotation(
  controls: InteractionRequestedAnnotation["controls"],
  overrides: Partial<InteractionRequestedAnnotation> = {}
): InteractionRequestedAnnotation {
  return {
    type: "interaction_requested",
    id: "itx-1",
    title: "请确认发布参数",
    kind: "collect",
    controls,
    askedAt: "2026-12-30T06:00:00.000Z",
    ...overrides,
  };
}

afterEach(cleanup);

describe("InteractionCard", () => {
  it("choice + password 组合：选项选择与遮蔽输入归并为 values 上行", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "choice", name: "plan", label: "选择方案", options: ["方案 A", "方案 B"] },
          { type: "password", name: "api_key", label: "API Key" },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    expect(screen.getByTestId("interaction-card").getAttribute("data-state")).toBe("open");

    fireEvent.click(screen.getByText("方案 B"));
    const pwd = screen.getByLabelText(/API Key/) as HTMLInputElement;
    expect(pwd.type).toBe("password");
    fireEvent.change(pwd, { target: { value: "sk-secret" } });

    fireEvent.click(screen.getByTestId("interaction-submit"));
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply.mock.calls[0][0]).toEqual({
      id: "itx-1",
      action: "submit",
      values: { plan: "方案 B", api_key: "sk-secret" },
    });
    expect(screen.getByTestId("interaction-card").getAttribute("data-state")).toBe("answered");

    // 提交后表单整体卸载（防重入由控制器层 ref 保证，卡片层面不可再操作）
    expect(screen.queryByTestId("interaction-submit")).toBeNull();
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("confirm 控件：reject 动作上行（自定义按钮文案）", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation(
          [{ type: "confirm", acceptLabel: "立即删除", rejectLabel: "保留" }],
          { kind: "confirm", title: "确认删除数据源？" }
        )}
        closed={false}
        onReply={onReply}
      />
    );
    fireEvent.click(screen.getByTestId("interaction-cancel"));
    expect(onReply.mock.calls[0][0]).toMatchObject({ id: "itx-1", action: "cancel" });
    expect(onReply.mock.calls[0][1]).toEqual({ title: "确认删除数据源？" });
  });

  it("confirm 控件：accept 动作上行（缺省文案回退 i18n）", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation([{ type: "confirm" }], {
          kind: "confirm",
          title: "确认发布？",
        })}
        closed={false}
        onReply={onReply}
      />
    );
    fireEvent.click(screen.getByTestId("interaction-accept"));
    expect(onReply.mock.calls[0][0]).toMatchObject({ id: "itx-1", action: "submit" });
  });

  it("textarea 控件渲染为多行输入；note 附带上行", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "textarea", name: "detail", label: "部署说明" },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    const ta = screen.getByLabelText(/部署说明/);
    expect(ta.tagName).toBe("TEXTAREA");
    fireEvent.change(ta, { target: { value: "预发环境" } });
    fireEvent.change(screen.getByPlaceholderText(/补充|说明|Add/), {
      target: { value: "尽快" },
    });
    fireEvent.click(screen.getByTestId("interaction-submit"));
    expect(onReply.mock.calls[0][0]).toMatchObject({
      action: "submit",
      values: { detail: "预发环境" },
      note: "尽快",
    });
  });

  it("select 控件：下拉选择回填 values", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "select", name: "source", label: "数据源", options: ["mysql", "pg", "redis"] },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    const trigger = screen.getByTestId("interaction-select-source");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText("pg"));
    fireEvent.click(screen.getByTestId("interaction-submit"));
    expect(onReply.mock.calls[0][0]).toMatchObject({
      action: "submit",
      values: { source: "pg" },
    });
  });

  it("date/number 控件：原生输入语义 + 边界透传", () => {
    const onReply = vi.fn();
    render(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "date", name: "start", label: "开始日期", min: "2026-01-01" },
          { type: "number", name: "count", label: "数量", min: 1, max: 10, step: 2 },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    // date 型：自绘月历触发按钮（aria-label 关联），选日回填 ISO
    const dateTrigger = screen.getByLabelText(/开始日期/);
    expect(dateTrigger.tagName).toBe("BUTTON");
    fireEvent.click(dateTrigger);
    const cell = screen
      .getByRole("dialog")
      .querySelector<HTMLButtonElement>("[role='gridcell']:not([disabled])")!;
    fireEvent.click(cell);
    const num = screen.getByLabelText(/数量/) as HTMLInputElement;
    expect(num.type).toBe("number");
    expect(num.min).toBe("1");
    expect(num.step).toBe("2");
    fireEvent.change(num, { target: { value: "6" } });
    fireEvent.click(screen.getByTestId("interaction-submit"));
    const picked = onReply.mock.calls[0][0] as {
      action: string;
      values: Record<string, string>;
    };
    expect(picked.action).toBe("submit");
    expect(picked.values.count).toBe("6");
    expect(picked.values.start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("required 语义：必填为空时提交禁用，填写后恢复", () => {
    const onReply = vi.fn();
    const { rerender } = render(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "text", name: "env", label: "环境名" },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    const submit = screen.getByTestId("interaction-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const input = screen.getByLabelText(/环境名/);
    fireEvent.change(input, { target: { value: "prod" } });
    expect(submit.disabled).toBe(false);

    // required=false 的字段留空不阻塞提交
    rerender(
      <InteractionCard
        annotation={makeAnnotation([
          { type: "text", name: "note2", label: "备注", required: false },
        ])}
        closed={false}
        onReply={onReply}
      />
    );
    expect((screen.getByTestId("interaction-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("closed 降级：不可交互（无表单无按钮）", () => {
    render(
      <InteractionCard
        annotation={makeAnnotation([{ type: "confirm" }])}
        closed={true}
        onReply={vi.fn()}
      />
    );
    expect(screen.getByTestId("interaction-card").getAttribute("data-state")).toBe("closed");
    expect(screen.queryByTestId("interaction-accept")).toBeNull();
  });

  it("无 onReply：退化为只读提示（不可交互）", () => {
    render(
      <InteractionCard
        annotation={makeAnnotation([{ type: "confirm" }])}
        closed={false}
      />
    );
    expect(screen.getByTestId("interaction-card").getAttribute("data-state")).toBe("open");
    expect(screen.queryByTestId("interaction-accept")).toBeNull();
  });
});

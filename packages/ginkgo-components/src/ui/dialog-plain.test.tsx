/**
 * PlainDialog（零 Radix 依赖模态原语）行为测试 —— 设计评审 F7 的防回归：
 * 1. 渲染 role="dialog" + aria-modal + aria-label（读屏可感知模态打开）；
 * 2. Escape / 点击遮罩关闭；
 * 3. 焦点陷阱：Tab 在面板内循环，不穿透背景；
 * 4. 初始焦点落到面板内第一个可聚焦元素；无任何可聚焦元素时落在面板本身；
 * 5. body 滚动锁：打开加 overflow hidden，关闭还原；
 * 6. 焦点归还：关闭后回到打开前的元素。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { PlainDialog } from "./dialog-plain";

afterEach(cleanup);

function Harness({
  onClose,
  content,
  panelClassName,
}: {
  onClose?: () => void;
  content?: string;
  panelClassName?: string;
}) {
  const [open, setOpen] = React.useState(true);
  const close = onClose ?? (() => setOpen(false));
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        打开
      </button>
      <PlainDialog open={open} onClose={close} label="测试弹窗" panelClassName={panelClassName}>
        <button type="button">第一个按钮</button>
        <button type="button">第二个按钮</button>
        {content && <div>{content}</div>}
      </PlainDialog>
    </div>
  );
}

describe("PlainDialog 内置关闭钮（closeLabel）", () => {
  it("提供 closeLabel → 渲染右上角关闭钮，点击触发 onClose", () => {
    const onClose = vi.fn();
    render(<PlainDialog open onClose={onClose} label="测试" closeLabel="关闭弹窗">
      <div>内容</div>
    </PlainDialog>);
    const btn = screen.getByRole("button", { name: "关闭弹窗" });
    fireEvent.click(btn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("缺省不渲染关闭钮（消费方自绘 chrome 时零重复）", () => {
    render(<PlainDialog open onClose={vi.fn()} label="测试">
      <div>内容</div>
    </PlainDialog>);
    expect(screen.queryByRole("button", { name: "关闭弹窗" })).toBeNull();
  });
});

describe("PlainDialog", () => {
  it("渲染 role=dialog / aria-modal / aria-label", () => {
    render(<Harness />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-label", "测试弹窗");
  });

  it("Escape 关闭", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("点击遮罩关闭；点击面板不关闭", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    // 遮罩是 role=dialog 的父节点
    const scrim = screen.getByRole("dialog").parentElement!;
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("焦点陷阱：Tab 从最后一个可聚焦元素循环回第一个", () => {
    render(<Harness />);
    const first = screen.getByText("第一个按钮");
    const second = screen.getByText("第二个按钮");
    second.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    // Shift+Tab 从第一个回最后一个
    first.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(second);
  });

  it("初始焦点：无 initialFocusSelector 时落第一个可聚焦元素", () => {
    render(<Harness />);
    expect(document.activeElement).toBe(screen.getByText("第一个按钮"));
  });

  it("无可聚焦元素时初始焦点落在面板本身（tabIndex=-1）", () => {
    render(
      <PlainDialog open onClose={() => {}} label="空面板">
        <p>纯文本</p>
      </PlainDialog>
    );
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
  });

  it("body 滚动锁：打开加 overflow hidden，卸载还原", () => {
    const { unmount } = render(<Harness />);
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("");
  });

  it("焦点归还：关闭后焦点回到打开前的元素", () => {
    function TriggerHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)} data-testid="trigger">
            触发
          </button>
          <PlainDialog open={open} onClose={() => setOpen(false)} label="归还测试">
            <button type="button">面板按钮</button>
          </PlainDialog>
        </div>
      );
    }
    render(<TriggerHarness />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

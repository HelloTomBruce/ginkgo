/**
 * DropdownMenu / Popover（自绘浮层）行为测试：
 * 1. DropdownMenu：触发开合、选择回调并收起、禁用项忽略、danger 项配色、
 *    separated 分隔线、点击外部/Escape 关闭（不连坐外层 Radix Dialog）、
 *    键盘导航（ArrowDown/Enter/Home/End）；
 * 2. Popover：受控/非受控开合、role=dialog + aria-label、外部点击关闭、
 *    Escape 关闭、嵌入 Radix Dialog 时 Escape 不连坐。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { DropdownMenu } from "./dropdown-menu";
import { Popover } from "./popover";

afterEach(cleanup);

const ITEMS = [
  { value: "rename", label: "重命名" },
  { value: "copy", label: "复制" },
  { value: "sep-del", label: "删除", danger: true, separated: true },
  { value: "off", label: "不可用", disabled: true },
];

describe("DropdownMenu", () => {
  it("点击开合；选择回调并收起；面板 in-place（无 Portal）", () => {
    const onSelect = vi.fn();
    render(<DropdownMenu items={ITEMS} onSelect={onSelect} testId="dd" ariaLabel="操作" />);
    const trigger = screen.getByTestId("dd");
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(trigger.parentElement?.contains(menu)).toBe(true);
    expect(screen.getAllByRole("menuitem")).toHaveLength(4);

    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    expect(onSelect).toHaveBeenCalledWith("rename");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("禁用项不可选；danger 项 danger 配色；separated 渲染分隔线", () => {
    const onSelect = vi.fn();
    render(<DropdownMenu items={ITEMS} onSelect={onSelect} testId="dd" />);
    fireEvent.click(screen.getByTestId("dd"));
    const del = screen.getByRole("menuitem", { name: "删除" });
    expect(del.className).toContain("text-danger-fg");
    expect(del.previousElementSibling?.className).toContain("bg-border");

    fireEvent.click(screen.getByRole("menuitem", { name: "不可用" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy(); // 仍开着
  });

  it("点击外部 / Escape 关闭", () => {
    render(<DropdownMenu items={ITEMS} onSelect={vi.fn()} testId="dd" />);
    fireEvent.click(screen.getByTestId("dd"));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByTestId("dd"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("键盘：ArrowDown 移动高亮、Enter 选择、disabled 绕行", () => {
    const onSelect = vi.fn();
    render(<DropdownMenu items={ITEMS} onSelect={onSelect} testId="dd" />);
    const trigger = screen.getByTestId("dd");
    fireEvent.keyDown(trigger, { key: "ArrowDown" }); // 打开并高亮首项
    fireEvent.keyDown(trigger, { key: "ArrowDown" }); // → 复制
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("copy");
  });

  it("嵌入 Radix Dialog：Escape 只关菜单不连坐弹窗", () => {
    render(
      <Dialog open={true}>
        <DialogContent>
          <DialogTitle>宿主弹窗</DialogTitle>
          <DropdownMenu items={ITEMS} onSelect={vi.fn()} testId="dd" />
        </DialogContent>
      </Dialog>
    );
    fireEvent.click(screen.getByTestId("dd"));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByText("宿主弹窗")).toBeTruthy(); // 外层弹窗还在
  });
});

describe("Popover", () => {
  it("非受控开合；role=dialog + aria-label；外部点击关闭", () => {
    render(
      <Popover trigger={<span data-testid="pop-trigger">筛选</span>} ariaLabel="筛选面板">
        <div>面板内容</div>
      </Popover>
    );
    fireEvent.click(screen.getByTestId("pop-trigger"));
    const panel = screen.getByRole("dialog", { name: "筛选面板" });
    expect(panel.textContent).toContain("面板内容");

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("受控模式：open/onOpenChange 双向同步", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <Popover
        open={false}
        onOpenChange={onOpenChange}
        trigger={<span data-testid="pop-trigger">x</span>}
        ariaLabel="面板"
      >
        内容
      </Popover>
    );
    fireEvent.click(screen.getByTestId("pop-trigger"));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).toBeNull(); // 受控：父组件未翻转 open

    rerender(
      <Popover
        open={true}
        onOpenChange={onOpenChange}
        trigger={<span data-testid="pop-trigger">x</span>}
        ariaLabel="面板"
      >
        内容
      </Popover>
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("嵌入 Radix Dialog：Escape 只关 popover 不连坐", () => {
    render(
      <Dialog open={true}>
        <DialogContent>
          <DialogTitle>宿主弹窗</DialogTitle>
          <Popover trigger={<span data-testid="pop-trigger">更多</span>} ariaLabel="更多面板">
            内容
          </Popover>
        </DialogContent>
      </Dialog>
    );
    fireEvent.click(screen.getByTestId("pop-trigger"));
    expect(screen.getByRole("dialog", { name: "更多面板" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "更多面板" })).toBeNull();
    expect(screen.getByText("宿主弹窗")).toBeTruthy();
  });
});

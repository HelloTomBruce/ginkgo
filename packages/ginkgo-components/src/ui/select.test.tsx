/**
 * Select 下拉原语（自绘弹层，零依赖）行为测试：
 * 1. 触发器展示选中项；点击/空格拉起；选项点击即选中并收起；禁用项忽略；
 * 2. 点击外部 / Escape 关闭；Escape 不连坐外层 Radix Dialog（组合契约）；
 * 3. 键盘：ArrowDown/Enter 选择、禁用项绕行环绕、Home/End 端点；
 * 4. 打开方向按视口剩余空间翻转（mock getBoundingClientRect）。
 * 无 Portal（in-place 渲染）是 IIFE 约束——面板必须出现在容器内部。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Select } from "./select";

const OPTIONS = [
  { value: "a", label: "选项甲" },
  { value: "b", label: "选项乙" },
  { value: "c", label: "选项丙", disabled: true },
  { value: "d", label: "选项丁" },
];

afterEach(cleanup);

describe("Select 自绘下拉", () => {
  it("触发器展示选中项；点击开合；点选项即选中并收起（无 Portal）", () => {
    const onChange = vi.fn();
    render(
      <Select value="b" onChange={onChange} options={OPTIONS} testId="sel" ariaLabel="测试" />
    );
    const trigger = screen.getByTestId("sel");
    expect(trigger.textContent).toContain("选项乙");

    fireEvent.click(trigger);
    const panel = screen.getByRole("listbox");
    expect(panel).toBeTruthy();
    // 面板在触发器容器内部（in-place，无 Portal——IIFE 约束）
    expect(trigger.parentElement?.contains(panel)).toBe(true);
    expect(screen.getAllByRole("option")).toHaveLength(4);

    fireEvent.click(screen.getByRole("option", { name: /选项丁/ }));
    expect(onChange).toHaveBeenCalledWith("d");
    expect(screen.queryByRole("listbox")).toBeNull(); // 选中即收起
  });

  it("点击外部关闭；Escape 关闭", () => {
    render(<Select value="a" onChange={vi.fn()} options={OPTIONS} testId="sel" />);
    fireEvent.click(screen.getByTestId("sel"));
    expect(screen.getByRole("listbox")).toBeTruthy();

    fireEvent.mouseDown(document.body); // 容器外
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(screen.getByTestId("sel"));
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("键盘：ArrowDown/Enter 选择；禁用项绕行环绕；Home/End 端点", () => {
    const onChange = vi.fn();
    render(
      <Select value="a" onChange={onChange} options={OPTIONS} testId="sel" />
    );
    const trigger = screen.getByTestId("sel");
    fireEvent.click(trigger);

    // a → b → c(禁用,跳过) → d
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("d");

    // 环绕：d 再往下回到 a
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "ArrowUp" }); // 从 a 上绕到末启用项 d
    // Home 跳首项：断言高亮落在首选项（经触发器 aria-activedescendant 关联）
    fireEvent.keyDown(trigger, { key: "Home" });
    const options = screen.getAllByRole("option");
    expect(trigger.getAttribute("aria-activedescendant")).toBe(options[0].id);
    // End 跳末项（d）
    fireEvent.keyDown(trigger, { key: "End" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("d");
  });

  it("空格拉起面板；禁用项点击被忽略", () => {
    const onChange = vi.fn();
    render(<Select value="a" onChange={onChange} options={OPTIONS} testId="sel" />);
    const trigger = screen.getByTestId("sel");
    // 关闭态空格拉起（原生 select 惯例）
    fireEvent.keyDown(trigger, { key: " " });
    expect(screen.getByRole("listbox")).toBeTruthy();

    // 禁用项点击：不触发 onChange、面板保持打开
    fireEvent.click(screen.getByRole("option", { name: /选项丙/ }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("组合契约：嵌入外层 Radix Dialog 时，Escape 只关自己不连坐弹窗", () => {
    render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>外层弹窗</DialogTitle>
          <Select value="a" onChange={vi.fn()} options={OPTIONS} testId="sel" />
        </DialogContent>
      </Dialog>
    );
    fireEvent.click(screen.getByTestId("sel"));
    expect(screen.getByRole("listbox")).toBeTruthy();

    // 在页面深层目标上派发 Escape（传播路径 window捕获 → document捕获 → …），
    // 覆盖与真实浏览器一致的层级关系
    fireEvent.keyDown(document.body, { key: "Escape" });

    // 自己关闭…
    expect(screen.queryByRole("listbox")).toBeNull();
    // …外层 Dialog 保持打开（Radix DismissableLayer 未感知到该 Escape）
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("打开时高亮当前选中项；方向键环绕（末项往下回首项）", () => {
    const onChange = vi.fn();
    render(<Select value="d" onChange={onChange} options={OPTIONS} testId="sel" />);
    const trigger = screen.getByTestId("sel");
    fireEvent.click(trigger);
    // d 是末个启用项（c 禁用）——往下环绕回首项 a
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("a");
  });

  it("弹出方向翻转：视口下方放不下且上方放得下时向上开", () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        top: 700,
        bottom: 730,
        left: 0,
        right: 100,
        width: 100,
        height: 30,
        x: 0,
        y: 700,
        toJSON: () => ({}),
      } as DOMRect);
    render(
      <Select value="a" onChange={vi.fn()} options={OPTIONS} testId="sel" />
    );
    fireEvent.click(screen.getByTestId("sel"));
    const panel = screen.getByRole("listbox");
    expect(panel.className).toContain("bottom-full"); // 向上弹

    cleanup();
    // 下方空间充足：向下弹
    rect.mockReturnValue({
      top: 100,
      bottom: 130,
      left: 0,
      right: 100,
      width: 100,
      height: 30,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);
    render(<Select value="a" onChange={vi.fn()} options={OPTIONS} testId="sel2" />);
    fireEvent.click(screen.getByTestId("sel2"));
    expect(screen.getByRole("listbox").className).toContain("top-full");
    rect.mockRestore();
  });

  it("无选中值时显示 placeholder", () => {
    render(
      <Select
        value=""
        onChange={vi.fn()}
        options={OPTIONS}
        placeholder="请选择"
        testId="sel"
      />
    );
    expect(screen.getByTestId("sel").textContent).toContain("请选择");
  });
});

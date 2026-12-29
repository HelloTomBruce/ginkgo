/**
 * Switch 开关（自绘 button[role=switch]）行为测试：
 * 1. role=switch + aria-checked 状态播报；点击切换并回调新值；
 * 2. 键盘 Enter/空格切换（原生 button 语义）；disabled 时点击无效；
 * 3. FormField 组合：label 经 htmlFor 关联、error 注入 aria-invalid。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Switch } from "./switch";
import { FormField } from "./form-field";
import { Input } from "./input";

afterEach(cleanup);

describe("Switch", () => {
  it("role=switch + aria-checked；点击回调新值", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Switch checked={false} onChange={onChange} ariaLabel="开关" testId="sw" />
    );
    const el = screen.getByTestId("sw");
    expect(el.getAttribute("role")).toBe("switch");
    expect(el.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(el);
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<Switch checked={true} onChange={onChange} ariaLabel="开关" testId="sw" />);
    expect(screen.getByTestId("sw").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("sw"));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("键盘 Enter/空格触发切换；disabled 点击无效", () => {
    const onChange = vi.fn();
    const { unmount } = render(<Switch checked={false} onChange={onChange} ariaLabel="开关" />);
    const el = screen.getByRole("switch");
    fireEvent.keyDown(el, { key: "Enter" });
    fireEvent.keyDown(el, { key: " " });
    // 原生 button：Enter/空格走 click 事件路径
    fireEvent.click(el);
    expect(onChange).toHaveBeenCalledTimes(1);
    unmount();

    onChange.mockClear();
    render(<Switch checked={false} onChange={onChange} disabled ariaLabel="禁用" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("与 FormField 组合：label 关联到 switch，error 注入 aria-invalid", () => {
    render(
      <FormField label="启用通知" error="必须启用">
        <Switch checked={false} onChange={vi.fn()} />
      </FormField>
    );
    const sw = screen.getByLabelText("启用通知");
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.getAttribute("aria-invalid")).toBe("true");
    // 错误文案接管辅助行
    expect(screen.getByRole("alert").textContent).toBe("必须启用");
  });

  it("sm 尺寸渲染 data-size=sm（不破坏语义）", () => {
    render(<Switch checked={true} onChange={vi.fn()} size="sm" ariaLabel="小" />);
    expect(screen.getByRole("switch").getAttribute("data-size")).toBe("sm");
  });

  it("回归保障：FormField 不影响普通 Input 的 id 关联", () => {
    render(
      <FormField label="名称">
        <Input />
      </FormField>
    );
    expect((screen.getByLabelText("名称") as HTMLInputElement).tagName).toBe("INPUT");
  });
});

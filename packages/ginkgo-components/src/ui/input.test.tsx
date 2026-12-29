/**
 * Input / Textarea / FormField 行为测试：
 * 1. Input 渲染原生 input、受控 onChange、disabled/aria-invalid 语义透传；
 * 2. Textarea 多行输入与占位文案；
 * 3. FormField：label htmlFor 关联控件、description 注入 aria-describedby、
 *    error 接管辅助行（role="alert"）并注入 aria-invalid、required 星号纯视觉。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Input } from "./input";
import { Textarea } from "./textarea";
import { FormField } from "./form-field";

afterEach(cleanup);

describe("Input", () => {
  it("受控输入与语义透传", () => {
    const onChange = vi.fn();
    render(<Input aria-label="名称" placeholder="请输入" onChange={onChange} />);
    const el = screen.getByLabelText("名称");
    expect(el.tagName).toBe("INPUT");
    expect(el.getAttribute("placeholder")).toBe("请输入");
    fireEvent.change(el, { target: { value: "银杏" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("disabled 与 aria-invalid 透传到原生元素", () => {
    render(<Input aria-label="邮箱" disabled aria-invalid />);
    const el = screen.getByLabelText("邮箱");
    expect(el).toHaveProperty("disabled", true);
    expect(el.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("Textarea", () => {
  it("多行输入与占位", () => {
    const onChange = vi.fn();
    render(<Textarea aria-label="备注" placeholder="多行" onChange={onChange} />);
    const el = screen.getByLabelText("备注");
    expect(el.tagName).toBe("TEXTAREA");
    fireEvent.change(el, { target: { value: "第一行\n第二行" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("FormField", () => {
  it("label 经 htmlFor 关联控件；description 注入 aria-describedby", () => {
    render(
      <FormField label="用户名" description="3-20 个字符">
        <Input />
      </FormField>
    );
    const input = screen.getByLabelText("用户名");
    const desc = screen.getByText("3-20 个字符");
    expect(desc.id).toBeTruthy();
    expect(input.getAttribute("aria-describedby")).toContain(desc.id);
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("error 接管辅助行：role=alert + aria-invalid，description 隐藏", () => {
    render(
      <FormField label="用户名" description="3-20 个字符" error="不能为空">
        <Input />
      </FormField>
    );
    const input = screen.getByLabelText("用户名");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("不能为空");
    expect(screen.queryByText("3-20 个字符")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("required 星号纯视觉（aria-hidden），label 文本仍可读", () => {
    render(
      <FormField label="密码" required>
        <Input type="password" />
      </FormField>
    );
    const star = screen.getByText("*");
    expect(star.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByLabelText(/密码/)).toBeTruthy();
  });

  it("控件自带 id 时尊重之，label 对齐控件实际 id", () => {
    render(
      <FormField label="自定义" id="field-x">
        <Input id="my-input" />
      </FormField>
    );
    const input = screen.getByLabelText("自定义");
    expect(input.id).toBe("my-input");
  });
});

/**
 * ChoiceGroup / FieldInput（InteractionSpec 表单控件原语）行为测试：
 * 1. ChoiceGroup：单选点击替换、已选点击不取消（confirm 场景至少留一个有效
 *    选择）；多选点击切换集合；disabled 点击无效；radiogroup/checkbox 语义；
 * 2. FieldInput：text/textarea/password 三型渲染与遮蔽；required 空值在
 *    blur 后报错（aria-invalid + role=alert）；受控回填；error 覆盖缺省文案。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { ChoiceGroup } from "./choice-group";
import { FieldInput } from "./field-input";

afterEach(cleanup);

describe("ChoiceGroup", () => {
  const OPTIONS = ["方案 A", "方案 B", "方案 C"];

  it("单选：点击替换选中集合；已选点击不取消", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ChoiceGroup options={OPTIONS} value={[]} onChange={onChange} aria-label="选择方案" />
    );
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);

    fireEvent.click(screen.getByText("方案 A"));
    expect(onChange).toHaveBeenCalledWith(["方案 A"]);

    // 已选项再点击 → 保持（不产生空选择）
    rerender(
      <ChoiceGroup
        options={OPTIONS}
        value={["方案 A"]}
        onChange={onChange}
        aria-label="选择方案"
      />
    );
    expect(screen.getByText("方案 A").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText("方案 A"));
    expect(onChange).toHaveBeenCalledWith(["方案 A"]);

    // 点其他项 → 替换
    fireEvent.click(screen.getByText("方案 B"));
    expect(onChange).toHaveBeenCalledWith(["方案 B"]);
  });

  it("多选：点击加入/移除集合", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ChoiceGroup options={OPTIONS} value={[]} onChange={onChange} multiple aria-label="多选" />
    );
    expect(screen.getByRole("group")).not.toBeNull();
    fireEvent.click(screen.getByText("方案 A"));
    expect(onChange).toHaveBeenCalledWith(["方案 A"]);

    rerender(
      <ChoiceGroup
        options={OPTIONS}
        value={["方案 A"]}
        onChange={onChange}
        multiple
        aria-label="多选"
      />
    );
    fireEvent.click(screen.getByText("方案 B"));
    expect(onChange).toHaveBeenCalledWith(["方案 A", "方案 B"]);

    rerender(
      <ChoiceGroup
        options={OPTIONS}
        value={["方案 A", "方案 B"]}
        onChange={onChange}
        multiple
        aria-label="多选"
      />
    );
    fireEvent.click(screen.getByText("方案 A"));
    expect(onChange).toHaveBeenCalledWith(["方案 B"]);
  });

  it("对象选项：图标渲染 + 值语义不变（additive 0.10.0）", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ChoiceGroup
        options={[
          { label: "浅色", icon: <span data-testid="icon-light">☀</span> },
          { label: "深色", icon: <span data-testid="icon-dark">🌙</span> },
        ]}
        value={[]}
        onChange={onChange}
        aria-label="主题"
      />
    );
    expect(screen.getByTestId("icon-light")).not.toBeNull();
    fireEvent.click(screen.getByText("深色"));
    expect(onChange).toHaveBeenCalledWith(["深色"]);

    rerender(
      <ChoiceGroup
        options={[
          { label: "浅色", icon: <span>☀</span> },
          { label: "深色", icon: <span>🌙</span> },
        ]}
        value={["深色"]}
        onChange={onChange}
        aria-label="主题"
      />
    );
    expect(screen.getByText("深色").getAttribute("aria-checked")).toBe("true");
  });

  it("disabled：点击无效且 aria-disabled", () => {
    const onChange = vi.fn();
    render(
      <ChoiceGroup options={OPTIONS} value={[]} onChange={onChange} disabled aria-label="禁用" />
    );
    expect(screen.getByRole("radiogroup").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByText("方案 A"));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("FieldInput", () => {
  it("text 型：label htmlFor 关联、受控回填", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FieldInput name="env" label="环境名" value="" onChange={onChange} placeholder="prod" />
    );
    const input = screen.getByLabelText(/环境名/) as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.placeholder).toBe("prod");
    fireEvent.change(input, { target: { value: "prod" } });
    expect(onChange).toHaveBeenCalledWith("prod");

    rerender(
      <FieldInput name="env" label="环境名" value="prod" onChange={onChange} />
    );
    expect((screen.getByLabelText(/环境名/) as HTMLInputElement).value).toBe("prod");
  });

  it("textarea 型：渲染 TEXTAREA", () => {
    render(<FieldInput name="note" label="备注" type="textarea" value="" onChange={vi.fn()} />);
    expect(screen.getByLabelText(/备注/).tagName).toBe("TEXTAREA");
  });

  it("password 型：input type=password + autoComplete=off", () => {
    render(
      <FieldInput name="api_key" label="API Key" type="password" value="" onChange={vi.fn()} />
    );
    const input = screen.getByLabelText(/API Key/) as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("off");
  });

  it("required 空值：blur 后报错（aria-invalid + alert），填值后恢复", () => {
    const { rerender } = render(
      <FieldInput name="api_key" label="API Key" value="" onChange={vi.fn()} />
    );
    const input = screen.getByLabelText(/API Key/);
    fireEvent.blur(input);
    expect(screen.getByRole("alert").textContent).toContain("必填");
    expect(input.getAttribute("aria-invalid")).toBe("true");

    rerender(<FieldInput name="api_key" label="API Key" value="sk-1" onChange={vi.fn()} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("非必填空值不报错；外部 error 覆盖缺省文案", () => {
    render(<FieldInput name="note" label="备注" required={false} value="" onChange={vi.fn()} />);
    fireEvent.blur(screen.getByLabelText(/备注/));
    expect(screen.queryByRole("alert")).toBeNull();

    render(
      <FieldInput
        name="env"
        label="环境名"
        value=""
        onChange={vi.fn()}
        error="环境名已被占用"
      />
    );
    expect(screen.getByRole("alert").textContent).toBe("环境名已被占用");
  });

  it("list 透传（datalist 自动补全场景）", () => {
    render(
      <FieldInput
        name="src"
        label="数据源"
        value=""
        onChange={vi.fn()}
        list="src-datalist"
      />
    );
    expect(screen.getByLabelText(/数据源/).getAttribute("list")).toBe("src-datalist");
  });
});

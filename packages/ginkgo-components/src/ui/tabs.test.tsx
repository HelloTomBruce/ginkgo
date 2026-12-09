/**
 * WorkspaceTabs 分段 Tab 原语行为测试：
 * 1. 点击切换；
 * 2. 方向键移动即选中，且焦点用 data-value 定位——跟随的是目标片而非
 *    aria-selected（React 批处理下后者是旧值，回归防护）；
 * 3. roving tabindex：仅激活片可 Tab 聚焦；
 * 4. 禁用项绕行环绕。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { WorkspaceTabs } from "./tabs";

const TABS = [
  { value: "a", label: "甲" },
  { value: "b", label: "乙" },
  { value: "c", label: "丙", disabled: true },
  { value: "d", label: "丁" },
];

afterEach(cleanup);

/**
 * 受控组件 harness：父级随 onChange 真实推进 value（键盘导航连续两次
 * 按键时，第二次必须从新 value 起算——静态 value 会把两次都算成同一目标）。
 */
const renderTabs = (initial = "a") => {
  let setValue: (v: string) => void = () => {};
  const onChange = vi.fn((v: string) => setValue(v));
  function Harness() {
    const [value, setValueInner] = React.useState(initial);
    setValue = setValueInner;
    return <WorkspaceTabs tabs={TABS} value={value} onChange={onChange} />;
  }
  render(<Harness />);
  return { onChange, tablist: screen.getByRole("tablist") };
};

describe("WorkspaceTabs", () => {
  it("点击切换选中", () => {
    const { onChange } = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: /乙/ }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("方向键移动即选中，焦点跟随目标片（data-value 定位，不受批处理时序影响）", () => {
    const { onChange, tablist } = renderTabs();
    // 先聚焦当前激活片 a
    (screen.getByRole("tab", { name: /甲/ }) as HTMLButtonElement).focus();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /甲/ }));

    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("b");
    // 关键断言：焦点落在 b（若回退为查 aria-selected，会落回 a）
    expect((document.activeElement as HTMLElement).getAttribute("data-value")).toBe("b");

    fireEvent.keyDown(tablist, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    expect((document.activeElement as HTMLElement).getAttribute("data-value")).toBe("a");
  });

  it("roving tabindex：仅激活片可 Tab 聚焦", () => {
    renderTabs("b");
    const tabs = screen.getAllByRole("tab");
    const byLabel = (name: RegExp) =>
      tabs.find((t) => name.test(t.textContent ?? "")) as HTMLElement;
    expect(byLabel(/乙/).getAttribute("tabindex")).toBe("0");
    expect(byLabel(/甲/).getAttribute("tabindex")).toBe("-1");
    expect(byLabel(/丁/).getAttribute("tabindex")).toBe("-1");
  });

  it("方向键绕行禁用项并环绕", () => {
    const { onChange, tablist } = renderTabs("b");
    fireEvent.keyDown(tablist, { key: "ArrowRight" }); // b → c(禁用,跳过) → d
    expect(onChange).toHaveBeenCalledWith("d");
    fireEvent.keyDown(tablist, { key: "ArrowRight" }); // d → 环绕回 a
    expect(onChange).toHaveBeenLastCalledWith("a");
  });
});

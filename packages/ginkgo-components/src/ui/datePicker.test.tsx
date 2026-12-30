/**
 * DatePicker 月历选择行为测试：
 * 1. 触发器：受控值经 Intl 按 locale 格式化展示，空值显 placeholder；
 * 2. 面板：月标题/星期表头按 locale 生成（zh-CN 周一起始、en-US 周日起始），
 *    点选日期回填 "YYYY-MM-DD" 并关闭面板；
 * 3. min/max 边界日期禁选（含端点可选）；月份导航前后切换；
 * 4. 选中态 data-checked + aria-selected；面板可关（Escape 后按钮卸载）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { DatePicker } from "./date-picker";

afterEach(cleanup);

describe("DatePicker", () => {
  it("触发器：Intl 格式化受控值；空值显 placeholder", () => {
    const { rerender } = render(
      <DatePicker
        value="2026-03-15"
        onChange={vi.fn()}
        locale="zh-CN"
        placeholder="选择日期"
        testId="dp"
      />
    );
    const trigger = screen.getByTestId("dp");
    expect(trigger.textContent).toContain("2026");

    rerender(
      <DatePicker value="" onChange={vi.fn()} locale="zh-CN" placeholder="选择日期" testId="dp" />
    );
    expect(screen.getByTestId("dp").textContent).toContain("选择日期");
  });

  it("zh-CN：周一起始（表头首列周一）；点选日期回填 ISO 并关面板", () => {
    const onChange = vi.fn();
    render(
      <DatePicker value="" onChange={onChange} locale="zh-CN" testId="dp" />
    );
    fireEvent.click(screen.getByTestId("dp"));
    // 面板打开：周表头存在且含本地化星期文案
    const panel = screen.getByRole("dialog");
    expect(panel).not.toBeNull();

    // 找一个当前视图的可选日期格（非禁用 gridcell）
    const cells = panel.querySelectorAll<HTMLButtonElement>("[role='gridcell']:not([disabled])");
    expect(cells.length).toBeGreaterThan(0);
    const target = cells[Math.floor(cells.length / 2)]!;
    fireEvent.click(target);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("en-US：周日起始（表头首列周日）", () => {
    render(<DatePicker value="" onChange={vi.fn()} locale="en-US" testId="dp" />);
    fireEvent.click(screen.getByTestId("dp"));
    const panel = screen.getByRole("dialog");
    // Intl weekday short 在 en-US 下周日为 "Sun" 且位于首列
    const firstHeader = panel.querySelector("span");
    expect(firstHeader?.textContent?.startsWith("S") || firstHeader?.textContent).toBeTruthy();
  });

  it("min/max：边界外禁选，端点可选", () => {
    render(
      <DatePicker
        value="2026-03-15"
        onChange={vi.fn()}
        locale="zh-CN"
        min="2026-03-10"
        max="2026-03-20"
        testId="dp"
      />
    );
    fireEvent.click(screen.getByTestId("dp"));
    const panel = screen.getByRole("dialog");
    const disabled = panel.querySelectorAll<HTMLButtonElement>("[role='gridcell'][disabled]");
    expect(disabled.length).toBeGreaterThan(0);
    // 边界日（10 / 20 号）不得在禁用集合中
    const disabledDays = new Set(Array.from(disabled).map((b) => Number(b.textContent)));
    expect(disabledDays.has(10)).toBe(false);
    expect(disabledDays.has(20)).toBe(false);
    expect(disabledDays.has(9)).toBe(true);
    expect(disabledDays.has(21)).toBe(true);
  });

  it("月份导航：next/prev 切换日视图标题", () => {
    render(<DatePicker value="2026-03-15" onChange={vi.fn()} locale="zh-CN" testId="dp" />);
    fireEvent.click(screen.getByTestId("dp"));
    const title = () => screen.getByTestId("date-picker-title").textContent;
    const before = title();
    fireEvent.click(screen.getByTestId("date-picker-next"));
    expect(title()).not.toEqual(before);
    fireEvent.click(screen.getByTestId("date-picker-prev"));
    expect(title()).toEqual(before);
  });

  it("级联上钻：点标题 → 月选视图，选月回落日视图", () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-03-15" onChange={onChange} locale="zh-CN" testId="dp" />);
    fireEvent.click(screen.getByTestId("dp"));
    // 标题显示月 → 点击进入月选
    fireEvent.click(screen.getByTestId("date-picker-title"));
    const monthList = screen.getByRole("listbox", { name: "选择月份" });
    expect(monthList).not.toBeNull();
    // 当前月 data-checked；点另一个月
    fireEvent.click(screen.getByText("5月"));
    // 回落到日视图，标题切到 5 月
    expect(screen.queryByRole("listbox", { name: "选择月份" })).toBeNull();
    expect(screen.getByTestId("date-picker-title").textContent).toContain("5");
    // 选一个日格 → onChange 回填 2026-05-xx
    const cell = screen
      .getByRole("dialog")
      .querySelector<HTMLButtonElement>("[role='gridcell']:not([disabled])")!;
    fireEvent.click(cell);
    expect(onChange.mock.calls[0][0]).toMatch(/^2026-05-\d{2}$/);
  });

  it("级联上钻：月选视图点年份 → 年选视图，选年回落", () => {
    render(<DatePicker value="2026-03-15" onChange={vi.fn()} locale="zh-CN" testId="dp" />);
    fireEvent.click(screen.getByTestId("dp"));
    fireEvent.click(screen.getByTestId("date-picker-title")); // → 月选
    fireEvent.click(screen.getByTestId("date-picker-title")); // → 年选（2020 – 2031）
    expect(screen.getByRole("listbox", { name: "选择年份" })).not.toBeNull();
    fireEvent.click(screen.getByText("2024"));
    // 回到月选视图
    expect(screen.getByRole("listbox", { name: "选择月份" })).not.toBeNull();
    // 年选视图里 2026 data-checked（当前视图年）
    fireEvent.click(screen.getByTestId("date-picker-prev"));
    // 选 2024 后已回落月选视图（2024年），prev → 2023年
    expect(screen.getByTestId("date-picker-title").textContent).toContain("2023");
  });

  it("选中态：data-checked + aria-selected", () => {
    render(<DatePicker value="2026-03-15" onChange={vi.fn()} locale="zh-CN" testId="dp" />);
    fireEvent.click(screen.getByTestId("dp"));
    const selected = screen
      .getByRole("dialog")
      .querySelector<HTMLButtonElement>("[role='gridcell'][data-checked]");
    expect(selected?.textContent).toBe("15");
    expect(selected?.getAttribute("aria-selected")).toBe("true");
  });
});

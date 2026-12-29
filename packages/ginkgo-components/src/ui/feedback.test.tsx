/**
 * Spinner / Progress / Badge 三件套行为测试：
 * 1. Spinner：role=status + label 播报 + animate-spin + 尺寸档；
 * 2. Progress：role=progressbar + aria 值语义 + 越界钳制 + 填充宽度；
 * 3. Badge：五语义档配色类、outline、变体 data 属性。
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { Spinner } from "./spinner";
import { Progress } from "./progress";
import { Badge } from "./badge";

afterEach(cleanup);

describe("Spinner", () => {
  it("role=status + aria-label + 动画类", () => {
    render(<Spinner label="加载中" />);
    const el = screen.getByRole("status", { name: "加载中" });
    expect(el.className).toContain("animate-spin");
    expect(el.getAttribute("data-size")).toBe("default");
  });

  it("sm 尺寸档", () => {
    render(<Spinner label="加载中" size="sm" />);
    expect(screen.getByRole("status").getAttribute("data-size")).toBe("sm");
  });
});

describe("Progress", () => {
  it("progressbar 语义与填充宽度", () => {
    render(<Progress value={42} label="上传进度" />);
    const bar = screen.getByRole("progressbar", { name: "上传进度" });
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("42%");
  });

  it("越界钳制到 0-100", () => {
    render(<Progress value={150} label="p" />);
    expect(
      screen.getByRole("progressbar").getAttribute("aria-valuenow")
    ).toBe("100");

    cleanup();
    render(<Progress value={-5} label="p" />);
    expect(
      screen.getByRole("progressbar").getAttribute("aria-valuenow")
    ).toBe("0");
  });
});

describe("Badge", () => {
  it.each([
    ["brand", "bg-brand-soft", "text-brand-fg-strong"],
    ["success", "bg-success-soft", "text-success-fg-strong"],
    ["warning", "bg-warning-soft", "text-warning-fg-strong"],
    ["danger", "bg-danger-soft", "text-danger-fg-strong"],
    ["info", "bg-info-soft", "text-info-fg-strong"],
    ["default", "bg-muted", "text-muted-foreground"],
    ["outline", "border-border-strong", "text-foreground-subtle"],
  ] as const)("%s 变体配色类", (variant, bg, fg) => {
    render(<Badge variant={variant}>{variant}</Badge>);
    const el = screen.getByText(variant);
    expect(el.getAttribute("data-variant")).toBe(variant);
    expect(el.className).toContain(bg);
    expect(el.className).toContain(fg);
  });

  it("默认中性变体可渲染任意内容", () => {
    render(<Badge>stable</Badge>);
    const el = screen.getByText("stable");
    expect(el.getAttribute("data-slot")).toBe("badge");
  });
});

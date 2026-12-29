/**
 * Toast 体系（store + Toaster）行为测试：
 * 1. store：toast() 入列并自动消隐（fake timers）；toast.success/error/info
 *    快捷方式携带对应 kind；dismissToast 出列并通知订阅者；
 * 2. Toaster：无条目不渲染；有条目渲染 role=status 条目与语义配色类；
 *    点击关闭按钮移除对应条目；dismissLabel 注入关闭按钮 aria-label。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import {
  Toaster,
  toast,
  dismissToast,
  getToastsSnapshot,
  subscribeToasts,
} from "./toast";

afterEach(() => {
  cleanup();
  // 清空模块级 store，避免用例间串扰
  for (const t of getToastsSnapshot()) dismissToast(t.id);
});

describe("toast store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("toast() 入列、广播订阅者并自动消隐", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToasts(listener);
    expect(getToastsSnapshot()).toHaveLength(0);

    toast("保存成功", "success");
    expect(listener).toHaveBeenCalled();
    expect(getToastsSnapshot()).toHaveLength(1);
    expect(getToastsSnapshot()[0]).toMatchObject({ kind: "success", message: "保存成功" });

    vi.advanceTimersByTime(3000);
    expect(getToastsSnapshot()).toHaveLength(0);
    unsubscribe();
  });

  it("快捷方式携带 kind", () => {
    toast.error("失败");
    toast.info("提示");
    const snap = getToastsSnapshot();
    expect(snap.map((t) => t.kind)).toEqual(["error", "info"]);
    snap.forEach((t) => dismissToast(t.id));
  });

  it("dismissToast 出列", () => {
    toast("a");
    const [item] = getToastsSnapshot();
    dismissToast(item.id);
    expect(getToastsSnapshot()).toHaveLength(0);
  });
});

describe("Toaster 渲染层", () => {
  it("无条目时渲染空 live region（常驻以便首条播报），无 status 条目", () => {
    const { container } = render(<Toaster />);
    // 容器恒渲染（aria-live 常驻——live region 与内容同帧插入时部分读屏器不播报）
    expect(container.firstElementChild).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("渲染条目（role=status）与语义配色类；关闭按钮移除条目", () => {
    toast.success("已复制");
    render(<Toaster dismissLabel="关闭提示" />);
    const item = screen.getByRole("status");
    expect(item.textContent).toContain("已复制");
    expect(item.className).toContain("bg-success-soft");

    const btn = screen.getByLabelText("关闭提示");
    fireEvent.click(btn);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

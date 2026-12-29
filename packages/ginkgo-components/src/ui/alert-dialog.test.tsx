/**
 * AlertDialog 确认对话框行为测试：
 * 1. open 渲染标题/描述与两个动作；closed 不渲染；
 * 2. 取消 → onOpenChange(false)；确认 → onConfirm 调用且不自动关窗；
 * 3. 初始焦点落在取消按钮（APG：破坏性最小的动作）；
 * 4. tone="danger" 确认键走 danger 实心底 token；
 * 5. busy 时确认禁用 + aria-busy。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { AlertDialog } from "./alert-dialog";

afterEach(cleanup);

function mount(overrides: Partial<Parameters<typeof AlertDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn();
  render(
    <AlertDialog
      open={true}
      onOpenChange={onOpenChange}
      title="删除数据源"
      description="该操作不可撤销"
      onConfirm={onConfirm}
      {...overrides}
    />
  );
  return { onOpenChange, onConfirm };
}

describe("AlertDialog", () => {
  it("open 渲染标题/描述/动作；closed 不渲染", () => {
    const { onOpenChange, onConfirm } = mount();
    expect(screen.getByText("删除数据源")).toBeTruthy();
    expect(screen.getByText("该操作不可撤销")).toBeTruthy();

    cleanup();
    render(
      <AlertDialog
        open={false}
        onOpenChange={onOpenChange}
        title="删除数据源"
        onConfirm={onConfirm}
      />
    );
    expect(screen.queryByText("删除数据源")).toBeNull();
  });

  it("取消回调 onOpenChange(false)；确认回调 onConfirm 且不自动关窗", () => {
    const { onOpenChange, onConfirm } = mount();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledTimes(1); // 未被确认动作追加触发
  });

  it("初始焦点落在取消按钮", async () => {
    mount();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "取消" })).toHaveProperty(
        "focus",
        expect.any(Function)
      );
      expect(document.activeElement?.textContent).toBe("取消");
    });
  });

  it("tone=danger 确认键走 danger 实心底 token", () => {
    mount({ tone: "danger" });
    const btn = screen.getByRole("button", { name: "确认" });
    expect(btn.className).toContain("bg-danger-solid");
    expect(btn.className).toContain("text-danger-on-solid");
  });

  it("busy 时取消/确认均禁用，确认标记 aria-busy", () => {
    mount({ busy: true });
    const confirm = screen.getByRole("button", { name: "确认" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });
});

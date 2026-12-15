// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useDevAppReload } from "./useDevAppReload";

/**
 * dev-link 自动刷新：轮询基线 / revision 变化触发 reload / 流式输出中延迟。
 * window.location.reload 在 jsdom 不可直接调用——用可写 location 桩替换。
 */
describe("useDevAppReload", () => {
  let reloadMock: () => void;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom 的 window.location.reload 不可 spy（属性不可重定义）：
    // hook 的刷新动作经参数注入，测试直接传 mock
    reloadMock = vi.fn() as unknown as () => void;
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("非 dev 进程（enabled:false）探测一次即停，不 reload", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ enabled: false }) });
    renderHook(() => useDevAppReload(false, reloadMock));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // 下一轮轮询不会发生（hook 已退出）
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reloadMock).not.toHaveBeenCalled();
  });

  it("revision 变化且空闲 → 整页 reload", async () => {
    let revision: string | null = "r1";
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ enabled: true, devRevision: revision }) });
    renderHook(() => useDevAppReload(false, reloadMock));
    await vi.advanceTimersByTimeAsync(0); // 基线 r1，不刷新
    expect(reloadMock).not.toHaveBeenCalled();

    revision = "r2"; // CLI 重启 + 产物变化
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });

  it("流式输出中 revision 变化 → 延迟；busy 结束后 reload 兑现", async () => {
    let revision: string | null = "r1";
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ enabled: true, devRevision: revision }) });
    const { rerender } = renderHook(({ busy }) => useDevAppReload(busy, reloadMock), {
      initialProps: { busy: true },
    });
    await vi.advanceTimersByTimeAsync(0); // 基线
    revision = "r2";
    await vi.advanceTimersByTimeAsync(2_000); // 生成中变化：不刷新
    expect(reloadMock).not.toHaveBeenCalled();

    rerender({ busy: false }); // 生成结束 → 兑现延迟刷新
    expect(reloadMock).toHaveBeenCalledTimes(1);
  });
});

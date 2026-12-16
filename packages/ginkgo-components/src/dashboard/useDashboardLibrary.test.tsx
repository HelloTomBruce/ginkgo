import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";
import { useDashboardLibrary } from "./useDashboardLibrary";

// L2 headless 钩子单测：依赖全注入（baseUrl/authHeaders），零宿主 import。
// 宿主适配层的组合根行为（收敛解析/registry 时序）由宿主
// src/hooks/useDashboards.test.ts 覆盖。

const noopHeaders = () => ({});

describe("useDashboardLibrary（L2 headless）", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("baseUrl 为 null：全部请求短路，返回不可用错误而非发无效请求", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() =>
      useDashboardLibrary({ baseUrl: null, appId: "analytics", authHeaders: noopHeaders })
    );
    await act(async () => {});
    expect(result.current.summaries).toEqual([]);
    expect(result.current.loaded).toBe(true);

    await act(async () => {
      const r = await result.current.favorite({ dsl: "{}" });
      expect(r).toEqual({ ok: false, error: "看板功能不可用" });
    });
    await act(async () => {
      expect(await result.current.get("d1")).toBeNull();
    });
    await act(async () => {
      expect(await result.current.rename("d1", "x")).toBe(false);
    });
    await act(async () => {
      expect(await result.current.remove("d1")).toBe(false);
    });
    // 全程零网络请求
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("baseUrl 就绪：列表拉取带 appId 过滤参数，收藏成功后自动刷新", async () => {
    const listBody = { dashboards: [{ id: "d1", title: "A" }] };
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && String(url).endsWith("/dashboards")) {
        return new Response(JSON.stringify({ dashboard: { id: "d2" } }), { status: 201 });
      }
      return new Response(JSON.stringify(listBody), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(() =>
      useDashboardLibrary({ baseUrl: "/api/apps/analytics/dashboards", appId: "analytics", authHeaders: noopHeaders })
    );
    await act(async () => {});
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/apps/analytics/dashboards?appId=analytics",
      expect.objectContaining({ headers: expect.anything(), cache: "no-store" })
    );
    expect(result.current.summaries).toHaveLength(1);

    await act(async () => {
      const r = await result.current.favorite({ dsl: "{}", title: "B" });
      expect(r).toEqual({ ok: true });
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/apps/analytics/dashboards",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("baseUrl 收敛（null → URL）：列表在就绪后自动补拉", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ dashboards: [{ id: "d9" }] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { result, rerender } = renderHook(
      ({ baseUrl }: { baseUrl: string | null }) =>
        useDashboardLibrary({ baseUrl, appId: undefined, authHeaders: noopHeaders }),
      { initialProps: { baseUrl: null as string | null } }
    );
    await act(async () => {});
    expect(result.current.summaries).toEqual([]);

    rerender({ baseUrl: "/api/apps/analytics/dashboards" });
    await act(async () => {});
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/apps/analytics/dashboards",
      expect.anything()
    );
    expect(result.current.summaries).toHaveLength(1);
  });
});

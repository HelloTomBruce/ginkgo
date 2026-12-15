import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useWorkspaceContext } from "./useWorkspaceContext";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useWorkspaceContext 工作区上下文解析", () => {
  it("enabled=false 时不发起网络请求", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(() =>
      useWorkspaceContext({
        appId: "general",
        sessionId: "s1",
        enabled: false,
      })
    );

    expect(result.current).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enabled=true 且 sessionId 就绪时拉取并返回 AppWorkspaceContextInfo", async () => {
    const mockWs = {
      id: "ws_123",
      name: "本地工程",
      path: "/tmp/repo",
      sandboxDir: "/tmp/repo",
      isGitRepo: true,
    };
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({ workspace: mockWs }),
    }));
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(() =>
      useWorkspaceContext({
        appId: "general",
        sessionId: "s_99",
        workspaceId: "ws_123",
        enabled: true,
      })
    );

    await waitFor(() => expect(result.current).toEqual(mockWs));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toContain(
      "/api/workspace?appId=general&sessionId=s_99&action=context"
    );
  });

  it("请求失败时降级为 undefined（不抛错）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      })
    );

    const { result } = renderHook(() =>
      useWorkspaceContext({
        appId: "general",
        sessionId: "s1",
        enabled: true,
      })
    );

    await waitFor(() => {
      expect(result.current).toBeUndefined();
    });
  });
});

import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useStreamingSessionTracking } from "./useStreamingSessionTracking";

const base = {
  authHeaders: () => ({}),
};

describe("useStreamingSessionTracking 应用维度", () => {
  it("脱钩会话记录 appId；后台会话移除后应用输出标记同步消失", () => {
    const { result } = renderHook(() =>
      useStreamingSessionTracking({
        ...base,
        currentSessionId: null,
        currentAppId: "analytics",
        isLoading: false,
      })
    );

    act(() => result.current.markDetached("s-best", "general"));
    expect(result.current.streamingSessionIds.has("s-best")).toBe(true);
    expect(result.current.streamingAppIds.has("general")).toBe(true);

    act(() => result.current.clearBackground("s-best"));
    expect(result.current.streamingSessionIds.has("s-best")).toBe(false);
    expect(result.current.streamingAppIds.has("general")).toBe(false);
  });

  it("当前直连流归属 currentAppId", () => {
    const { result } = renderHook(() =>
      useStreamingSessionTracking({
        ...base,
        currentSessionId: "s-active",
        currentAppId: "analytics",
        isLoading: true,
      })
    );
    expect(result.current.streamingAppIds.has("analytics")).toBe(true);
  });
});

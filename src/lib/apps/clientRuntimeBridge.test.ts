import { describe, it, expect, vi, afterEach } from "vitest";
import { createAppApiClient } from "./clientRuntimeBridge";

/** S3 归一动作 RPC 客户端：envelope 语义（不抛异常）+ 错误归一 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createAppApiClient", () => {
  it("成功 → {ok:true, data}（不抛异常）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true, count: 42 }), { status: 200 }))
    );
    const client = createAppApiClient("test-app", "sess-1");
    const result = await client.action("compute", { x: 10 });
    expect(result).toEqual({ ok: true, data: { success: true, count: 42 } });
    expect(fetch).toHaveBeenCalledWith(
      "/api/apps/test-app/action",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "compute", payload: { x: 10 }, sessionId: "sess-1" }),
      })
    );
  });

  it("HTTP 4xx/5xx → {ok:false, code:'http', status, message 取网关 error 字段}", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "会话不匹配" }), { status: 403 })
      )
    );
    const result = await createAppApiClient("test-app", "sess-1").action("ping");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("http");
      expect(result.status).toBe(403);
      expect(result.message).toContain("会话不匹配");
    }
  });

  it("网络异常 → {ok:false, code:'network'}（非 OK 响应体非法 JSON 时同样归一）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connection refused"); }));
    const result = await createAppApiClient("x", "sess-1").action("ping");
    expect(result).toMatchObject({ ok: false, code: "network" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>gateway error</html>", { status: 502 }))
    );
    const httpResult = await createAppApiClient("x", "sess-1").action("ping");
    expect(httpResult).toMatchObject({ ok: false, code: "http", status: 502 });
  });
});

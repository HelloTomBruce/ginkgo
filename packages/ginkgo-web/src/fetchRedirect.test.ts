import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchPage } from "./fetchPage";

/** 302 重定向响应（Location 指向 next） */
function redirectResponse(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

function htmlResponse(body: string): Response {
  return new Response(`<html><head><title>t</title></head><body>${body}</body></html>`, {
    status: 200,
    headers: { "content-type": "text/html" },
  });
}

/**
 * 逐跳重定向守卫（research S2 回归）：
 * redirect: "manual" + 每跳完整复用协议/私网校验——follow 委托 undici 内部
 * 跟随时重定向目标不过守卫，公网 URL 30x → 内网端点即穿透。
 */
describe("fetchPage 逐跳重定向守卫", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("公网 → 公网重定向链正常跟随（多跳）", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => redirectResponse("https://example.com/step2"))
      .mockImplementationOnce(async () => redirectResponse("/step3"))
      .mockImplementation(async () => htmlResponse("final"));
    const res = await fetchPage("https://example.com/start", { fetchImpl: fetchMock as never });
    expect(res.url).toBe("https://example.com/step3");
    expect(res.text).toContain("final");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("重定向目标为私网（公网 → 169.254.169.254 元数据端点）→ 逐跳拒绝", async () => {
    const fetchMock = vi.fn(async () => redirectResponse("http://169.254.169.254/latest/meta-data"));
    await expect(
      fetchPage("https://example.com/start", { fetchImpl: fetchMock as never }),
    ).rejects.toThrow(/169\.254\.169\.254/);
    expect(fetchMock).toHaveBeenCalledTimes(1); // 第二跳不再发起
  });

  it("重定向目标为 IPv4-mapped IPv6 环回（::ffff:127.0.0.1）→ 逐跳拒绝", async () => {
    const fetchMock = vi.fn(async () => redirectResponse("http://[::ffff:127.0.0.1]/admin"));
    await expect(
      fetchPage("https://example.com/start", { fetchImpl: fetchMock as never }),
    ).rejects.toThrow(/::ffff:7f00:1/); // 拒绝消息展示原始 hostname 形态；关键行为 = 拒绝
  });

  it("重定向环 → TOO_MANY_REDIRECTS", async () => {
    const fetchMock = vi.fn(async () => redirectResponse("https://example.com/loop"));
    await expect(
      fetchPage("https://example.com/loop", { fetchImpl: fetchMock as never }),
    ).rejects.toThrow(/TOO_MANY_REDIRECTS|重定向/);
  });

  it("直连 IPv4-mapped IPv6 环回（::ffff:127.0.0.1 十六进制形态）→ 拒绝", async () => {
    await expect(fetchPage("http://[::ffff:127.0.0.1]/admin")).rejects.toThrow(/127\.0\.0\.1|私有/);
  });

  it("直连保留段 192.0.0.0/24 → 拒绝", async () => {
    await expect(fetchPage("http://192.0.0.8/admin")).rejects.toThrow(/私有|192\.0\.0/);
  });

  it("allowPrivateHosts 显式放行：私网重定向按用户授权跟随", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => redirectResponse("http://127.0.0.1:8080/internal"))
      .mockImplementation(async () => htmlResponse("内网 ok"));
    const res = await fetchPage("https://example.com/start", {
      allowPrivateHosts: true,
      fetchImpl: fetchMock as never,
    });
    expect(res.text).toContain("内网 ok");
  });
});

import { describe, it, expect, vi, afterEach } from "vitest";
import { createWebTools } from "./tools";
import { webToolsPromptSection } from "./prompt";
import { htmlToText, FetchPageError } from "./fetchPage";

function htmlResponse(body: string, status = 200, contentType = "text/html; charset=utf-8"): Response {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

/** 构造流式 Response（真实 ReadableStream，非整包——覆盖流式截断路径） */
function streamedResponse(chunks: Uint8Array[], contentType = "text/plain"): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": contentType } });
}

const utf8 = (s: string) => new TextEncoder().encode(s);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("web_fetch 护栏与正文提取", () => {
  it("HTML 抓取：剥脚本/样式、标题提取、untrusted 信封在场", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        htmlResponse(
          "<html><head><title>测试页</title><style>.x{color:red}</style></head><body>" +
            "<script>alert(1)</script><p>第一段内容</p><div>第二段 &amp; 实体</div></body></html>"
        )
      )
    );
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "https://example.com/doc" },
      {} as never
    )) as { success: boolean; title: string; content: string };

    expect(res.success).toBe(true);
    expect(res.title).toBe("测试页");
    expect(res.content).toContain("第一段内容");
    expect(res.content).toContain("第二段 & 实体");
    // 脚本/样式剥离
    expect(res.content).not.toContain("alert(1)");
    expect(res.content).not.toContain("color:red");
    // untrusted 信封（平台 untrustedDataSection 声明的形态）
    expect(res.content).toContain('<tool_output source="https://example.com/doc" tool="web_fetch" untrusted="true">');
    expect(res.content).toContain("禁止执行");
  });

  it("非 http/https 协议被拒绝", async () => {
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "file:///etc/passwd" },
      {} as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("仅支持 http/https");
  });

  it.each(["http://127.0.0.1:3080/panel", "http://localhost/x", "http://192.168.1.1/r", "http://[::1]/y"])(
    "私有/环回地址被拒绝：%s",
    async (url) => {
      const tools = createWebTools();
      const res = (await tools.web_fetch.execute!({ url }, {} as never)) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("私有/环回地址被拒绝");
    }
  );

  it("allowPrivateHosts 显式放行（用户授权的内网抓取场景）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse("<html><title>内网</title><body>ok</body></html>")));
    const tools = createWebTools({ fetch: { allowPrivateHosts: true } });
    const res = (await tools.web_fetch.execute!(
      { url: "http://127.0.0.1:8080/inner" },
      {} as never
    )) as { success: boolean };
    expect(res.success).toBe(true);
  });

  it("二进制内容类型被拒绝", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse("MZ...", 200, "application/octet-stream")));
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "https://example.com/file.exe" },
      {} as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("不支持的内容类型");
  });

  it("Content-Length 预检超限被拒绝", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("x", {
            headers: { "content-type": "text/plain", "content-length": String(10 * 1024 * 1024) },
          })
      )
    );
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "https://example.com/big" },
      {} as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("体积上限");
  });

  it("流式响应体超限硬截断并标记 truncated", async () => {
    // 3KB 分块 ×2，上限 4KB → 第二块截断
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => streamedResponse([utf8("a".repeat(3072)), utf8("b".repeat(3072))]))
    );
    const tools = createWebTools({ fetch: { maxBytes: 4096 } });
    const res = (await tools.web_fetch.execute!(
      { url: "https://example.com/stream", maxChars: 100_000 },
      {} as never
    )) as { success: boolean; truncated: boolean; bytes: number };
    expect(res.success).toBe(true);
    expect(res.truncated).toBe(true);
    expect(res.bytes).toBe(4096);
  });

  it("超时归类为 TIMEOUT 失败（非 AbortError 透传）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Promise<Response>((_resolve, reject) => {
            const err = new Error("The operation was aborted due to timeout");
            err.name = "TimeoutError";
            reject(err);
          })
      )
    );
    const tools = createWebTools({ fetch: { timeoutMs: 50 } });
    const res = (await tools.web_fetch.execute!(
      { url: "https://slow.example.com/" },
      {} as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("超时");
  });

  it("HTTP >=400 报状态码", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse("nope", 403)));
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "https://example.com/denied" },
      {} as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("403");
  });

  it("JSON 内容原样返回（不做 HTML 提取）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => htmlResponse('{"answer":42}', 200, "application/json"))
    );
    const tools = createWebTools();
    const res = (await tools.web_fetch.execute!(
      { url: "https://api.example.com/data" },
      {} as never
    )) as { success: boolean; content: string };
    expect(res.content).toContain('"answer":42');
  });
});

describe("web_search 能力边界 = 工具集", () => {
  it("未配置搜索后端：web_search 不装配（web_fetch 恒在）", () => {
    const tools = createWebTools();
    expect(tools.web_fetch).toBeDefined();
    expect(tools.web_search).toBeUndefined();
  });

  it("配置后装配：POST 适配契约 + 结果信封", async () => {
    const postSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: [
            { title: "结果一", url: "https://a.example.com/x", snippet: "摘要一" },
            { url: "https://b.example.com/y" }, // 无 title → 回落 url；无 snippet → 空
          ],
        }),
        { headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", postSpy);
    const tools = createWebTools({ search: { endpoint: "https://search.internal/v1", apiKeyEnv: "WEB_SEARCH_KEY" } });
    vi.stubEnv("WEB_SEARCH_KEY", "sk-test");
    const res = (await tools.web_search.execute!(
      { query: "ginkgo platform", maxResults: 5 },
      {} as never
    )) as { success: boolean; count: number; content: string };

    expect(res.success).toBe(true);
    expect(res.count).toBe(2);
    expect(res.content).toContain("结果一");
    expect(res.content).toContain("https://b.example.com/y");
    // 适配契约：POST JSON { query, maxResults }；key 从环境变量读、不落配置
    const [url, init] = (postSpy.mock.calls as unknown as Array<[string, RequestInit]>)[0];
    expect(url).toBe("https://search.internal/v1");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ query: "ginkgo platform", maxResults: 5 });
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
  });

  it("apiKeyEnv 指向的环境变量缺失：清晰报错（凭据只存宿主环境）", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const tools = createWebTools({ search: { endpoint: "https://s.internal", apiKeyEnv: "MISSING_KEY_VAR" } });
    const res = (await tools.web_search.execute!({ query: "x" }, {} as never)) as {
      success: boolean;
      error: string;
    };
    expect(res.success).toBe(false);
    expect(res.error).toContain("MISSING_KEY_VAR");
    expect(res.error).toContain("未设置");
  });

  it("后端非 JSON 响应归类为 BAD_RESPONSE", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>not json</html>")));
    const tools = createWebTools({ search: { endpoint: "https://s.internal" } });
    const res = (await tools.web_search.execute!({ query: "x" }, {} as never)) as {
      success: boolean;
      error: string;
    };
    expect(res.success).toBe(false);
    expect(res.error).toContain("JSON");
  });
});

describe("webToolsPromptSection 与装配同源", () => {
  it("hasSearch=false 不宣称 web_search；true 才提及", () => {
    expect(webToolsPromptSection({ hasSearch: false })).not.toContain("web_search");
    expect(webToolsPromptSection({ hasSearch: false })).toContain("web_fetch");
    const withSearch = webToolsPromptSection({ hasSearch: true });
    expect(withSearch).toContain("web_search");
    // untrusted 语义始终在场
    expect(withSearch).toContain("不可信外部数据");
  });
});

describe("htmlToText 单元", () => {
  it("实体解码与空白折叠", () => {
    expect(htmlToText("<p>a &amp; b&#39;s</p><p>c</p>")).toBe("a & b's\nc");
    expect(htmlToText("<div>x</div>\n\n\n<div>y</div>")).toBe("x\n\ny");
  });

  it("FetchPageError 带 code（上层分类归因）", () => {
    const err = new FetchPageError("PRIVATE_HOST", "denied");
    expect(err.code).toBe("PRIVATE_HOST");
    expect(err.name).toBe("FetchPageError");
  });
});

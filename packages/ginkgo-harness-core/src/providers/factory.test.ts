import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Provider 装配：身份头（自动）+ 用户自定义头（优先）。
 *
 * 身份头按 baseURL 的 host 自动决定（opencode / openrouter / nvidia / 通用），
 * 用户配置的同名头覆盖默认值——与 DSH（pi-ai）的合并契约一致。
 *
 * ai@5 迁移注记：
 * - @ai-sdk/openai v2 的 provider 形状是「可调用 + .chat(modelId)」（缺省入口
 *   改走 Responses API，平台钉 .chat）——mock 需带 .chat；
 * - 平台身份头/用户自定义头经 withPlatformHeaders 在 **fetch 层**最终落笔
 *   （provider settings 的 headers 会被 SDK 自身 UA 后缀覆盖）——断言面从
 *   settings.headers 改为捕获 fetch init.headers。
 */

const createOpenAISpy = vi.fn();
const createAnthropicSpy = vi.fn();

type FetchInit = { headers?: Record<string, string> };
let openAIFetch: ((input: unknown, init?: FetchInit) => Promise<unknown>) | undefined;
let anthropicFetch: ((input: unknown, init?: FetchInit) => Promise<unknown>) | undefined;
let lastCapturedHeaders: Record<string, string> | undefined;

/** 捕获 platformFetch 最终落笔的 init.headers（不真实发请求） */
const captureFetch = (async (_input: unknown, init?: RequestInit) => {
  // withPlatformHeaders 以 Headers 实例落笔（大小写不敏感合并），断言面归一为
  // 小写键对象；直接读 Headers 属性取不到值
  lastCapturedHeaders = init?.headers
    ? Object.fromEntries(new Headers(init.headers as HeadersInit).entries())
    : undefined;
  throw new Error("capture-fetch-stop");
}) as unknown as typeof globalThis.fetch;

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: (opts: unknown) => {
    createOpenAISpy(opts);
    openAIFetch = (opts as { fetch?: typeof openAIFetch }).fetch;
    const provider = (model: string) => ({ modelId: model, provider: "openai-mock" });
    (provider as unknown as { chat: unknown }).chat = (m: string) => ({
      modelId: m,
      provider: "openai-mock-chat",
    });
    return provider;
  },
}));

vi.mock("@ai-sdk/anthropic", () => ({
  createAnthropic: (opts: unknown) => {
    createAnthropicSpy(opts);
    anthropicFetch = (opts as { fetch?: typeof anthropicFetch }).fetch;
    return (model: string) => ({ modelId: model, provider: "anthropic-mock" });
  },
}));

vi.mock("../reasoning/reasoningStream", () => ({
  createReasoningFetch: (baseFetch: unknown) => baseFetch,
}));

vi.mock("./resilience", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./resilience")>();
  return {
    ...actual,
    createResilientFetch: (baseFetch: unknown) => baseFetch,
    resolveResiliencePolicy: () => undefined,
  };
});

const { buildLanguageModel } = await import("./factory");

/** 驱动 mock fetch 一次，返回 platformFetch 覆写后的最终请求头 */
const finalHeaders = async (
  fetchImpl: typeof openAIFetch | typeof anthropicFetch
): Promise<Record<string, string>> => {
  // init.headers 模拟 SDK 组装完成的头（v5 会追加 SDK 自身 UA）
  await (fetchImpl?.("https://mock/v1", {
    headers: { "user-agent": "sdk-composed-ua" },
  } as FetchInit).catch(() => {}));
  return lastCapturedHeaders ?? {};
};

describe("buildLanguageModel 身份头与自定义头", () => {
  beforeEach(() => {
    createOpenAISpy.mockClear();
    createAnthropicSpy.mockClear();
    openAIFetch = undefined;
    anthropicFetch = undefined;
    lastCapturedHeaders = undefined;
  });

  it("通用端点：只带自动 User-Agent", async () => {
    buildLanguageModel(
      {
        model: "gpt-4o-mini",
        apiKey: "sk-test",
        baseURL: "https://api.openai.com/v1",
        protocol: "openai",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    // 版本必须是真实 semver——unknown 说明版本导入链断了
    expect(headers["user-agent"]).toMatch(/^ginkgo\/\d+\.\d+\.\d+ \(/);
    expect(headers["x-opencode-session"]).toBeUndefined();
  });

  it("opencode 端点：自动带 x-opencode-client 与 x-opencode-session（零配置）", async () => {
    buildLanguageModel(
      {
        model: "deepseek-v4.1-flash",
        apiKey: "sk-test",
        baseURL: "https://opencode.ai/inference/go/openai/v1",
        protocol: "openai",
        sessionId: "sess_auto_1",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    expect(headers["x-opencode-client"]).toBe("ginkgo");
    expect(headers["x-opencode-session"]).toBe("sess_auto_1");
  });

  it("opencode 端点但无 sessionId 时不发空的 session 头", async () => {
    buildLanguageModel(
      {
        model: "m",
        apiKey: "sk-test",
        baseURL: "https://opencode.ai/inference/go/openai/v1",
        protocol: "openai",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    expect(headers["x-opencode-client"]).toBe("ginkgo");
    expect("x-opencode-session" in headers).toBe(false);
  });

  it("openrouter 端点：带 HTTP-Referer 与 X-OpenRouter-Title", async () => {
    buildLanguageModel(
      {
        model: "m",
        apiKey: "sk-test",
        baseURL: "https://openrouter.ai/api/v1",
        protocol: "openai",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    expect(headers["http-referer"]).toBeDefined();
    expect(headers["x-openrouter-title"]).toBe("ginkgo");
  });

  it("nvidia 端点：X-BILLING-INVOKE-ORIGIN 首字母大写", async () => {
    buildLanguageModel(
      {
        model: "m",
        apiKey: "sk-test",
        baseURL: "https://integrate.api.nvidia.com/v1",
        protocol: "openai",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    expect(headers["x-billing-invoke-origin"]).toBe("Ginkgo");
  });

  it("用户自定义头覆盖默认身份头（大小写不敏感）", async () => {
    buildLanguageModel(
      {
        model: "m",
        apiKey: "sk-test",
        baseURL: "https://opencode.ai/inference/go/openai/v1",
        protocol: "openai",
        sessionId: "sess_auto",
        headers: {
          "user-agent": "my-agent/2.0",
          "x-opencode-session": "user-provided",
        },
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(openAIFetch);
    expect(headers["user-agent"]).toBe("my-agent/2.0");
    // Headers 归一化后不会残留大小写不同的同名 User-Agent 副本
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === "user-agent")).toEqual(["user-agent"]);
    expect(headers["x-opencode-session"]).toBe("user-provided");
    // SDK 组装的自带 UA 被平台头覆盖（withPlatformHeaders 最终落笔）
    expect(headers["user-agent"]).not.toBe("sdk-composed-ua");
  });

  it("openai 协议钉 .chat（v2 缺省 Responses API，兼容端点只用 chat completions）", () => {
    const model = buildLanguageModel(
      {
        model: "gpt-4o-mini",
        apiKey: "sk-test",
        baseURL: "https://api.openai.com/v1",
        protocol: "openai",
      },
      { customFetch: captureFetch }
    );

    expect((model as { provider?: string }).provider).toBe("openai-mock-chat");
  });

  it("anthropic 协议同样走身份层", async () => {
    buildLanguageModel(
      {
        model: "claude-x",
        apiKey: "sk-test",
        baseURL: "https://api.anthropic.com",
        protocol: "anthropic",
        sessionId: "s1",
      },
      { customFetch: captureFetch }
    );

    const headers = await finalHeaders(anthropicFetch);
    expect(headers["user-agent"]).toMatch(/^ginkgo\/\d+\.\d+\.\d+ \(/);
  });
});

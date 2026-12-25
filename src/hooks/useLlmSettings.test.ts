import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLlmSettings } from "./useLlmSettings";

describe("useLlmSettings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("首次运行（无存储、无 legacy 凭据）初始 provider 列表为空——不预置默认骨架", () => {
    const { result } = renderHook(() => useLlmSettings());

    expect(result.current.providers).toEqual([]);
    // 空态下活跃指针不指向不存在的 provider
    expect(result.current.activeProvider).toBeUndefined();
    expect(localStorage.getItem("ginkgo_llm_providers")).toBeNull();
    // 空态不假设默认模型/端点：activeModel 为空，chatBody 不下发 model/baseURL
    expect(result.current.activeModel).toBe("");
    expect(result.current.chatBody.model).toBeUndefined();
    expect(result.current.chatBody.baseURL).toBeUndefined();
  });

  it("legacy 单 key 配置迁移：只迁移凭据本身，不带入内置预设骨架", () => {
    localStorage.setItem("ginkgo_llm_api_key", "sk-legacy");
    localStorage.setItem("ginkgo_llm_base_url", "https://api.deepseek.com/v1");
    localStorage.setItem("ginkgo_llm_model", "deepseek-chat");

    const { result } = renderHook(() => useLlmSettings());

    expect(result.current.providers).toHaveLength(1);
    expect(result.current.providers[0].apiKey).toBe("sk-legacy");
    expect(result.current.providers[0].baseURL).toBe("https://api.deepseek.com/v1");
    // 迁移条目持久化
    const stored = JSON.parse(localStorage.getItem("ginkgo_llm_providers") ?? "[]");
    expect(stored).toHaveLength(1);
  });

  it("存储反序列化运行时校验：非法 provider 条目整条丢弃并 console.warn（S-9）", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(
      "ginkgo_llm_providers",
      JSON.stringify([
        {
          id: "good",
          name: "Good",
          type: "custom",
          protocol: "openai",
          baseURL: "https://api.good.com/v1",
          apiKey: "sk-good",
          models: [],
        },
        // 非法条目：id 为空 / type 非枚举 / protocol 非枚举 / 缺 apiKey / 非对象
        { id: "", name: "空 id", type: "custom", protocol: "openai", baseURL: "https://x/v1", apiKey: "k" },
        { id: "bad-type", name: "非法 type", type: "hacker", protocol: "openai", baseURL: "https://x/v1", apiKey: "k" },
        { id: "bad-protocol", name: "非法 protocol", type: "custom", protocol: "grpc", baseURL: "https://x/v1", apiKey: "k" },
        { id: "no-key", name: "缺 apiKey", type: "custom", protocol: "openai", baseURL: "https://x/v1" },
        "not-an-object",
      ])
    );

    const { result } = renderHook(() => useLlmSettings());

    // 仅合法条目存活
    expect(result.current.providers).toHaveLength(1);
    expect(result.current.providers[0].id).toBe("good");
    // 丢弃时给出告警（含丢弃数量；StrictMode 下 useState 初始化器可能执行多次，不锁死次数）
    expect(warnSpy).toHaveBeenCalled();
    expect(warnSpy.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
      "5 条非法 provider 条目已丢弃"
    );
    warnSpy.mockRestore();
  });

  it("默认 fallbackModels 为空，chatBody 中 resilience 为 undefined", () => {
    const { result } = renderHook(() => useLlmSettings());

    expect(result.current.fallbackModels).toBe("");
    expect(result.current.chatBody.resilience).toBeUndefined();
  });

  it("设置 fallbackModels 并 saveSettings 后，localStorage 保存且 chatBody 包含 fallbacks", () => {
    const { result } = renderHook(() => useLlmSettings());

    act(() => {
      result.current.setFallbackModels("gpt-4o-mini, qwen-plus");
    });

    act(() => {
      result.current.saveSettings();
    });

    expect(localStorage.getItem("ginkgo_llm_fallback_models")).toBe("gpt-4o-mini, qwen-plus");
    expect(result.current.chatBody.resilience).toEqual({
      fallbacks: ["gpt-4o-mini", "qwen-plus"],
    });
  });

  it("读取已保存的 fallbackModels 并正确解析", () => {
    localStorage.setItem("ginkgo_llm_fallback_models", "claude-3-5-sonnet, deepseek-chat");

    const { result } = renderHook(() => useLlmSettings());

    expect(result.current.fallbackModels).toBe("claude-3-5-sonnet, deepseek-chat");
    expect(result.current.chatBody.resilience).toEqual({
      fallbacks: ["claude-3-5-sonnet", "deepseek-chat"],
    });
  });

  it("当添加模型（如 k3）并保存设置时，模型列表自动按 ID 去重，不出现两个重复模型", () => {
    const { result } = renderHook(() => useLlmSettings());

    // 显式保存一个 provider（不再依赖默认预置骨架：初始列表只来自用户配置）
    act(() => {
      result.current.saveProvider({
        id: "kimi-coding",
        name: "Kimi Coding",
        type: "builtin",
        presetId: "kimi-coding",
        protocol: "openai",
        baseURL: "https://api.kimi.com/coding",
        apiKey: "sk-test",
        models: [{ id: "kimi-k2-0905-preview", contextWindow: "128000" }],
        defaultModel: "kimi-k2-0905-preview",
        enabled: true,
      });
    });

    const kimiProvider = result.current.providers.find((p) => p.id === "kimi-coding");
    expect(kimiProvider).toBeDefined();

    // 模拟添加单个模型 k3
    act(() => {
      result.current.saveProvider({
        ...kimiProvider!,
        models: [{ id: "k3", contextWindow: "128000" }],
        defaultModel: "k3",
      });
    });

    // 切换当前活跃为 kimi-coding 与 k3
    act(() => {
      result.current.switchActiveModel("kimi-coding", "k3");
    });

    // 点击保存设置
    act(() => {
      result.current.saveSettings();
    });

    // 重新获取 kimi-coding Provider
    const updatedKimi = result.current.providers.find((p) => p.id === "kimi-coding");
    expect(updatedKimi).toBeDefined();
    // 绝不出现两个 k3
    const k3Models = updatedKimi!.models.filter(
      (m) => (typeof m === "string" ? m : m.id) === "k3"
    );
    expect(k3Models).toHaveLength(1);
  });

  it("switchActiveModel 正确记录最近使用的模型并更新 recentModels", () => {
    const { result } = renderHook(() => useLlmSettings());

    // 显式保存 provider（不再依赖默认预置骨架）
    act(() => {
      result.current.saveProvider({
        id: "deepseek",
        name: "DeepSeek",
        type: "builtin",
        presetId: "deepseek",
        protocol: "openai",
        baseURL: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        models: ["deepseek-chat", "deepseek-reasoner"],
        defaultModel: "deepseek-chat",
        enabled: true,
      });
    });

    act(() => {
      result.current.switchActiveModel("deepseek", "deepseek-reasoner");
    });

    expect(result.current.activeProviderId).toBe("deepseek");
    expect(result.current.activeModel).toBe("deepseek-reasoner");
    expect(result.current.recentModels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          providerId: "deepseek",
          model: "deepseek-reasoner",
        }),
      ])
    );
  });

  it("新增 provider 且当前活跃缺失/无 Key → 自动激活新 provider（v0.4.0 回归修复）", async () => {
    // 预置 legacy 迁移产生的活跃「自定义」（无 Key）——升级用户典型状态
    localStorage.setItem("ginkgo_llm_provider", "custom");
    localStorage.setItem("ginkgo_llm_api_key", "");
    localStorage.setItem("ginkgo_llm_base_url", "https://gateway.internal.example.com/v1");
    localStorage.setItem("ginkgo_llm_model", "my-model");

    const { result } = renderHook(() => useLlmSettings());
    await act(async () => {});

    // legacy 迁移：活跃 = custom（无 Key）
    expect(result.current.activeProviderId).toBe("custom");
    expect(result.current.activeProvider?.apiKey?.trim() || "").toBe("");

    act(() => {
      result.current.saveProvider({
        id: "deepseek",
        name: "DeepSeek",
        type: "custom",
        protocol: "openai",
        baseURL: "https://api.deepseek.com",
        apiKey: "sk-new-valid-key",
        models: ["deepseek-chat"],
        defaultModel: "deepseek-chat",
        enabled: true,
      });
    });

    // 新 provider 带有效 Key → 自动激活（修复前：活跃仍停在 legacy custom）
    expect(result.current.activeProviderId).toBe("deepseek");
    expect(result.current.activeProvider.apiKey).toBe("sk-new-valid-key");
  });

});
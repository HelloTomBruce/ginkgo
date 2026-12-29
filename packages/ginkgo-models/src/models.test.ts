import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  isReasoningModel,
  isVisionModel,
  normalizeModel,
  getModelId,
  dedupeModels,
  ensureModelInList,
  uniqueProviderId,
  isModelEnabled,
  getRecentModels,
  recordRecentModel,
  resolveContextWindow,
  ModelCatalogRegistry,
  findPreset,
  inferProviderByBaseURL,
  convertCatalog,
  mergePresets,
  createDefaultConfiguredProviders,
  LLM_PROVIDER_PRESETS,
  PROVIDER_GROUP_LABELS,
  resolveProviderGroupLabel,
  type LlmProviderPreset,
} from "./index";

describe("@ginkgolab/models", () => {
  describe("模型标识与归一化", () => {
    it("normalizeModel 支持字符串与配置对象", () => {
      expect(normalizeModel("gpt-4o")).toEqual({ id: "gpt-4o" });
      expect(normalizeModel({ id: "gpt-4o", contextWindow: "128000" })).toEqual({
        id: "gpt-4o",
        contextWindow: "128000",
      });
    });

    it("getModelId 正确提取 ID", () => {
      expect(getModelId("deepseek-chat")).toBe("deepseek-chat");
      expect(getModelId({ id: "deepseek-reasoner" })).toBe("deepseek-reasoner");
    });
  });

  describe("推理思考模型判断 (isReasoningModel)", () => {
    it("按命名规则匹配已知推理模型", () => {
      expect(isReasoningModel("o1")).toBe(true);
      expect(isReasoningModel("o3-mini")).toBe(true);
      expect(isReasoningModel("deepseek-reasoner")).toBe(true);
      expect(isReasoningModel("deepseek-r1")).toBe(true);
      expect(isReasoningModel("deepseek-ai/DeepSeek-R1")).toBe(true);
      expect(isReasoningModel("qwq-32b")).toBe(true);
      expect(isReasoningModel("kimi-thinking-preview")).toBe(true);
    });

    it("Claude 3.7+ / 4 系支持 Extended Thinking，视为推理模型", () => {
      expect(isReasoningModel("claude-3-7-sonnet")).toBe(true);
      expect(isReasoningModel("claude-3.7-sonnet")).toBe(true);
      expect(isReasoningModel("claude-sonnet-4-5")).toBe(true);
      expect(isReasoningModel("claude-opus-4")).toBe(true);
      expect(isReasoningModel("claude-haiku-4-5")).toBe(true);
      expect(isReasoningModel("claude-4-sonnet")).toBe(true);
      expect(isReasoningModel("anthropic/claude-sonnet-4")).toBe(true);
    });

    it("非推理模型返回 false", () => {
      expect(isReasoningModel("gpt-4o")).toBe(false);
      expect(isReasoningModel("claude-3-5-sonnet")).toBe(false);
      expect(isReasoningModel("claude-3-haiku")).toBe(false);
      expect(isReasoningModel("deepseek-chat")).toBe(false);
      expect(isReasoningModel(null)).toBe(false);
      expect(isReasoningModel("")).toBe(false);
    });

    it("支持显式配置覆盖", () => {
      expect(isReasoningModel("custom-model", { id: "custom-model", supportsReasoning: true })).toBe(true);
      expect(isReasoningModel("o3-mini", { id: "o3-mini", supportsReasoning: false })).toBe(false);
    });
  });

  describe("视觉模型判断 (isVisionModel)", () => {
    it("按命名规则保守匹配已知视觉模型", () => {
      expect(isVisionModel("glm-4v")).toBe(true);
      expect(isVisionModel("glm-4v-plus")).toBe(true);
      expect(isVisionModel("glm-4.5v")).toBe(true);
      expect(isVisionModel("gpt-4o")).toBe(true);
      expect(isVisionModel("gpt-4o-mini")).toBe(true);
      expect(isVisionModel("gpt-4.1")).toBe(true);
      expect(isVisionModel("gpt-4-turbo")).toBe(true);
      expect(isVisionModel("claude-sonnet-4-5")).toBe(true);
      expect(isVisionModel("gemini-2.5-pro")).toBe(true);
      expect(isVisionModel("qwen-vl-max")).toBe(true);
      expect(isVisionModel("qwen2-vl-7b")).toBe(true);
      expect(isVisionModel("grok-2-vision")).toBe(true);
      expect(isVisionModel("doubao-vision-pro-32k")).toBe(true);
    });

    it("claude 系按世代精确匹配（回归：纯文本 haiku 不再误判）", () => {
      // 支持视觉的世代
      expect(isVisionModel("claude-3-5-sonnet-20241022")).toBe(true);
      expect(isVisionModel("claude-3.5-sonnet")).toBe(true); // 点分隔命名变体
      expect(isVisionModel("claude-3-7-sonnet-latest")).toBe(true);
      expect(isVisionModel("claude-3-opus-20240229")).toBe(true);
      expect(isVisionModel("claude-3-sonnet-20240229")).toBe(true);
      expect(isVisionModel("claude-opus-4")).toBe(true);
      expect(isVisionModel("claude-opus-4-1")).toBe(true);
      expect(isVisionModel("claude-haiku-4-5")).toBe(true);
      expect(isVisionModel("claude-4-5-sonnet")).toBe(true);
      // 纯文本世代（旧实现 startsWith("claude") 一刀切误判为 true）
      expect(isVisionModel("claude-3-5-haiku-20241022")).toBe(false);
      expect(isVisionModel("claude-3.5-haiku")).toBe(false);
      expect(isVisionModel("claude-haiku-3-5")).toBe(false);
      expect(isVisionModel("claude-3-haiku-20240307")).toBe(false);
      expect(isVisionModel("claude-2.1")).toBe(false);
      expect(isVisionModel("claude-instant-1.2")).toBe(false);
      // 显式配置仍可覆盖推断
      expect(isVisionModel("claude-3-5-haiku-20241022", { id: "claude-3-5-haiku-20241022", supportsVision: false })).toBe(false);
    });

    it("非视觉/无法安全推断的模型返回 false", () => {
      expect(isVisionModel("deepseek-chat")).toBe(false);
      expect(isVisionModel("glm-4.6")).toBe(false);
      expect(isVisionModel("gpt-5")).toBe(false);
      expect(isVisionModel("o3-mini")).toBe(false); // o 系存在 o1-mini 等非视觉变体，不参与推断
      expect(isVisionModel("kimi-k2")).toBe(false);
      expect(isVisionModel(null)).toBe(false);
      expect(isVisionModel("")).toBe(false);
    });

    it("支持显式配置覆盖（显式值优先于名称推断）", () => {
      expect(isVisionModel("glm-4.6", { id: "glm-4.6", supportsVision: true })).toBe(true);
      expect(isVisionModel("gpt-4o", { id: "gpt-4o", supportsVision: false })).toBe(false);
      expect(isVisionModel({ id: "glm-4v", supportsVision: false })).toBe(false);
    });
  });

  describe("列表去重与追加 (dedupeModels & ensureModelInList)", () => {
    it("isModelEnabled 正确处理 enabled 标志", () => {
      expect(isModelEnabled("gpt-4o")).toBe(true);
      expect(isModelEnabled({ id: "gpt-4o" })).toBe(true);
      expect(isModelEnabled({ id: "gpt-4o", enabled: true })).toBe(true);
      expect(isModelEnabled({ id: "gpt-4o", enabled: false })).toBe(false);
      expect(isModelEnabled(null)).toBe(false);
    });

    it("去重并优先保留对象配置", () => {
      const input = [
        "gpt-4o",
        { id: "gpt-4o", contextWindow: "128000" },
        "deepseek-chat",
        "gpt-4o",
      ];
      const result = dedupeModels(input);
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({ id: "gpt-4o", contextWindow: "128000" });
      expect(result[1]).toBe("deepseek-chat");
    });

    it("ensureModelInList 追加新模型并不重复现有模型", () => {
      const initial = ["gpt-4o"];
      const appended = ensureModelInList(initial, "claude-3-7-sonnet");
      expect(appended).toHaveLength(2);
      expect(ensureModelInList(appended, "gpt-4o")).toHaveLength(2);
    });
  });

  describe("上下文窗口解析 (resolveContextWindow)", () => {
    it("客户端 hint 优先并钳制在边界内", () => {
      expect(resolveContextWindow("gpt-4o", 64000)).toBe(64000);
      expect(resolveContextWindow("gpt-4o", 1000)).toBe(8192); // 最小值钳制
      expect(resolveContextWindow("gpt-4o", 10000000)).toBe(2000000); // 最大值钳制
    });

    it("无 hint 时命中模型匹配规则", () => {
      expect(resolveContextWindow("gpt-4o")).toBe(128000);
      expect(resolveContextWindow("gpt-4.1-mini")).toBe(1000000);
      expect(resolveContextWindow("claude-sonnet-4-5")).toBe(200000); // claude- 前缀 200k
      expect(resolveContextWindow("unknown-custom-model")).toBe(128000); // 缺省兜底
    });

    it("ModelCatalogRegistry 支持注册动态覆盖", () => {
      const registry = new ModelCatalogRegistry();
      registry.register("my-custom-prefix", 500000);
      expect(registry.resolveContextWindow("my-custom-prefix-v1")).toBe(500000);
    });
  });

  describe("预设与 Provider 推断", () => {
    it("findPreset 能找到内置预设", () => {
      expect(findPreset("deepseek")?.name).toBe("DeepSeek");
      expect(findPreset("anthropic")?.protocol).toBe("anthropic");
    });

    it("inferProviderByBaseURL 能通过 url 命中预设", () => {
      expect(inferProviderByBaseURL("https://api.deepseek.com/v1")).toBe("deepseek");
      expect(inferProviderByBaseURL("https://api.deepseek.com/v1/")).toBe("deepseek");
      expect(inferProviderByBaseURL("https://api.custom-host.com/v1")).toBe("custom");
    });

    it("createDefaultConfiguredProviders 包含常用预设", () => {
      const defaults = createDefaultConfiguredProviders();
      expect(defaults.some((p) => p.id === "deepseek")).toBe(true);
      expect(defaults.some((p) => p.id === "openai")).toBe(true);
    });

    it("createDefaultConfiguredProviders 由预设派生（数据单一来源，条目集与结构不变）", () => {
      const defaults = createDefaultConfiguredProviders();
      // 历史返回条目集与顺序保持不变（兼容导出）
      expect(defaults.map((p) => p.id)).toEqual([
        "deepseek",
        "openai",
        "anthropic",
        "moonshot",
        "kimi-coding",
        "zhipu",
        "qwen",
        "volcengine-ark",
      ]);
      for (const p of defaults) {
        expect(p.type).toBe("builtin");
        expect(p.presetId).toBe(p.id);
        expect(p.apiKey).toBe("");
        expect(p.enabled).toBe(true);
        // 字段值以 LLM_PROVIDER_PRESETS 为唯一事实来源
        const preset = findPreset(p.id);
        expect(p.name).toBe(preset?.name);
        expect(p.baseURL).toBe(preset?.baseURL);
        expect(p.models).toEqual([...(preset?.models ?? [])]);
      }
      // 派生对齐：预设侧独有的模型不再从骨架副本中丢失
      expect(defaults.find((p) => p.id === "openai")?.models).toContain("gpt-4.1");
      expect(defaults.find((p) => p.id === "volcengine-ark")?.models).toContain("doubao-coder");
    });

    it("预设分组使用 ProviderGroup 枚举值，展示名经映射解析", () => {
      for (const p of LLM_PROVIDER_PRESETS) {
        expect(p.group).toBeDefined();
        expect(Object.keys(PROVIDER_GROUP_LABELS)).toContain(p.group!);
      }
      // 数据不再存中文字面量——group 已收敛为 ProviderGroup 枚举值，
      // 「不可能出现中文值」由类型系统静态保证（无 overlap 的比较会被 tsc 拒绝），
      // 运行时断言只需覆盖枚举值经映射可还原中文展示名
      expect(resolveProviderGroupLabel("domestic")).toBe("国内主流服务");
      expect(resolveProviderGroupLabel("global")).toBe("国际主流服务");
      expect(resolveProviderGroupLabel("aggregator")).toBe("聚合平台与网关");
      expect(resolveProviderGroupLabel("local")).toBe("本地与开源部署");
      // 兼容：旧数据中的中文字面量原样透传；空值返回空串（回落由调用方处理）
      expect(resolveProviderGroupLabel("国内主流服务")).toBe("国内主流服务");
      expect(resolveProviderGroupLabel("some-unknown")).toBe("some-unknown");
      expect(resolveProviderGroupLabel(undefined)).toBe("");
    });

    it("过时模型条目已从预设清理（只删可确证下架项，不臆造新名）", () => {
      // groq：Mixtral 系已下架
      const groq = findPreset("groq");
      expect(groq?.models).not.toContain("mixtral-8x7b-32768");
      expect(groq?.defaultModel).toBe("llama-3.3-70b-versatile");
      // minimax：abab 线已停
      const minimax = findPreset("minimax");
      expect(minimax?.models).not.toContain("abab6.5s-chat");
      expect(minimax?.defaultModel).toBe("MiniMax-M2");
      // 千帆：旧 v1 命名（ernie-4.0-turbo-8k 等）全组下架 → 清空待验证补充
      const qianfan = findPreset("qianfan");
      expect(qianfan?.models).toEqual([]);
      expect(qianfan?.defaultModel).toBe("");
      // 混元：旧代命名（hunyuan-standard 等）全组下架 → 清空待验证补充
      const hunyuan = findPreset("hunyuan");
      expect(hunyuan?.models).toEqual([]);
      expect(hunyuan?.defaultModel).toBe("");
      // zhipu 上一代（glm-4-plus / glm-4-flash）仍在售，保留不动
      const zhipu = findPreset("zhipu");
      expect(zhipu?.models).toContain("glm-4-plus");
      expect(zhipu?.models).toContain("glm-4-flash");
    });

    it("mergePresets 对置空 defaultModel 的预设：过滤空串条目并回落目录模型", () => {
      const catalogPreset: LlmProviderPreset = {
        id: "qianfan-catalog",
        name: "百度千帆（目录）",
        protocol: "openai",
        baseURL: "https://qianfan.baidubce.com/v2", // 与内置 qianfan 同 baseURL，命中合并
        defaultModel: "ernie-from-catalog",
        models: ["ernie-from-catalog"],
        keyHint: "",
      };
      const merged = mergePresets([catalogPreset]);
      const hit = merged.find((p) => p.id === "qianfan");
      expect(hit).toBeDefined();
      expect(hit?.models).not.toContain(""); // 空串不混入建议列表
      expect(hit?.models).toContain("ernie-from-catalog");
      expect(hit?.defaultModel).toBe("ernie-from-catalog"); // 置空时回落首个可用模型

      // 无目录命中时保持置空（待验证后补充，不猜新名）
      const untouched = mergePresets([]).find((p) => p.id === "qianfan");
      expect(untouched?.defaultModel).toBe("");
    });

    it("convertCatalog 与 mergePresets 正确解析并合并外部目录", () => {
      const rawCatalog = {
        mockProvider: {
          id: "custom-mock",
          name: "Custom Mock",
          npm: "openai-compatible",
          api: "https://api.mock.com/v1",
          models: {
            "mock-model-1": { status: "active" },
            "mock-model-deprecated": { status: "deprecated" },
          },
        },
      };

      const converted = convertCatalog(rawCatalog);
      expect(converted).toHaveLength(1);
      expect(converted[0].id).toBe("custom-mock");
      expect(converted[0].models).toContain("mock-model-1");
      expect(converted[0].models).not.toContain("mock-model-deprecated");

      const merged = mergePresets(converted);
      expect(merged.some((p) => p.id === "custom-mock")).toBe(true);
      expect(merged.some((p) => p.id === "deepseek")).toBe(true);
    });
  });

  describe("最近使用模型 (Recent Models)", () => {
    const memoryStorage = new Map<string, string>();

    beforeEach(() => {
      memoryStorage.clear();
      vi.stubGlobal("localStorage", {
        getItem: (k: string) => memoryStorage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memoryStorage.set(k, v);
        },
        removeItem: (k: string) => {
          memoryStorage.delete(k);
        },
        clear: () => memoryStorage.clear(),
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("记录并读取最近使用，最多保留 5 个最新", () => {
      recordRecentModel("deepseek", "deepseek-chat");
      recordRecentModel("openai", "gpt-4o");
      recordRecentModel("anthropic", "claude-sonnet-4-5");

      const recents = getRecentModels();
      expect(recents).toHaveLength(3);
      expect(recents[0].model).toBe("claude-sonnet-4-5");
      expect(recents[1].model).toBe("gpt-4o");
      expect(recents[2].model).toBe("deepseek-chat");

      // 再次使用 deepseek-chat 会置顶
      recordRecentModel("deepseek", "deepseek-chat");
      const updated = getRecentModels();
      expect(updated).toHaveLength(3);
      expect(updated[0].model).toBe("deepseek-chat");
    });
  });
});


describe("Provider 实例 id 避让 (uniqueProviderId)", () => {
  it("base 空闲则原样返回", () => {
    expect(uniqueProviderId("kimi", ["openai", "zhipuai"])).toBe("kimi");
  });

  it("base 被占用则追加序号后缀（同 preset 配置多份）", () => {
    expect(uniqueProviderId("kimi", ["kimi"])).toBe("kimi-2");
    expect(uniqueProviderId("kimi", ["kimi", "kimi-2"])).toBe("kimi-3");
  });

  it("existingIds 为空时恒返回 base", () => {
    expect(uniqueProviderId("kimi", [])).toBe("kimi");
  });

  it("序号从 2 起连续递增，不产生空洞", () => {
    const taken = ["kimi", "kimi-2", "kimi-4"];
    expect(uniqueProviderId("kimi", taken)).toBe("kimi-3");
  });

  it("existingIds 不含 base 则原样返回", () => {
    // 调用方契约：编辑模式必须先过滤自身 id 再传入，否则未在编辑的
    // 条目也会被避让（见 SettingsModal handleSaveProviderForm 的 otherIds）
    expect(uniqueProviderId("kimi", ["openai"])).toBe("kimi");
  });
});

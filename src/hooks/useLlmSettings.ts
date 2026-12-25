"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  authHeaders,
  getAccessToken,
  setAccessToken as persistAccessToken,
} from "@/lib/auth";
import {
  findPreset,
  inferProviderByBaseURL,
  type ConfiguredProvider,
  normalizeModel,
  getModelId,
  dedupeModels,
  ensureModelInList,
  normalizeHeaderEntries,
  PROVIDERS_STORAGE_KEY,
  ACTIVE_PROVIDER_STORAGE_KEY,
  ACTIVE_MODEL_STORAGE_KEY,
  recordRecentModel,
  getRecentModels,
  type RecentModelItem,
} from "@/lib/llmProviders";

const STORAGE_KEYS = {
  provider: "ginkgo_llm_provider",
  apiKey: "ginkgo_llm_api_key",
  baseURL: "ginkgo_llm_base_url",
  model: "ginkgo_llm_model",
  reasoningEffort: "ginkgo_llm_reasoning_effort",
  maxTokens: "ginkgo_llm_max_tokens",
  maxSteps: "ginkgo_llm_max_steps",
  contextWindow: "ginkgo_llm_context_window",
  protocol: "ginkgo_llm_protocol",
  fallbackModels: "ginkgo_llm_fallback_models",
} as const;

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_REASONING_EFFORT = "medium";
// 留空 → 服务端默认 16384（Anthropic 协议端点必须显式带 max_tokens，避免 finishReason=length 静默截断）
const DEFAULT_MAX_TOKENS = "";
// 留空 → 服务端默认执行 50 步 / 规划 25 步（双重终态机制保证适时退出，最高150）
const DEFAULT_MAX_STEPS = "";
// 留空 → 根据模型自动推断（如 128k/1000k），支持用户显式指定（如 1024000）
const DEFAULT_CONTEXT_WINDOW = "";
const DEFAULT_PROTOCOL = "openai";
const DEFAULT_FALLBACK_MODELS = "";

function readStored(key: string, fallback: string): string {
  if (typeof window !== "undefined") {
    return localStorage.getItem(key) || fallback;
  }
  return fallback;
}

/**
 * localStorage 反序列化的运行时校验（S-9）：存储数据可能来自旧版本或被手改，
 * 必要字段（id/name/type/protocol/baseURL/apiKey）存在且形态合法才放行，
 * 非法条目整条丢弃（调用方负责 console.warn）。
 */
function isValidStoredProvider(p: unknown): p is ConfiguredProvider {
  if (typeof p !== "object" || p === null) return false;
  const c = p as Partial<ConfiguredProvider>;
  return (
    typeof c.id === "string" &&
    c.id.length > 0 &&
    typeof c.name === "string" &&
    (c.type === "builtin" || c.type === "custom") &&
    (c.protocol === "openai" || c.protocol === "anthropic") &&
    typeof c.baseURL === "string" &&
    typeof c.apiKey === "string" &&
    (c.models === undefined || Array.isArray(c.models))
  );
}

function loadInitialProviders(): ConfiguredProvider[] {
  // 不预置任何默认 provider：初始列表只来自用户显式保存的配置或 legacy 迁移。
  // 未配置时设置面板展示空态引导（「添加模型提供商」从模板快捷新建），
  // 请求侧走 NO_API_KEY 设置引导降级流——默认骨架（无 key 的内置清单）只会
  // 误导用户以为已配置（CRED_GUARD / NO_API_KEY 拦截）。
  if (typeof window === "undefined") {
    return [];
  }

  const raw = localStorage.getItem(PROVIDERS_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed.filter(isValidStoredProvider);
        if (valid.length < parsed.length) {
          console.warn(
            `[useLlmSettings] localStorage 中 ${parsed.length - valid.length} 条非法 provider 条目已丢弃（必要字段缺失或形态非法）`
          );
        }
        if (valid.length > 0) {
          return valid.map((p) => ({
            ...p,
            models: dedupeModels(p.models || []),
          }));
        }
        // 全部条目非法：视为无有效配置，落到 legacy 迁移/空态逻辑
      }
    } catch {
      // ignore
    }
  }

  // 老用户迁移：legacy 单 key 配置 → 多 provider 列表（只迁移凭据本身，
  // 不带入任何内置预设骨架）
  const legacyKey = localStorage.getItem(STORAGE_KEYS.apiKey) || "";
  const legacyBaseURL = localStorage.getItem(STORAGE_KEYS.baseURL);
  const legacyModel = localStorage.getItem(STORAGE_KEYS.model) || "";
  const legacyProtocol = (localStorage.getItem(STORAGE_KEYS.protocol) || DEFAULT_PROTOCOL) as "openai" | "anthropic";
  const legacyProviderId =
    localStorage.getItem(STORAGE_KEYS.provider) ||
    (legacyBaseURL ? inferProviderByBaseURL(legacyBaseURL) : "custom");

  if (!legacyKey && !legacyBaseURL) {
    return [];
  }

  const migrated: ConfiguredProvider[] = [
    {
      id: legacyProviderId,
      name: legacyProviderId === "custom" ? "自定义" : legacyProviderId,
      type: "custom",
      protocol: legacyProtocol,
      baseURL: legacyBaseURL || DEFAULT_BASE_URL,
      apiKey: legacyKey,
      models: legacyModel ? [legacyModel] : [],
      defaultModel: legacyModel,
      enabled: true,
    },
  ];

  try {
    localStorage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(migrated));
  } catch {
    // ignore
  }

  return migrated;
}

/**
 * LLM / 多 Provider 配置状态管理：
 * - 维护已配置的提供商列表（支持多 provider、各 provider 下多模型）
 * - 维护当前会话活跃的 provider 与 model
 * - 兼容旧版 single-provider 接口与 localStorage 键
 */
export function useLlmSettings() {
  const [showSettings, setShowSettings] = useState(false);
  const [providers, setProviders] = useState<ConfiguredProvider[]>(() =>
    loadInitialProviders()
  );

  // 活跃 Provider ID：优先读取 ACTIVE_PROVIDER 键，次选 legacy 键，再选首个配置了 key 的 provider
  const [activeProviderId, setActiveProviderId] = useState<string>(() => {
    const storedActive = readStored(ACTIVE_PROVIDER_STORAGE_KEY, "");
    if (storedActive) return storedActive;
    const legacy = readStored(STORAGE_KEYS.provider, "");
    if (legacy) return legacy;
    const initialList = loadInitialProviders();
    const withKey = initialList.find((p) => p.apiKey.trim().length > 0);
    return withKey ? withKey.id : (initialList[0]?.id || "");
  });

  const activeProvider = useMemo(() => {
    return providers.find((p) => p.id === activeProviderId) || providers[0];
  }, [providers, activeProviderId]);

  // 活跃 Model：优先读取 ACTIVE_MODEL 键，次选 legacy model，再选 activeProvider.defaultModel 或首模型
  const [activeModel, setActiveModel] = useState<string>(() => {
    const stored = readStored(ACTIVE_MODEL_STORAGE_KEY, "");
    if (stored) return stored;
    const legacy = readStored(STORAGE_KEYS.model, "");
    if (legacy) return legacy;
    const initialList = loadInitialProviders();
    const active = initialList.find((p) => p.id === activeProviderId) || initialList[0];
    const firstModel = active?.models?.[0];
    return active?.defaultModel || (firstModel ? getModelId(firstModel) : "");
  });

  // 当前活跃模型的独立配置项（支持模型绑定的 contextWindow 与 maxTokens）
  const activeModelConfig = useMemo(() => {
    if (!activeProvider?.models) return undefined;
    const list = activeProvider.models.map(normalizeModel);
    return list.find((m) => m.id === activeModel) || list[0];
  }, [activeProvider, activeModel]);

  // 全局/通用参数（部署令牌走 sessionStorage，getAccessToken 内含 legacy 接管）
  const [accessToken, setAccessTokenState] = useState(() => getAccessToken());
  // 温度设置项已移除（2026-12-22）：清掉历史持久化残留键（无人读取，避免误导后续排查）
  useEffect(() => {
    try {
      localStorage.removeItem("ginkgo_llm_temperature");
    } catch {
      // 存储被禁用（隐私模式/SSR）：清理是锦上添花，静默跳过
    }
  }, []);
  const setAccessToken = useCallback((value: string) => {
    setAccessTokenState(value);
    persistAccessToken(value);
  }, []);
  const [reasoningEffort, setReasoningEffort] = useState<"low" | "medium" | "high">(() => {
    const val = readStored(STORAGE_KEYS.reasoningEffort, DEFAULT_REASONING_EFFORT);
    return val === "low" || val === "high" ? val : "medium";
  });
  const [maxTokens, setMaxTokens] = useState(() =>
    readStored(STORAGE_KEYS.maxTokens, DEFAULT_MAX_TOKENS)
  );
  const [maxSteps, setMaxSteps] = useState(() =>
    readStored(STORAGE_KEYS.maxSteps, DEFAULT_MAX_STEPS)
  );
  const [contextWindow, setContextWindow] = useState(() =>
    readStored(STORAGE_KEYS.contextWindow, DEFAULT_CONTEXT_WINDOW)
  );
  const [fallbackModels, setFallbackModels] = useState(() =>
    readStored(STORAGE_KEYS.fallbackModels, DEFAULT_FALLBACK_MODELS)
  );

  // 保持单项状态受控（为了兼容现有单个 provider 字段或旧组件）
  const [providerId, setProviderId] = useState(() => activeProvider?.id || "");
  const [apiKey, setApiKey] = useState(() => activeProvider?.apiKey || "");
  const [baseURL, setBaseURL] = useState(() => activeProvider?.baseURL || "");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">(
    () => activeProvider?.protocol || "openai"
  );
  const [model, setModel] = useState(() => activeModel);

  // 同步 activeProvider 变更到单项状态
  const syncFromProvider = useCallback((p?: ConfiguredProvider, targetModel?: string) => {
    if (!p) return;
    setProviderId(p.id);
    setApiKey(p.apiKey);
    setBaseURL(p.baseURL);
    setProtocol(p.protocol);
    const chosenModel =
      targetModel ||
      p.defaultModel ||
      (p.models[0] ? getModelId(p.models[0]) : "");
    setModel(chosenModel);
  }, []);

  const [recentModels, setRecentModels] = useState<RecentModelItem[]>(() =>
    getRecentModels()
  );

  /**
   * 会话中切换活跃模型：直接按 providerId 与 modelName 切换
   */
  const switchActiveModel = useCallback(
    (nextProviderId: string, nextModel: string) => {
      const targetProvider = providers.find((p) => p.id === nextProviderId);
      if (!targetProvider) return;

      setActiveProviderId(nextProviderId);
      setActiveModel(nextModel);
      syncFromProvider(targetProvider, nextModel);

      const updatedRecent = recordRecentModel(nextProviderId, nextModel);
      setRecentModels(updatedRecent);

      if (typeof window !== "undefined") {
        localStorage.setItem(ACTIVE_PROVIDER_STORAGE_KEY, nextProviderId);
        localStorage.setItem(ACTIVE_MODEL_STORAGE_KEY, nextModel);
        // 同步 legacy 键，保证外部单例或现有调用层无缝工作
        localStorage.setItem(STORAGE_KEYS.provider, nextProviderId);
        localStorage.setItem(STORAGE_KEYS.apiKey, targetProvider.apiKey);
        localStorage.setItem(STORAGE_KEYS.baseURL, targetProvider.baseURL);
        localStorage.setItem(STORAGE_KEYS.model, nextModel);
        localStorage.setItem(STORAGE_KEYS.protocol, targetProvider.protocol);
      }
    },
    [providers, syncFromProvider]
  );

  /**
   * 保存提供商（新增或更新已有）
   */
  const saveProvider = useCallback(
    (provider: ConfiguredProvider) => {
      const sanitizedProvider: ConfiguredProvider = {
        ...provider,
        models: dedupeModels(provider.models || []),
      };
      let isNewProvider = false;
      setProviders((prev) => {
        const index = prev.findIndex((p) => p.id === sanitizedProvider.id);
        isNewProvider = index < 0;
        let next: ConfiguredProvider[];
        if (index >= 0) {
          next = [...prev];
          next[index] = sanitizedProvider;
        } else {
          next = [...prev, sanitizedProvider];
        }
        if (typeof window !== "undefined") {
          localStorage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(next));
        }
        return next;
      });

      // 新增 provider 且当前活跃缺失或无有效 Key → 自动激活新 provider
      // （用户直觉：刚配好的就是我要用的——此前活跃停在 legacy 迁移的旧
      // 「自定义」上，新加的不用，请求仍带旧 Key → 令牌已过期（0.4 回归实测）
      const activeEntry = providers.find((p) => p.id === activeProviderId);
      const activeInvalid = !activeEntry || !activeEntry.apiKey?.trim();
      if (isNewProvider && activeInvalid) {
        const nextModel =
          sanitizedProvider.defaultModel ||
          (sanitizedProvider.models[0]
            ? getModelId(sanitizedProvider.models[0])
            : activeModel);
        setActiveProviderId(sanitizedProvider.id);
        setActiveModel(nextModel);
        syncFromProvider(sanitizedProvider, nextModel);
        if (typeof window !== "undefined") {
          localStorage.setItem(ACTIVE_PROVIDER_STORAGE_KEY, sanitizedProvider.id);
          localStorage.setItem(ACTIVE_MODEL_STORAGE_KEY, nextModel);
          localStorage.setItem(STORAGE_KEYS.provider, sanitizedProvider.id);
          localStorage.setItem(STORAGE_KEYS.apiKey, sanitizedProvider.apiKey);
          localStorage.setItem(STORAGE_KEYS.baseURL, sanitizedProvider.baseURL);
          localStorage.setItem(STORAGE_KEYS.model, nextModel);
          localStorage.setItem(STORAGE_KEYS.protocol, sanitizedProvider.protocol);
        }
        return;
      }

      // 如果更新的是当前正在使用的 Provider，同步活跃状态
      if (provider.id === activeProviderId) {
        syncFromProvider(sanitizedProvider, activeModel);
        if (typeof window !== "undefined") {
          localStorage.setItem(STORAGE_KEYS.apiKey, sanitizedProvider.apiKey);
          localStorage.setItem(STORAGE_KEYS.baseURL, sanitizedProvider.baseURL);
          localStorage.setItem(STORAGE_KEYS.protocol, sanitizedProvider.protocol);
        }
      }
    },
    [providers, activeProviderId, activeModel, syncFromProvider]
  );

  /**
   * 删除提供商
   */
  const deleteProvider = useCallback(
    (idToDelete: string) => {
      setProviders((prev) => {
        const next = prev.filter((p) => p.id !== idToDelete);
        if (typeof window !== "undefined") {
          localStorage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(next));
        }
        return next;
      });

      // 若删除了当前活跃 Provider，切换至首个
      if (idToDelete === activeProviderId) {
        const remaining = providers.filter((p) => p.id !== idToDelete);
        if (remaining.length > 0) {
          const nextActive = remaining[0];
          const nextModel =
            nextActive.defaultModel ||
            (nextActive.models[0] ? getModelId(nextActive.models[0]) : "");
          switchActiveModel(nextActive.id, nextModel);
        }
      }
    },
    [activeProviderId, providers, switchActiveModel]
  );

  /**
   * 预设切换旧逻辑保留（供旧兼容测试使用）
   */
  const applyProvider = useCallback(
    (id: string) => {
      setProviderId(id);
      const preset = findPreset(id);
      if (preset) {
        setBaseURL(preset.baseURL);
        setProtocol(preset.protocol);
        setModel(preset.defaultModel);
      }
    },
    []
  );

  const saveSettings = useCallback(() => {
    // 1. 同步当前编辑的值更新到对应的 provider
    setProviders((prev) => {
      const idx = prev.findIndex((p) => p.id === providerId);
      let next: ConfiguredProvider[];
      if (idx >= 0) {
        next = [...prev];
        next[idx] = {
          ...next[idx],
          apiKey,
          baseURL,
          protocol,
          models: ensureModelInList(next[idx].models, model),
          defaultModel: model,
        };
      } else {
        next = [
          ...prev,
          {
            id: providerId || "custom",
            name: providerId || "自定义",
            type: "custom",
            protocol,
            baseURL,
            apiKey,
            models: ensureModelInList([], model),
            defaultModel: model,
            enabled: true,
          },
        ];
      }
      if (typeof window !== "undefined") {
        localStorage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(next));
      }
      return next;
    });

    // 2. 持久化全局与活跃键
    if (typeof window !== "undefined") {
      localStorage.setItem(ACTIVE_PROVIDER_STORAGE_KEY, providerId);
      localStorage.setItem(ACTIVE_MODEL_STORAGE_KEY, model);
      localStorage.setItem(STORAGE_KEYS.provider, providerId);
      localStorage.setItem(STORAGE_KEYS.apiKey, apiKey);
      localStorage.setItem(STORAGE_KEYS.baseURL, baseURL);
      localStorage.setItem(STORAGE_KEYS.model, model);
      localStorage.setItem(STORAGE_KEYS.reasoningEffort, reasoningEffort);
      localStorage.setItem(STORAGE_KEYS.maxTokens, maxTokens);
      localStorage.setItem(STORAGE_KEYS.maxSteps, maxSteps);
      localStorage.setItem(STORAGE_KEYS.contextWindow, contextWindow);
      localStorage.setItem(STORAGE_KEYS.protocol, protocol);
      localStorage.setItem(STORAGE_KEYS.fallbackModels, fallbackModels);
      // 部署令牌走 sessionStorage（W3-L1：同源 IIFE 可读 localStorage 是泄漏面）
      setAccessToken(accessToken);
    }
    setActiveProviderId(providerId);
    setActiveModel(model);
    setShowSettings(false);
  }, [
    setAccessToken,
    providerId,
    apiKey,
    baseURL,
    protocol,
    model,
    reasoningEffort,
    maxTokens,
    maxSteps,
    contextWindow,
    fallbackModels,
    accessToken,
  ]);

  const activeContextWindow = activeModelConfig?.contextWindow || contextWindow;
  const activeMaxTokens = activeModelConfig?.maxTokens || maxTokens;

  const chatBody = useMemo(() => {
    const fallbackList = fallbackModels
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      apiKey: (activeProvider?.apiKey || apiKey).trim() || undefined,
      baseURL: (activeProvider?.baseURL || baseURL).trim() || undefined,
      model: (activeModel || model).trim() || undefined,
      reasoningEffort,
      supportsReasoning: activeModelConfig?.supportsReasoning,
      // 视觉输入声明：显式勾选优先；未声明（undefined）时服务端按模型名保守推断
      supportsVision: activeModelConfig?.supportsVision,
      maxTokens: (activeModelConfig?.maxTokens || maxTokens).trim() || undefined,
      maxSteps: maxSteps.trim() || undefined,
      contextWindow: (activeModelConfig?.contextWindow || contextWindow).trim() || undefined,
      protocol: activeProvider?.protocol || protocol,
      // Provider 级自定义请求头（如 OpenCode Go 的 x-opencode-session）；
      // 服务端会剔除敏感头后再透传
      headers: normalizeHeaderEntries(activeProvider?.headers),
      resilience: fallbackList.length > 0 ? { fallbacks: fallbackList } : undefined,
    };
  }, [
    activeProvider?.apiKey,
    activeProvider?.baseURL,
    activeProvider?.protocol,
    activeProvider?.headers,
    activeModelConfig?.maxTokens,
    activeModelConfig?.contextWindow,
    activeModelConfig?.supportsReasoning,
    activeModelConfig?.supportsVision,
    activeModel,
    apiKey,
    baseURL,
    model,
    reasoningEffort,
    maxTokens,
    maxSteps,
    contextWindow,
    fallbackModels,
    protocol,
  ]);

  return {
    showSettings,
    setShowSettings,
    providers,
    setProviders,
    activeProviderId,
    activeModel,
    activeModelConfig,
    activeContextWindow,
    activeMaxTokens,
    activeProvider,
    recentModels,
    switchActiveModel,
    saveProvider,
    deleteProvider,
    // 保持对旧接口的兼容
    providerId,
    applyProvider,
    apiKey: activeProvider?.apiKey || apiKey,
    setApiKey,
    baseURL: activeProvider?.baseURL || baseURL,
    setBaseURL,
    model: activeModel || model,
    setModel,
    accessToken,
    setAccessToken,
    reasoningEffort,
    setReasoningEffort,
    maxTokens: activeMaxTokens,
    setMaxTokens,
    maxSteps,
    setMaxSteps,
    contextWindow: activeContextWindow,
    setContextWindow,
    fallbackModels,
    setFallbackModels,
    protocol: activeProvider?.protocol || protocol,
    setProtocol,
    authHeaders,
    saveSettings,
    chatBody,
  };
}

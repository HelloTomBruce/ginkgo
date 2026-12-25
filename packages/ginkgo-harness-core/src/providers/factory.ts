import {
  wrapLanguageModel,
  extractReasoningMiddleware,
  type HcLanguageModel,
} from "../ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  createResilientFetch,
  resolveResiliencePolicy,
  type ResiliencePolicy,
  type ResolvedModelSpec,
} from "./resilience";
import { createReasoningFetch } from "../reasoning/reasoningStream";
import { loadHarnessConfigFromEnv } from "../config";
import {
  buildIdentityHeaders,
  mergeIdentityHeaders,
  resolveProviderTarget,
} from "@ginkgolab/models";

export interface ResilienceTelemetryHooks {
  onRetry?: (info: {
    attempt: number;
    errorClass: string;
    delayMs: number;
    reason: string;
  }) => void;
  onCircuitBreak?: (info: { repeats: number; totalChars: number }) => void;
}

export interface ModelFactoryOptions {
  resiliencePolicy?: ResiliencePolicy;
  telemetryHooks?: ResilienceTelemetryHooks;
  customFetch?: typeof globalThis.fetch;
}

/**
 * 组装符合规范的 HcLanguageModel 实例：
 * 1. 协议分派（OpenAI 兼容端点 / Anthropic 端点）
 * 2. 韧性注入（指数退避重试 + 尊重 Retry-After + 超时控制）
 * 3. 针对 OpenAI 兼容端点的非标思考流拦截与重复循环熔断
 * 4. 提取 <think> 标签为标准 reasoning 分块
 */
export function buildLanguageModel(
  spec: ResolvedModelSpec,
  options: ModelFactoryOptions = {}
): HcLanguageModel {
  const baseFetch = options.customFetch ?? fetch;
  // 韧性策略四级链（见 resilience.ts 模块头）：请求体/上游显式传入 ＞ config
  // （config.resilience，经 loadHarnessConfigFromEnv 纯内存解析；构建模型实例
  // 频度下调用代价可接受）＞ 旧环境变量 ＞ 缺省。此前 override 存在时不传
  // config 层、无 override 时连 env/缺省都不生效——factory-only 路径（CLI、
  // 内嵌直连）的部署声明被整体绕过。override 已是上游解析结果时再合并一次
  // 幂等（ResolvedResiliencePolicy 各字段已钳制，重入结果不变）。
  const resolvedPolicy = resolveResiliencePolicy(
    options.resiliencePolicy,
    loadHarnessConfigFromEnv().resilience
  );
  const hooks = options.telemetryHooks;

  const normalizedBase = spec.baseURL.replace(/\/+$/, "");
  const anthropicBase = /\/v1$/.test(normalizedBase)
    ? normalizedBase
    : `${normalizedBase}/v1`;

  const resilienceRetryHooks = hooks?.onRetry
    ? { onRetry: hooks.onRetry }
    : undefined;

  let guardedFetch = baseFetch;

  if (spec.protocol === "anthropic") {
    guardedFetch = resolvedPolicy
      ? createResilientFetch(baseFetch, resolvedPolicy, resilienceRetryHooks)
      : baseFetch;
  } else {
    const reasoningFetch = createReasoningFetch(baseFetch, {
      onCircuitBreak: hooks?.onCircuitBreak,
    });
    guardedFetch = resolvedPolicy
      ? createResilientFetch(reasoningFetch, resolvedPolicy, resilienceRetryHooks)
      : reasoningFetch;
  }

  /**
   * 身份头（默认，按目标端点自动决定）+ 用户自定义头（优先）。
   * 例：指向 opencode.ai 时自动带 User-Agent 与 x-opencode-session，
   * 用户无需手填；若用户在设置页显式配了同名头，则以用户为准。
   */
  const target = resolveProviderTarget(normalizedBase);
  const identityHeaders = buildIdentityHeaders(target, { sessionId: spec.sessionId });
  const requestHeaders = mergeIdentityHeaders(identityHeaders, spec.headers);

  /**
   * 平台头最终落笔（ai@5 兼容）：provider-utils v3 的 withUserAgentSuffix 会在
   * fetch 前把 SDK 自身 UA（`ai/x.y.z ai-sdk/provider-utils/... runtime/...`）
   * 追加并覆盖 headers 里的 user-agent——经 createOpenAI/createAnthropic 的
   * headers 选项注入平台身份头/用户自定义头会被吞掉（v4 里 provider 直接透传
   * headers，显式值即最终值）。改为在自家 fetch 包装层、SDK 组装完成后覆写：
   * 显式配置的头即最终头，语义与 v4 对齐。
   */
  const withPlatformHeaders = (
    inner: typeof guardedFetch,
    headers: Record<string, string> | undefined
  ): typeof globalThis.fetch => {
    if (!headers || Object.keys(headers).length === 0) return inner;
    const platformEntries = Object.entries(headers);
    const platformKeys = new Set(platformEntries.map(([k]) => k.toLowerCase()));
    return (input, init) => {
      // HeadersInit 各种形态（plain object / Headers 实例 / 二元组数组 / Request.headers）
      // 统一归一化后再剔除同名头——大小写不敏感，避免两键并存被合并成逗号串
      const incoming =
        init?.headers ??
        (typeof Request !== "undefined" && input instanceof Request
          ? input.headers
          : undefined);
      const merged = new Headers(incoming);
      for (const key of platformKeys) merged.delete(key);
      for (const [k, v] of platformEntries) merged.set(k, v);
      return inner(input, { ...(init ?? {}), headers: merged });
    };
  };
  const platformFetch = withPlatformHeaders(guardedFetch, requestHeaders);

  const baseModel =
    spec.protocol === "anthropic"
      ? createAnthropic({
          apiKey: spec.apiKey,
          baseURL: anthropicBase,
          fetch: platformFetch,
        })(spec.model)
      : createOpenAI({
          apiKey: spec.apiKey,
          baseURL: normalizedBase,
          fetch: platformFetch,
          // ai@5 / @ai-sdk/openai v2：createOpenAI(...)(modelId) 缺省改走
          // Responses API（v4 缺省 chat completions）。平台的 OpenAI 兼容端点
          // （DeepSeek / 中转平台等）只实现 chat completions——显式钉 .chat
        }).chat(spec.model);

  return baseModel && typeof baseModel === "object"
    ? wrapLanguageModel({
        model: baseModel,
        middleware: extractReasoningMiddleware({ tagName: "think" }),
      })
    : baseModel;
}

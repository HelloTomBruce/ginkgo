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
  const resolvedPolicy = options.resiliencePolicy
    ? resolveResiliencePolicy(options.resiliencePolicy)
    : undefined;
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

  const baseModel =
    spec.protocol === "anthropic"
      ? createAnthropic({
          apiKey: spec.apiKey,
          baseURL: anthropicBase,
          fetch: guardedFetch,
          ...(requestHeaders ? { headers: requestHeaders } : {}),
        })(spec.model)
      : createOpenAI({
          apiKey: spec.apiKey,
          baseURL: normalizedBase,
          fetch: guardedFetch,
          ...(requestHeaders ? { headers: requestHeaders } : {}),
        })(spec.model);

  return baseModel && typeof baseModel === "object"
    ? wrapLanguageModel({
        model: baseModel,
        middleware: extractReasoningMiddleware({ tagName: "think" }),
      })
    : baseModel;
}

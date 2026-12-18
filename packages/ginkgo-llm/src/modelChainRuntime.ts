/**
 * 模型链运行时装配（WS-9）——自 handler.ts 物理迁出
 * （docs/package-structure-remediation-plan.md P2-⑦）。
 * 按模型链上的某个 ModelSpec 装配 languageModel（委托 providers/factory 装配）；
 * anthropic 协议叠加 Prompt Caching 滑动断点中间件（openai 走自动前缀缓存不包装）。
 */
import {
  buildLanguageModel as createConfiguredModel,
  type ResiliencePolicy,
  type ResolvedModelSpec,
  type RunId,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import { withCacheBreakpointWrapper } from "./cacheBreakpoints";
import type { LlmLanguageModel } from "./ai";

export function createLanguageModelBuilder(deps: {
  resiliencePolicy: ResiliencePolicy;
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
}): (spec: ResolvedModelSpec) => LlmLanguageModel {
  const { resiliencePolicy, telemetry, runId, sessionIdForEvents } = deps;
  /**
   * 按模型链上的某个 ModelSpec 装配 languageModel（委托 providers/factory 装配）。
   * anthropic 协议叠加 Prompt Caching 滑动断点中间件（openai 走自动前缀缓存不包装）
   */
  const buildLanguageModel = (spec: ResolvedModelSpec): LlmLanguageModel => {
    const base = createConfiguredModel(spec, {
      resiliencePolicy,
      telemetryHooks: {
        onRetry: (info) => {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "PROVIDER_RETRY",
            detail: `第 ${info.attempt} 次重试(${info.errorClass})，等待 ${info.delayMs}ms：${info.reason}`,
          });
        },
        onCircuitBreak: (info) => {
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "REPETITION_CIRCUIT",
            detail: `输出重复循环已熔断:连续 ${info.repeats} 行相同,已产出 ${info.totalChars} 字符`,
          });
        },
      },
    });
    // anthropic 协议叠加缓存断点中间件（transformParams 每次调用前改写
    // 最终 prompt——覆盖多步循环中 SDK 流内追加的 responseMessages）
    return withCacheBreakpointWrapper(spec, base);
  };
  return buildLanguageModel;
}

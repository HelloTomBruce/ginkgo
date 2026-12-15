import type { LlmDataStreamWriter, LlmUIMessageChunk } from "./ai";
import {
  writeTextPayload,
  writeDataPayload,
  writeFinishPayload,
} from "./streamWriter";
import {
  classifyProviderError,
  isRetriableErrorClass,
  type ResolvedModelSpec,
  type RunId,
  type TelemetrySink,
} from "@ginkgolab/harness-core";

/**
 * 解析 UI message stream 错误分块的正文；非法形态回退 SDK 缺省文案
 * （真实管线中正文由 toUIMessageStream 的 onError 还原为原始错误消息）
 */
function parseErrorChunk(chunk: UIMessageChunkLike): string {
  if (chunk.type === "error" && typeof chunk.errorText === "string" && chunk.errorText.length > 0) {
    return chunk.errorText;
  }
  return "An error occurred.";
}

/** streamText 结果的 UI message stream 输出面（结构化，便于测试替身） */
export interface DataStreamSource {
  toUIMessageStream(options?: {
    sendReasoning?: boolean;
    onError?: (err: unknown) => string;
  }): ReadableStream<UIMessageChunkLike>;
}

/** UI message stream 分块最小形态（测试替身可只给 type/errorText） */
export interface UIMessageChunkLike {
  type: string;
  errorText?: string;
  [key: string]: unknown;
}

/**
 * 消费「会抛错」的流：把 provider 失败（reader reject 或 `error` 分块）转成
 * 真实抛错，交给上层做分类 / fallback / 遥测。
 *
 * v4 → v5：toDataStream 是字节流（"0:"/"3:" 行协议需行缓冲解析）；v5 的
 * toUIMessageStream 直接产出 UIMessageChunk **对象流**——逐块检查透传即可，
 * 文本行缓冲机制随之消失。
 */
export async function pumpDataStream(
  result: DataStreamSource,
  dataStream: LlmDataStreamWriter
): Promise<void> {
  const reader = result
    .toUIMessageStream({
      sendReasoning: true,
      // ai@5 缺省把流内 provider 失败脱敏为 "An error occurred."（onError 缺省值）
      // ——真实原因既不落遥测也无法向用户解释，这里还原原始错误消息
      onError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
    })
    .getReader();
  try {
    // provider 失败在本管线有两副面孔，都要变成真实抛错才能进入下方
    // catch 的分类/fallback/遥测：
    // 1. reader.read() 直接 reject（传输层中断等少数路径）；
    // 2. toUIMessageStream 把 fullStream 的 error chunk 吞成 {"type":"error"}
    //    错误分块继续下发（真实 SDK 的常态，含用户停止的 AbortError）——
    //    下行逐块检测 error 分块并抛出；
    // 3. 【v5 实证】用户停止（abortSignal）时 fullStream 产 {type:"abort"} 分块
    //    （toUIMessageStream 原样透传，非 error 形态）——不识别的话流会「正常」
    //    结束：onError 不触发 → STREAM_ERROR 遥测与 persistResumable("aborted")
    //    断点续跑标记全部丢失。识别 abort 分块抛 AbortError，交给上层 aborted
    //    白名单（rethrow → onError → 既有收尾语义全部生效）。
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "abort") {
        throw new DOMException("This operation was aborted", "AbortError");
      }
      if (value.type === "error") {
        throw new Error(parseErrorChunk(value));
      }
      dataStream.write(value as unknown as LlmUIMessageChunk);
    }
  } finally {
    // 提前退出（error/abort 分块抛错）时取消内部流，避免 provider 侧继续挂起产出
    try {
      await reader.cancel();
    } catch {
      // 流已关闭/不可取消
    }
    reader.releaseLock();
  }
}

export interface AttemptFailureDeps {
  err: unknown;
  spec: ResolvedModelSpec;
  chainIndex: number;
  modelChain: ResolvedModelSpec[];
  emittedContent: boolean;
  aborted: boolean;
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
  dataStream: LlmDataStreamWriter;
}

/**
 * 失败处置结果（判别联合）：调用方按 kind 决定抛错 / 结束本轮 / 切换下一链。
 * `fallback` 只声明「下一条链的索引」，context 变更由调用方执行——避免"返回
 * continue 但要求调用方已偷偷改过状态"的隐式契约。
 */
export type AttemptFailureOutcome =
  | { kind: "rethrow" }
  | { kind: "return" }
  | { kind: "fallback"; nextIndex: number };

/**
 * 单次模型尝试失败后的处置（顺序即语义）：
 * 1. 用户停止/预算熔断 → 原样抛错，走既有 onError 路径；
 * 2. 已产出内容 → 不做透明重跑（会重复输出），抛错并留 MID_STREAM_FAILURE；
 * 3. 无 fallback 或错误类别不可切换 → 向客户端写友好错误并结束本轮；
 * 4. 可切换 → 声明切换、重投影后继续下一链。
 */
export async function handleAttemptFailure(
  deps: AttemptFailureDeps
): Promise<AttemptFailureOutcome> {
  const {
    err,
    spec,
    chainIndex,
    modelChain,
    emittedContent,
    aborted,
    telemetry,
    runId,
    sessionIdForEvents,
    dataStream,
  } = deps;


    // 用户停止/预算熔断触发的流错误走白名单：保持既有「流自然收尾 + onError
    // 路径」语义（错误分块 + STREAM_ERROR 遥测），不得 fallback 或误报
    // MID_STREAM_FAILURE
    if (aborted) {
      return { kind: "rethrow" };
    }
    const errorClass = classifyProviderError(err);
    // 切换前提:未产出任何 content 分块,且链上还有 fallback,且错误类别允许
    // (context_overflow 不重试但可换更大窗模型;rate_limit/server/network 用尽重试后切换)
    const canSwitch =
      !emittedContent &&
      chainIndex < modelChain.length - 1 &&
      (errorClass === "context_overflow" ||
        isRetriableErrorClass(errorClass));
    if (!canSwitch) {
      if (emittedContent) {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "MID_STREAM_FAILURE",
          detail: `首分块后失败(${errorClass}),不做透明重跑: ${
            err instanceof Error ? err.message : String(err)
          }`,
        });
        return { kind: "rethrow" };
      }
      const rawErrMsg = err instanceof Error ? err.message : String(err);
      telemetry.emit({
        type: "error",
        runId,
        sessionId: sessionIdForEvents,
        code: "PROVIDER_CALL_FAILED",
        detail: `模型 [${spec.model}] 调用失败: ${rawErrMsg}`,
      });
      const friendlyMsg = `⚠️ **大模型服务响应异常**\n\n- **所用模型**：\`${spec.model}\`\n- **异常详情**：\`${rawErrMsg}\`\n\n> **排查建议**：\n> 1. 请点击右上角「设置」进入「模型配置」，检查所填写的 **模型名称**（如 \`${spec.model}\` 是否支持）、**API Key** 和 **Base URL**；\n> 2. 若使用 DeepSeek 官方服务，常用模型名为 \`deepseek-chat\` 或 \`deepseek-reasoner\`；\n> 3. 检查网络、代理或中转平台额度是否充足。修改配置后，您可以直接在下方继续提问。`;
      // v5：text part 三段下发 + finish 收块（v4 的 "0:"/"d:" 手拼已废弃）
      writeTextPayload(dataStream, friendlyMsg);
      writeFinishPayload(dataStream, "stop");
      return { kind: "return" };
    }
    const next = modelChain[chainIndex + 1];
    telemetry.emit({
      type: "warn",
      runId,
      sessionId: sessionIdForEvents,
      code: "MODEL_FALLBACK",
      detail: `${spec.model} 失败(${errorClass}),切换 fallback 模型 ${next.model}`,
    });
    // 向客户端声明切换:客户端可据此解释后续输出的模型来源变化（流式下发 + 持久 data part）
    const fallbackPayload = {
      type: "model_fallback",
      from: spec.model,
      to: next.model,
      reason: errorClass,
    };
    // v5：writeData+writeMessageAnnotation 双通道并入单一持久 data part
    writeDataPayload(dataStream, fallbackPayload, "model_fallback");
    return { kind: "fallback", nextIndex: chainIndex + 1 };
}

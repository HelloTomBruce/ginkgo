import type { LlmDataStreamWriter } from "./ai";
import {
  classifyProviderError,
  isRetriableErrorClass,
  type ResolvedModelSpec,
  type RunId,
  type TelemetrySink,
} from "@ginkgolab/harness-core";

/**
 * 解析 data stream 错误分块（`3:"..."`）的正文；非法 JSON 回退 SDK 缺省文案
 * （真实管线中正文由 toDataStream 的 getErrorMessage 还原为原始错误消息）
 */
function parseErrorChunk(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line.slice(2));
    if (typeof parsed === "string" && parsed.length > 0) return parsed;
  } catch {
    // 非法 JSON（真实管线不会出现）：落到 SDK 缺省文案，交由 catch 按 unknown 分类
  }
  return "An error occurred.";
}

/** streamText 结果的 data stream 输出面（结构化，便于测试替身） */
export interface DataStreamSource {
  toDataStream(options: {
    sendReasoning?: boolean;
    getErrorMessage?: (err: unknown) => string;
  }): ReadableStream<Uint8Array>;
}

/**
 * 消费「会抛错」的流：把 provider 失败（reader reject 或 `3:` 错误分块）转成真实抛错，
 * 交给上层做分类 / fallback / 遥测。分块边界用行缓冲处理（read 字节边界未必对齐）。
 */
export async function pumpDataStream(
  result: DataStreamSource,
  dataStream: LlmDataStreamWriter
): Promise<void> {
  const reader = result
    .toDataStream({
      sendReasoning: true,
      // ai@4 缺省把流内 provider 失败脱敏为 "An error occurred."
      // （toDataStreamInternal 的 getErrorMessage 缺省值）——真实原因既
      // 不落遥测也无法向用户解释，这里还原原始错误消息
      getErrorMessage: (err: unknown) =>
        err instanceof Error ? err.message : String(err),
    })
    .getReader();
  const decoder = new TextDecoder();
  // toDataStream 产出的是规范化 data stream 分块串（0:/2:/3:/d: 前缀）
  type DataStreamChunk = Parameters<typeof dataStream.write>[0];
  try {
    // provider 失败在本管线有两副面孔，都要变成真实抛错才能进入下方
    // catch 的分类/fallback/遥测：
    // 1. reader.read() 直接 reject（传输层中断等少数路径）；
    // 2. toDataStreamInternal 把 fullStream 的 error chunk 吞成 3: 错误
    //    分块继续下发（真实 SDK 的常态，含用户停止的 AbortError）——
    //    下行按行检测 3: 前缀并抛出。
    // 分块以 \n 结尾，但 read 的字节边界未必对齐分块边界：先拼行缓冲，
    // 完整行才判定前缀，残段滚入下一轮（流尾 flush）。
    let fragment = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      fragment += decoder.decode(value, { stream: true });
      const lines = fragment.split("\n");
      fragment = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("3:")) {
          throw new Error(parseErrorChunk(line));
        }
        if (line) {
          dataStream.write(`${line}\n` as DataStreamChunk);
        }
      }
    }
    const tail = fragment + decoder.decode();
    if (tail) dataStream.write(tail as DataStreamChunk);
  } finally {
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
      dataStream.write(`0:${JSON.stringify(friendlyMsg)}\n`);
      dataStream.write(`d:{"finishReason":"stop","usage":{"promptTokens":0,"completionTokens":0}}\n`);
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
    // 向客户端声明切换:客户端可据此解释后续输出的模型来源变化（流式下发 + 注解持久化）
    const fallbackPayload = {
      type: "model_fallback",
      from: spec.model,
      to: next.model,
      reason: errorClass,
    };
    dataStream.writeData(fallbackPayload);
    dataStream.writeMessageAnnotation(fallbackPayload);
    return { kind: "fallback", nextIndex: chainIndex + 1 };
}

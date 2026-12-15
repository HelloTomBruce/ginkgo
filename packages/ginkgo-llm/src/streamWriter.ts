import { GINKGO_DATA_PART_TYPE, GINKGO_UI_STREAM_HEADERS } from "@ginkgolab/app-sdk";
import type { LlmDataStreamWriter, LlmUIMessageChunk } from "./ai";

/**
 * UI message stream 写入助手（F2-1 机械迁移层）。
 *
 * v4 → v5：DataStreamWriter 的 writeData/writeMessageAnnotation/手拼 "0:"/"d:"
 * 分块已不存在——v5 的 writer 只认 UIMessageChunk 对象。本模块把平台自有的
 * 「平台数据载荷下发」收敛为单一 data part 形态（`data-ginkgo`，payload 原样
 * 放进 data），客户端（useChat v2 onData / message parts）按 payload.type 分流：
 *   - keep_alive：transient 分块（不落 message parts，纯链路保活）
 *   - task_finish / finops_cost / context_usage / model_fallback /
 *     awaiting_human_input / stream_error：持久 data part（随消息存储）
 *
 * v4 的 message annotations 语义并入持久 data part（annotation 协议在 v5
 * UIMessage 中不存在）——客户端与存量会话迁移在 F2-3/F2-4 对齐该契约。
 */

/** 平台通用 data part 类型名（契约唯一事实来源在 @ginkgolab/app-sdk，此处透传导出） */
export { GINKGO_DATA_PART_TYPE };

/** 平台流式数据载荷（payload.type 区分语义，形状与 v4 StreamData 载荷一致） */
export interface GinkgoDataPartChunk {
  type: typeof GINKGO_DATA_PART_TYPE;
  id?: string;
  data: unknown;
  /** transient = 分块级：只给在途订阅，不落消息 parts（keep_alive 专用） */
  transient?: boolean;
}

/**
 * 下发平台数据载荷（持久：随消息 parts 存储）。
 * 传 id 时客户端按 (type,id) 原地更新同一 part（v5 data part 语义）；
 * 不传则每次 push 新 part——重复写入的载荷必须给稳定 id，否则逐步累积膨胀。
 */
export function writeDataPayload(
  writer: LlmDataStreamWriter,
  payload: unknown,
  id?: string
): void {
  writer.write({
    type: GINKGO_DATA_PART_TYPE,
    ...(id ? { id } : {}),
    data: payload,
  } as unknown as LlmUIMessageChunk);
}

/** 下发瞬态数据载荷（transient：不落消息 parts，客户端 onData 即弃） */
export function writeTransientPayload(
  writer: LlmDataStreamWriter,
  payload: unknown
): void {
  writer.write({
    type: GINKGO_DATA_PART_TYPE,
    data: payload,
    transient: true,
  } as unknown as LlmUIMessageChunk);
}

/**
 * 以 text part 下发一段完整文本（v4 的 `0:` 文本分块等价物）：
 * text-start → text-delta → text-end 三段，客户端按 parts 顺序渲染。
 */
export function writeTextPayload(
  writer: LlmDataStreamWriter,
  text: string,
  id = "msg-text"
): void {
  writer.write({ type: "text-start", id } as unknown as LlmUIMessageChunk);
  writer.write({
    type: "text-delta",
    id,
    delta: text,
  } as unknown as LlmUIMessageChunk);
  writer.write({ type: "text-end", id } as unknown as LlmUIMessageChunk);
}

/** 下发 finish 分块（v4 的 `d:` 终块等价物；正常管线由 toUIMessageStream 自带） */
export function writeFinishPayload(
  writer: LlmDataStreamWriter,
  finishReason: string
): void {
  writer.write({
    type: "finish",
    finishReason,
  } as unknown as LlmUIMessageChunk);
}

/** ai@5 UI message stream 的规范响应头（共享契约在 @ginkgolab/app-sdk） */
export const UI_STREAM_HEADERS: Record<string, string> = {
  ...GINKGO_UI_STREAM_HEADERS,
};

/**
 * 流建立前错误的 v5 SSE 错误响应（handler 外层 catch 专用）。
 * 【关键】v5 客户端（DefaultChatTransport → parseJsonEventStream/EventSourceParserStream）
 * 只认 `data: ` 前缀的 SSE 行——裸 NDJSON（v4 的 "3:" 行协议等价物）会被 SSE 规范
 * 作为未知字段行**静默忽略**（0 个事件 → 200 + 空流 + 输入框静默解锁），必须 SSE
 * 包裹才能抵达 useChat 的 onError。补 [DONE] 终止符让解析器干净收尾。
 */
export function uiStreamErrorResponse(errorMessage: string): Response {
  const body =
    `data: ${JSON.stringify({ type: "error", errorText: errorMessage })}\n\n` +
    "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { ...UI_STREAM_HEADERS } });
}

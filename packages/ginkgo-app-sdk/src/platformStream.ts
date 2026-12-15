/**
 * 平台流式协议共享常量（L0 契约唯一事实来源）。
 *
 * - `GINKGO_DATA_PART_TYPE`：服务端 streamWriter 写出的 UI message data part 类型，
 *   宿主 onData / 视图模型转换 / 上下文用量兜底全部按此消费（改一端另一端静默失配，
 *   故收敛到协议层）。
 * - `GINKGO_UI_STREAM_HEADERS`：ai@5 UI message stream（SSE 包裹 NDJSON chunks）的
 *   规范响应头，服务端响应与 StreamHub 重放通道共用同一份。
 */

/** 平台流式数据载荷的 data part 类型名 */
export const GINKGO_DATA_PART_TYPE = "data-ginkgo" as const;

/** 平台流式数据载荷（payload.type 区分语义，形状与宿主消费面契约一致） */
export interface PlatformStreamPayload {
  type: string;
  [key: string]: unknown;
}

/** ai@5 UI message stream 规范响应头（与 SDK UI_MESSAGE_STREAM_HEADERS 对齐） */
export const GINKGO_UI_STREAM_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
};

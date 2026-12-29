/**
 * AI SDK 防腐层（批次 F-1/F-2）：**本包内唯一允许 `from "ai"` 的位置**。
 *
 * 为什么：ai SDK 的大版本是消息模型 +
 * 流式协议的破坏性重写。F-1（v4 时代）收敛了 18 个文件的直接 import；F-2 升级到
 * **ai@5**（zod 4 原生），升级只改本文件 + 少量调用点：
 *   - 调用方只 import 本模块（类型用 Llm 前缀的项目名）；
 *   - `src/ai-guard.test.ts` 守卫：本模块外出现 `from "ai"` 即失败。
 *
 * v4 → v5 映射表（本文件是全仓唯一记忆点）：
 *   - LlmMessage ← CoreMessage → ModelMessage
 *   - LlmTool ← CoreTool → Tool（`parameters` → `inputSchema`）
 *   - LlmToolExecutionOptions ← ToolExecutionOptions → ToolCallOptions（字段名不变）
 *   - LlmDataStreamWriter ← DataStreamWriter → UIMessageStreamWriter
 *     （⚠ v5 只有 write(UIMessageChunk)/merge/onError——v4 的 writeData/
 *       writeMessageAnnotation/手拼 "0:" 分块已死，调用方走 write data-* 分块）
 *   - LlmModelMiddleware ← LanguageModelV1Middleware → LanguageModelMiddleware
 *     （= LanguageModelV2Middleware：transformParams 保留，middlewareVersion "v1"→"v2"，
 *      prompt 消息级 providerMetadata 更名 providerOptions）
 *   - streamText 选项：maxSteps → stopWhen: stepCountIs(n)；maxTokens → maxOutputTokens；
 *     experimental_activeTools → activeTools；onChunk part 名 v4→v5
 *     （reasoning→reasoning-start/delta/end、tool-call→tool-input-available、
 *      tool-call-delta→tool-input-delta、tool-result→tool-output-available）
 *   - experimental_repairToolCall 名称保留，回调形状变更：parameterSchema →
 *     inputSchema(toolName) 函数；error: InvalidToolArgumentsError → InvalidToolInputError；
 *     返回 ToolCall.args → input
 *   - 协议：createDataStreamResponse → createUIMessageStreamResponse（吃现成
 *     ReadableStream<UIMessageChunk>，execute 回调式在 createUIMessageStream 上）；
 *     toDataStream → toUIMessageStream；数据流头 x-vercel-ai-data-stream →
 *     x-vercel-ai-ui-message-stream；错误分块 "3:..." → {"type":"error","errorText":...}
 */

export {
  streamText,
  generateText,
  createUIMessageStream,
  createUIMessageStreamResponse,
  wrapLanguageModel,
  stepCountIs,
  jsonSchema,
  asSchema, // C1 存在性测试：defineTool zod inputSchema → AI SDK JSON Schema 全链背书
  // 客户端 UIMessage 历史 → ModelMessage 的 provider 边界转换（v5 严格校验必需）
  convertToModelMessages,
  InvalidToolInputError,
  NoSuchToolError,
} from "ai";

export type {
  ModelMessage as LlmMessage,
  Tool as LlmTool,
  ToolCallOptions as LlmToolExecutionOptions,
  UIMessageStreamWriter as LlmDataStreamWriter,
  UIMessageChunk as LlmUIMessageChunk,
  JSONValue as LlmJsonValue,
  LanguageModel as LlmLanguageModel,
  LanguageModelMiddleware as LlmModelMiddleware,
} from "ai";

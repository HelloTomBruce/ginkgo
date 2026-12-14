/**
 * AI SDK 防腐层（批次 F-1）：**本包内唯一允许 `from "ai"` 的位置**。
 *
 * 为什么（docs/architecture-remediation-plan.md W8）：ai SDK 的大版本是消息模型 +
 * 流式协议的破坏性重写（v4→v5：CoreMessage→ModelMessage、parameters→inputSchema、
 * maxSteps→stopWhen…）。此前 18 个文件直接 import，升级 = 全仓手术。收敛后：
 *   - 调用方只 import 本模块（类型用 Llm 前缀的项目名）；
 *   - 升级 = 改本文件 + 少量流式适配点，调用方零改动；
 *   - `src/ai-guard.test.ts` 守卫：adapter 外出现 `from "ai"` 即失败。
 *
 * 升级清单（v4→v5 时改这里 + handler 的两个调用点）：
 *   - LlmMessage ← CoreMessage → ModelMessage
 *   - LlmTool ← CoreTool → Tool（parameters → inputSchema）
 *   - streamText 选项 maxSteps → stopWhen: stepCountIs(n)
 *   - maxTokens → maxOutputTokens
 *   - 流式 part 名/字段（textDelta→text、args→input、result→output）
 */

export {
  streamText,
  generateText,
  createDataStreamResponse,
  wrapLanguageModel,
  InvalidToolArgumentsError,
  NoSuchToolError,
} from "ai";

export type {
  CoreMessage as LlmMessage,
  CoreTool as LlmTool,
  ToolExecutionOptions as LlmToolExecutionOptions,
  DataStreamWriter as LlmDataStreamWriter,
  JSONValue as LlmJsonValue,
  LanguageModel as LlmLanguageModel,
  LanguageModelV1Middleware as LlmModelMiddleware,
} from "ai";

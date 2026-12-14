/**
 * AI SDK 防腐层（批次 F-1）：**本包内唯一允许 `from "ai"` 的位置**。
 * （设计说明同 ginkgo-llm/src/ai——两包互不 import（L2 隔离），各持一份薄适配；
 * 升级时只改两处 adapter，不再扫 35 个文件。）
 *
 * 升级清单（v4→v5）：HcMessage ← CoreMessage → ModelMessage；
 * HcTool ← CoreTool → Tool（parameters → inputSchema）。
 */

export {
  generateText,
  jsonSchema,
  streamText,
  tool,
  wrapLanguageModel,
  extractReasoningMiddleware,
} from "ai";

export type {
  CoreMessage as HcMessage,
  CoreTool as HcTool,
  LanguageModel as HcLanguageModel,
  LanguageModelV1Middleware as HcModelMiddleware,
} from "ai";

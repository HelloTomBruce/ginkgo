/**
 * @ginkgolab/llm
 * 领域中立的 LLM 编排装配包：streamText 生命周期、模型链韧性、流中继、
 * 预算熔断、上下文治理与多应用接缝（resolveAppPrompt / resolveAppTools /
 * deliverable / onTaskFinish）。
 * 底层执行、韧性、配额计量与状态图由通用底座 @ginkgolab/harness-core 驱动；
 * 应用领域逻辑（如数据分析的 prompt/方法卡/跨源）全部经接缝由应用包注入。
 */

// 业务主入口与上下文
export { createAnalyzeHandler } from "./handler";
export type {
  AnalyzeHandlerOptions,
  AnalyzeRequestBody,
  AppResolutionContext,
  AppSourceSummary,
  AuthContext,
  SessionContextMeta,
  SessionContextStore,
  SessionContextUpdateResult,
} from "./handler";
/**
 * 轮次档位单一归一点（RFC-2 F6.7）：请求体 → {mode, confirm} 纯函数。
 * 宿主直调 RPC 面（/api/apps/[appId]/action、catch-all）与编排层（modelParams）
 * 必须共用本函数——请求原文（direct/execute 等旧值）永不透传给应用。
 */
export {
  mergeAuthoritativeTurn,
  normalizeTurn,
  type NormalizedTurn,
} from "./turnMode";

// 聊天附件内联器（引用 URL → dataUri；视觉能力门禁）
export { inlineChatAttachments, extractWorkspaceFilePath } from "./attachments";
export { buildGenericSummaryPrompt } from "./context";
export type { InlineAttachmentsOptions, WorkspaceAttachmentBlob } from "./attachments";

// 平台提示词设施（注入防御纪律段 + 中立兜底提示词）
export {
  untrustedDataSection,
  withPlatformGuardrails,
  getPlatformBasePrompt,
  runtimeEnvironmentSection,
  resumedRunSection,
  mcpSourcesSection,
  resolveHostTimeZone,
  RESUMED_RUN_SECTION_MARKER,
  MCP_SOURCES_SECTION_MARKER,
  MCP_INSTRUCTIONS_MAX_CHARS,
  MCP_INSTRUCTIONS_TOTAL_CHARS,
  type RuntimeEnvironmentInput,
  type McpSourceInput,
} from "./platformPrompt";

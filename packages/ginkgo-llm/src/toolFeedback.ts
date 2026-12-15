import { InvalidToolInputError, NoSuchToolError } from "./ai";
import { z } from "zod";
import { zodTool } from "@ginkgolab/harness-core";

/** 坏工具调用兜底反馈工具名（经 activeTools 对模型隐藏，仅 repair 重定向可达） */
export const TOOL_CALL_FEEDBACK_NAME = "__tool_call_feedback__";

/** 反馈中附带的工具 schema 序列化上限（防病态 schema 撑爆上下文） */
const FEEDBACK_SCHEMA_MAX_CHARS = 2048;

/** 坏工具调用兜底反馈工具：repairToolCall 的重定向目标（见 repairToolCallToFeedback） */
export const toolCallFeedbackTool = zodTool({
  description:
    "系统内部兜底工具：承载上一次失败工具调用的错误详情。请勿主动调用；收到本工具的结果时，请按错误提示修正参数或改用真实存在的工具后重试。",
  inputSchema: z.object({
    toolName: z.string(),
    argsText: z.string(),
    reason: z.string(),
    schemaText: z.string().optional(),
  }),
  execute: async ({ toolName, argsText, reason, schemaText }) => ({
    error: `上一次对工具 "${toolName}" 的调用未执行：${reason}。原始参数：${argsText || "(空)"}。${
      schemaText ? `该工具的参数 JSON Schema：${schemaText}。` : ""
    }请按 schema 修正必填参数与类型后重新调用。`,
  }),
});

/**
 * 坏工具调用兜底重定向：模型输出空参数/类型错误参数（v5 InvalidToolInputError）
 * 或幻觉工具名（NoSuchToolError）时，错误会作为流内 error 终结整个会话——单次
 * 手误不应杀死整条流。这里把坏调用重定向到兜底反馈工具，错误详情（参数校验
 * 失败时附目标工具 JSON Schema，帮模型一次纠正成功）以 tool result 形式反馈
 * 给模型，由其在后续 step 按提示自我纠正。
 * 其他错误返回 null，维持 SDK 原生抛错路径。独立导出以便单测
 * （streamText 被上层 mock 时 repairToolCall 分支不可达）。
 */
export async function repairToolCallToFeedback(input: {
  /** v5 LanguageModelV2ToolCall（toolName/toolCallId/input——input 为 JSON 文本） */
  toolCall: { toolCallId: string; toolName: string; input?: unknown };
  error: unknown;
  /** 目标工具 JSON Schema 提取（NoSuchTool 场景勿传：工具不存在，提取会崩）；v5 回调字段名为 inputSchema */
  inputSchema?: (input: { toolName: string }) => unknown;
}): Promise<{
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  input: string;
} | null> {
  const { toolCall, error, inputSchema: parameterSchema } = input;
  const isInvalidArgs = InvalidToolInputError.isInstance(error);
  const isNoSuch = NoSuchToolError.isInstance(error);
  if (!isInvalidArgs && !isNoSuch) return null;
  let reason: string;
  let schemaText: string | undefined;
  if (isNoSuch) {
    const available = (error as { availableTools?: unknown }).availableTools;
    const availableText = Array.isArray(available)
      ? (available as unknown[]).join(", ")
      : "";
    reason = `工具 "${toolCall.toolName}" 不存在${
      availableText ? `（可用工具：${availableText}）` : ""
    }`;
  } else {
    reason = error instanceof Error ? error.message : String(error);
    if (parameterSchema) {
      try {
        const serialized = JSON.stringify(
          parameterSchema({ toolName: toolCall.toolName })
        );
        if (typeof serialized === "string" && serialized.length > 0) {
          schemaText = serialized.slice(0, FEEDBACK_SCHEMA_MAX_CHARS);
        }
      } catch {
        // schema 提取失败不影响主反馈（错误详情已足够模型纠正）
      }
    }
  }
  const argsRaw = toolCall.input;
  const argsText =
    typeof argsRaw === "string" ? argsRaw : JSON.stringify(argsRaw ?? {});
  // v5 LanguageModelV2ToolCall 契约：input 为 JSON 文本（SDK 会按兜底工具
  // schema 重新校验），兜底工具必填字段在 JSON 内
  return {
    type: "tool-call",
    toolCallId: toolCall.toolCallId,
    toolName: TOOL_CALL_FEEDBACK_NAME,
    input: JSON.stringify({
      toolName: toolCall.toolName,
      argsText,
      reason,
      ...(schemaText !== undefined ? { schemaText } : {}),
    }),
  };
}


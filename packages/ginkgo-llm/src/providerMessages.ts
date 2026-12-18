/**
 * provider 边界的消息形状分流（v5 严格校验适配）——自 handler.ts 物理迁出
 * （docs/package-structure-remediation-plan.md P2-⑦，纯函数零闭包依赖）。
 * - UIMessage 形状（parts 数组）→ convertToModelMessages 逐条转换
 *   （单条转换无跨消息依赖：assistant 工具 part 自包含展开为 assistant+tool 两条）；
 * - ModelMessage 兼容形状（content 字符串/数组，内部构造历史与重放）→ 原样直传
 *   （v5 streamText 接受；整体 convert 会因 tool role 无 parts 抛出）。
 */
import { convertToModelMessages } from "./ai";
import { isRecord } from "./toolHistorySanitize";

/** v4 形态工具调用（顶层 toolInvocations / parts 内 tool-invocation 包裹）→ v5 扁平 tool part */
function legacyToolInvocationToPart(inv: Record<string, unknown>): Record<string, unknown> {
  const toolName = typeof inv.toolName === "string" ? inv.toolName : "tool";
  const state = typeof inv.state === "string" ? inv.state : "";
  const hasResult = "result" in inv || "output" in inv;
  const v5State =
    state === "partial-call"
      ? "input-streaming"
      : state === "call" || !hasResult
        ? "input-available"
        : "output-available";
  const input = inv.args ?? inv.input;
  const output = inv.output ?? inv.result;
  return {
    type: `tool-${toolName}`,
    toolCallId: typeof inv.toolCallId === "string" ? inv.toolCallId : "",
    toolName,
    state: v5State,
    ...(input !== undefined ? { input } : {}),
    ...(v5State === "output-available" ? { output } : {}),
  };
}

/** 服务端侧 legacy UI 消息（v4 形状）→ canonical v5 parts（convertToModelMessages 只认 v5 part） */
function normalizeLegacyUiParts(m: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (Array.isArray(m.parts)) {
    for (const part of m.parts) {
      if (!isRecord(part)) continue;
      if (part.type === "tool-invocation" && isRecord(part.toolInvocation)) {
        out.push(legacyToolInvocationToPart(part.toolInvocation));
      } else if (
        part.type === "reasoning" &&
        typeof part.text !== "string" &&
        typeof part.reasoning === "string"
      ) {
        const { reasoning: _legacy, ...rest } = part;
        void _legacy;
        out.push({ ...rest, type: "reasoning", text: part.reasoning });
      } else {
        out.push(part);
      }
    }
  }
  if (Array.isArray(m.toolInvocations)) {
    for (const inv of m.toolInvocations) {
      if (isRecord(inv)) out.push(legacyToolInvocationToPart(inv));
    }
  }
  if (typeof m.content === "string" && m.content && !out.some((p) => p.type === "text")) {
    out.unshift({ type: "text", text: m.content });
  }
  return out;
}

export function toProviderMessages(
  messages: unknown[],
  onDowngrade?: (detail: string) => void
): unknown[] {
  return messages.flatMap((m) => {
    if (!isRecord(m)) return [m];
    // 无 parts / toolInvocations 的 ModelMessage 兼容形状原样直传
    if (!Array.isArray(m.parts) && !Array.isArray(m.toolInvocations)) return [m];
    const rawParts = Array.isArray(m.parts) ? (m.parts as unknown[]) : [];
    const needsLegacyNormalize =
      Array.isArray(m.toolInvocations) ||
      rawParts.some(
        (p) =>
          !isRecord(p) ||
          (p.type === "tool-invocation" && isRecord(p.toolInvocation)) ||
          (p.type === "reasoning" && typeof p.text !== "string" && typeof p.reasoning === "string")
      );
    const parts = needsLegacyNormalize
      ? normalizeLegacyUiParts(m)
      : (rawParts as Array<Record<string, unknown>>);
    if (!parts.length) return [];
    try {
      return convertToModelMessages([{ ...m, parts } as never], {
        ignoreIncompleteToolCalls: true,
      }) as unknown[];
    } catch (err) {
      // 单条不合规（畸形历史）不拖垮整轮：降级为纯文本 ModelMessage。
      // 绝不能原样返回 UIMessage——那会让整条 prompt 被 v5 校验拒绝。
      const role = m.role === "user" ? "user" : "assistant";
      const textParts = parts
        .filter((p): p is { type: string; text?: unknown } => isRecord(p) && p.type === "text")
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("");
      onDowngrade?.(
        `${String(m.role)} UIMessage 转换失败，降级为纯文本并丢弃非文本 part：${err instanceof Error ? err.message : String(err)}`
      );
      if (!textParts) return [];
      return [{ role, content: textParts }];
    }
  });
}

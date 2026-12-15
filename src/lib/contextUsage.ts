import { GINKGO_DATA_PART_TYPE } from "@ginkgolab/app-sdk";
import { estimateMessagesTokens, resolveContextWindow } from "@ginkgolab/llm/context";

/** 从服务端 StreamData 中倒序提取最后一条有效的单步实测 context_usage（无则返回 null） */
export function lastContextUsageFromData(data: unknown): number | null {
  if (!Array.isArray(data)) return null;
  for (let i = data.length - 1; i >= 0; i--) {
    const item = data[i] as { type?: string; promptTokens?: number } | null;
    if (
      item &&
      item.type === "context_usage" &&
      typeof item.promptTokens === "number" &&
      item.promptTokens > 0
    ) {
      return item.promptTokens;
    }
  }
  return null;
}

/** 上下文用量派生（纯函数，组件外定义以兼容 React Compiler 手动记忆化） */
export function deriveContextUsage(
  data: unknown,
  fallbackPromptTokens: number | null,
  model: string,
  contextWindowHint?: string | number,
  sessionPromptTokens?: number | null,
  messages?: unknown[]
): { promptTokens: number; window: number } {
  const windowSize = resolveContextWindow(model, contextWindowHint);

  // 1. 优先从当前流式 data（服务端 StreamData 下发的最后一步真实单步 context_usage）读取
  const streamedUsage = lastContextUsageFromData(data);
  if (streamedUsage !== null) {
    return { promptTokens: streamedUsage, window: windowSize };
  }

  // 2. 其次回退到内存中的 fallbackPromptTokens（兼容流式收尾或新 Turn 生成期间保持上一轮有效值，Freeze-on-Flight）
  if (typeof fallbackPromptTokens === "number" && fallbackPromptTokens > 0) {
    return { promptTokens: fallbackPromptTokens, window: windowSize };
  }

  // 3. 再次回退到活跃会话持久化的 context.lastPromptTokens（跨会话切换与刷新恢复）
  if (typeof sessionPromptTokens === "number" && sessionPromptTokens > 0) {
    return { promptTokens: sessionPromptTokens, window: windowSize };
  }

  // 4. 再次从历史消息的 finops_cost 注解回溯实测值（Ground-Truth Annotation Fallback）
  // 每条 Assistant 消息均在注解中记录了该轮真实发往 LLM 的实际 promptTokens（含系统提示词与全部工具 Schema），
  // 页面刷新（F5）或会话持久化字段延迟时，优先从中提取最后一条实测值，彻底杜绝只算可见字符导致的断崖式跳水（如 20+% -> 3%）
  if (Array.isArray(messages) && messages.length > 0) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i] as {
        role?: string;
        annotations?: Array<{ type?: unknown; promptTokens?: unknown }>;
        parts?: unknown;
      } | null;
      if (!m || m.role !== "assistant") continue;
      const candidates: Array<{ type?: unknown; promptTokens?: unknown }> = [];
      if (Array.isArray(m.annotations)) candidates.push(...m.annotations);
      // v5：平台载荷在 data-ginkgo part（视图模型才把 part 转回 annotations；
      // 这里收到的是原始 useChat 消息），必须同时扫描 parts 否则兜底恒失效
      if (Array.isArray(m.parts)) {
        for (const part of m.parts) {
          if (
            part &&
            typeof part === "object" &&
            (part as { type?: unknown }).type === GINKGO_DATA_PART_TYPE
          ) {
            const data = (part as { data?: unknown }).data;
            if (data && typeof data === "object") {
              candidates.push(data as { type?: unknown; promptTokens?: unknown });
            }
          }
        }
      }
      for (const a of candidates) {
        if (
          a &&
          a.type === "finops_cost" &&
          typeof a.promptTokens === "number" &&
          Number.isFinite(a.promptTokens) &&
          a.promptTokens > 0
        ) {
          return { promptTokens: a.promptTokens, window: windowSize };
        }
      }
    }
  }

  // 5. 纯新会话首条消息发送但尚未获得 AI 回复时的启发式粗估
  if (Array.isArray(messages) && messages.length > 1) {
    const estimated = estimateMessagesTokens(messages);
    if (estimated > 0) {
      return { promptTokens: estimated, window: windowSize };
    }
  }

  return { promptTokens: 0, window: windowSize };
}

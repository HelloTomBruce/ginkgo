import type { HcMessage } from "../ai";
import type { ContextBudget, ProjectionResult } from "./types";
import { estimateMessageTokens } from "./estimator";
import { estimateTextTokensHeuristic } from "../tokenizer/heuristic";
import type { TokenizerEstimator } from "../tokenizer/types";

export const DEFAULT_PRUNED_PLACEHOLDER = (toolName: string) =>
  `[已裁剪: ${toolName}]`;

function roleOf(m: unknown): string {
  return ((m as { role?: unknown } | null)?.role as string) ?? "";
}

function toolNamesOf(m: unknown): string[] {
  const content = (m as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return [];
  return content
    .filter(
      (p): p is Record<string, unknown> => p !== null && typeof p === "object"
    )
    .filter((p) => p.type === "tool-result")
    .map((p) => (typeof p.toolName === "string" ? p.toolName : "tool"));
}

export interface ProjectMessagesOptions {
  messages: HcMessage[];
  budget: ContextBudget;
  /** usage.promptTokens 实测锚点（若有，校准首轮/未修改阶段） */
  anchorTokens?: number;
  /** system prompt 估算 token */
  systemTokens?: number;
  /** Tokenizer 估算器（可选注入；缺省使用启发式） */
  tokenizer?: TokenizerEstimator;
  /** 消息保护豁免谓词 */
  isProtectedMessage?: (
    message: HcMessage,
    index: number,
    total: number
  ) => boolean;
  /** 自定义裁剪占位符 */
  placeholderFormatter?: (toolName: string) => string;
}

/**
 * 构造面向 LLM 的投影消息列表。
 * 输入的 messages 保持原样不被修改。
 */
export function projectMessagesWithPruning(
  opts: ProjectMessagesOptions
): ProjectionResult {
  const { messages, budget } = opts;
  const overhead = opts.systemTokens ?? 0;
  const countText: (text: string) => number = opts.tokenizer
    ? opts.tokenizer.encode.bind(opts.tokenizer)
    : estimateTextTokensHeuristic;

  // Token 估算按消息 index memoize：同一请求内会做 2-3 轮全量估算
  //（首轮总量、retain 窗口逐条、裁剪后重估），未变化的消息（同一对象引用）
  // 直接复用缓存，只对被裁剪替换的新消息重算——大上下文时省掉重复全量估算。
  const tokenByIndex = new Map<number, number>();
  const memoizedEstimate = (m: HcMessage, i: number): number => {
    const cached = tokenByIndex.get(i);
    if (cached !== undefined) return cached;
    const t = estimateMessageTokens(m, countText);
    tokenByIndex.set(i, t);
    return t;
  };

  let heuristic = 0;
  for (let i = 0; i < messages.length; i++) heuristic += memoizedEstimate(messages[i], i);
  const estimated = Math.max(heuristic, opts.anchorTokens ?? 0) + overhead;

  // 1. 未超阈值：原样直发，零开销
  if (estimated <= budget.triggerAt) {
    return {
      messages,
      pruned: false,
      prunedCount: 0,
      estimatedPromptTokens: estimated,
      summarizeUpToIndex: -1,
    };
  }

  // 2. 计算保留窗口：从最新消息向前累计直至 retainTokens
  let acc = 0;
  let retainFrom = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = memoizedEstimate(messages[i], i);
    if (acc + t > budget.retainTokens && retainFrom < messages.length) {
      retainFrom = i + 1;
      break;
    }
    acc += t;
    retainFrom = i;
  }

  // 极端小会话（所有消息都在保留窗口内），已无可剪空间
  if (retainFrom <= 0) {
    return {
      messages,
      pruned: false,
      prunedCount: 0,
      estimatedPromptTokens: estimated,
      summarizeUpToIndex: -1,
    };
  }

  const formatPlaceholder =
    opts.placeholderFormatter ?? DEFAULT_PRUNED_PLACEHOLDER;

  // 3. 执行第一道精简（Pruning）：
  // 只精简保留窗口外且未被豁免的 tool 结果，严格保护 tool-call/result 协议完整性
  let prunedCount = 0;
  const projected = messages.map((m, i) => {
    if (i >= retainFrom) return m; // 保留窗口内原样保留
    if (roleOf(m) !== "tool") return m; // 用户/assistant 不直接剪

    // 检查业务保护豁免
    if (opts.isProtectedMessage?.(m, i, messages.length)) {
      return m;
    }

    const content = (m as { content?: unknown }).content;
    if (!Array.isArray(content)) return m;

    const names = toolNamesOf(m);
    prunedCount += names.length;
    // 该 index 的消息体已被替换为占位符，作废旧估算缓存，
    // 让第 4 步重估按新内容重算（否则占位符会命中原始大 payload 的缓存）
    tokenByIndex.delete(i);

    return {
      ...m,
      content: content.map((p) =>
        p !== null &&
        typeof p === "object" &&
        (p as { type?: unknown }).type === "tool-result"
          ? {
              ...(p as Record<string, unknown>),
              // v5 协议：tool-result 载体是 output 判别联合（text 值形态）
              output: {
                type: "text",
                value: formatPlaceholder(
                  typeof (p as { toolName?: unknown }).toolName === "string"
                    ? (p as { toolName: string }).toolName
                    : "tool"
                ),
              },
            }
          : p
      ),
    } as HcMessage;
  });

  // 4. 重估裁剪后的 token（未替换的消息命中 memoize 缓存，只有新占位符重算）
  let afterPrune = overhead;
  for (let i = 0; i < projected.length; i++) {
    afterPrune += memoizedEstimate(projected[i], i);
  }
  const needSummary = afterPrune > budget.triggerAt;

  return {
    messages: projected,
    pruned: prunedCount > 0,
    prunedCount,
    estimatedPromptTokens: afterPrune,
    summarizeUpToIndex: needSummary ? retainFrom - 1 : -1,
  };
}

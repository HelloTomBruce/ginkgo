/**
 * 消息内容块模型与构建（从 MessageList 抽出的纯逻辑，便于函数级测试）。
 *
 * 职责：
 * 1. ContentBlock 类型与冗余去重（dedupeContentBlocks）：模型在工具调用前后可能
 *    复读输出两份一模一样的报告与看板（尤其 finish_task 终态确认后），渲染前需要
 *    做防御性去重，保证单条回复至多渲染一个看板；
 * 2. 内容块构建（buildContentBlocks）：把 AI SDK parts / 旧式 toolInvocations 消息
 *    解析为按真实执行顺序排列的交错分块（文本/工具/思考）。
 */
import { extractUiSpec } from "../../lib/extractUiSpec";

export interface ToolInvocationState {
  state: "call" | "result" | "partial-call";
  toolCallId: string;
  toolName: string;
  args?: { sql?: string; [key: string]: unknown };
  result?: unknown;
}

export type TextBlock = {
  type: "text";
  id: string;
  textPart: string;
  uiSpecPart: string;
  isClosed?: boolean;
  isLast: boolean;
};

export type ToolsBlock = {
  type: "tools";
  id: string;
  tools: ToolInvocationState[];
};

export type ReasoningBlock = {
  type: "reasoning";
  id: string;
  reasoning: string;
  isLast: boolean;
};

export type ContentBlock = TextBlock | ToolsBlock | ReasoningBlock;

/** AI SDK 消息流 part（ai@5 UI 流的结构子集） */
export interface UIPart {
  type: string;
  text?: string;
  toolInvocation?: ToolInvocationState;
  reasoning?: string;
  [key: string]: unknown;
}

/**
 * 流式 assistant 消息是否尚无任何可见内容：
 * ai@5 的 UI 流先发 start 分块，useChat 会立即物化一条空 assistant 消息（parts=[]）。
 * 若照常渲染就是空白气泡（白框 + 光标），直到首个 reasoning/text 分块抵达。
 * 该阶段应继续展示「AI 正在分析意图…」加载卡，保持与旧版一致的首响应等待体验。
 */
export function isEmptyStreamingAssistantMessage(msg: {
  role: string;
  content: string;
}): boolean {
  if (msg.role !== "assistant") return false;
  if (msg.content.trim().length > 0) return false;
  const raw = msg as unknown as {
    parts?: unknown[];
    toolInvocations?: unknown[];
  };
  const hasParts = Array.isArray(raw.parts) && raw.parts.length > 0;
  const hasTools = Array.isArray(raw.toolInvocations) && raw.toolInvocations.length > 0;
  return !hasParts && !hasTools;
}

/** 控制面工具（编排层协议，非业务操作）：不出现在用户可见的工具时间线 */
export const CONTROL_PLANE_TOOLS = new Set(["finish_task"]);

/**
 * 可见块末位标记重算：隐藏的控制面工具 part（finish_task 等）不产生可见块，
 * 若沿原始 parts 下标判 isLast，正文块会被判成「非末块」→ 流式 caret/思考态消失，
 * 页面在后台仍生成隐藏工具调用时看起来已经停住。
 */
function markLastVisibleBlock(blocks: ContentBlock[]): ContentBlock[] {
  const lastIndex = blocks.length - 1;
  blocks.forEach((block, index) => {
    if (block.type === "text" || block.type === "reasoning") {
      block.isLast = index === lastIndex;
    }
  });
  return blocks;
}

/**
 * 流式末尾是否仍在输出隐藏的控制面工具（finish_task 等）：
 * 消息区没有任何可见变化时需要给「仍在处理」指示，否则页面看起来已停住而后台其实在跑。
 */
export function hasTrailingControlPlaneActivity(
  parts: UIPart[] | undefined,
  isStreaming: boolean
): boolean {
  if (!isStreaming) return false;
  const list = Array.isArray(parts) ? parts : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const p = list[i];
    if (!p) continue;
    if (p.type === "step-start") continue;
    if (p.type === "tool-invocation" && p.toolInvocation?.toolName) {
      return CONTROL_PLANE_TOOLS.has(p.toolInvocation.toolName);
    }
    return false;
  }
  return false;
}

export interface BuildContentBlocksInput {
  /** msg.content 全文（无 parts 消息的兜底源） */
  rawContent: string;
  /** AI SDK parts 流（存在则优先按真实执行流构建） */
  parts?: UIPart[];
  /** 旧式 toolInvocations（无 parts 消息的兜底源） */
  toolInvocations?: ToolInvocationState[];
  /** 应用是否声明了 UiSpec 组件库（决定是否提取 ginkgo 围栏） */
  supportsUiSpec: boolean;
}

/**
 * 将一条消息解析为按真实执行顺序排列的内容块（文本/工具/思考）。
 * 纯数据变换：控制面工具过滤、ginkgo 围栏提取、分块合并、冗余去重、末位重算。
 */
export function buildContentBlocks({
  rawContent,
  parts,
  toolInvocations,
  supportsUiSpec,
}: BuildContentBlocksInput): ContentBlock[] {
  // 1. 若存在 AI SDK 的 parts 数组，按真实执行流构建交错分块
  if (Array.isArray(parts) && parts.length > 0) {
    const result: ContentBlock[] = [];
    let currentTools: ToolInvocationState[] = [];
    let currentToolsKey = "";

    const flushTools = () => {
      if (currentTools.length > 0) {
        result.push({
          type: "tools",
          id: currentToolsKey,
          tools: currentTools,
        });
        currentTools = [];
        currentToolsKey = "";
      }
    };

    parts.forEach((part, idx) => {
      if (part.type === "tool-invocation" && part.toolInvocation) {
        if (CONTROL_PLANE_TOOLS.has(part.toolInvocation.toolName)) {
          return;
        }
        if (currentTools.length === 0) {
          currentToolsKey = `tools-${result.length}-${part.toolInvocation.toolCallId || idx}`;
        }
        currentTools.push(part.toolInvocation);
      } else {
        flushTools();
        if (part.type === "text" && typeof part.text === "string") {
          const { textPart, uiSpecPart, isClosed } = supportsUiSpec
            ? extractUiSpec(part.text)
            : { textPart: part.text, uiSpecPart: "", isClosed: true };
          result.push({
            type: "text",
            id: `text-${idx}`,
            textPart,
            uiSpecPart,
            isClosed,
            isLast: idx === parts.length - 1,
          });
        } else if (part.type === "reasoning" && typeof part.reasoning === "string") {
          result.push({
            type: "reasoning",
            id: `reasoning-${idx}`,
            reasoning: part.reasoning,
            isLast: idx === parts.length - 1,
          });
        }
      }
    });
    flushTools();

    // ===== 消息内冗余去重与防御（纯函数）：避免单条回复渲染两套一模一样的报告与看板 =====
    return markLastVisibleBlock(dedupeContentBlocks(result));
  }

  // 2. 兜底回退：兼容无 parts 消息（历史会话或非流式消息）
  const { textPart, uiSpecPart, isClosed } = supportsUiSpec
    ? extractUiSpec(rawContent)
    : { textPart: rawContent, uiSpecPart: "", isClosed: true };
  const result: ContentBlock[] = [];
  const visibleTools = toolInvocations?.filter(
    (inv) => !CONTROL_PLANE_TOOLS.has(inv.toolName)
  );
  if (visibleTools && visibleTools.length > 0) {
    result.push({
      type: "tools",
      id: "fallback-tools",
      tools: visibleTools,
    });
  }
  if (textPart || uiSpecPart || !toolInvocations || toolInvocations.length === 0) {
    result.push({
      type: "text",
      id: "fallback-text",
      textPart,
      uiSpecPart,
      isClosed,
      isLast: true,
    });
  }
  return markLastVisibleBlock(result);
}

/**
 * 消息内冗余去重与防御（原地修改，调用方持有新构建的 blocks 数组）：
 * 1. 看板去重：多个 TextBlock 含 uiSpecPart 时仅保留最后一个（最新最全版本）；
 * 2. 长文报告去重：相邻 TextBlock 复读同一大标题且均为长文时，截断较早者的重复段。
 */
export function dedupeContentBlocks(blocks: ContentBlock[]): ContentBlock[] {
  // 1. 看板去重
  const uiSpecIndices: number[] = [];
  blocks.forEach((b, i) => {
    if (b.type === "text" && b.uiSpecPart) uiSpecIndices.push(i);
  });
  if (uiSpecIndices.length > 1) {
    for (let k = 0; k < uiSpecIndices.length - 1; k++) {
      (blocks[uiSpecIndices[k]] as TextBlock).uiSpecPart = "";
    }
  }

  // 2. 长文报告去重
  const textBlocks = blocks.filter((b): b is TextBlock => b.type === "text");
  if (textBlocks.length > 1) {
    const headerRe = /^#+\s+(.+)$/m;
    for (let i = 0; i < textBlocks.length - 1; i++) {
      const curr = textBlocks[i];
      const next = textBlocks[i + 1];
      const currHeaderMatch = curr.textPart.match(headerRe);
      const nextHeaderMatch = next.textPart.match(headerRe);

      if (
        currHeaderMatch &&
        nextHeaderMatch &&
        currHeaderMatch[1].trim() === nextHeaderMatch[1].trim() &&
        curr.textPart.length > 300 &&
        next.textPart.length > 300
      ) {
        const headerIndex = curr.textPart.indexOf(currHeaderMatch[0]);
        curr.textPart =
          headerIndex > 0 ? curr.textPart.slice(0, headerIndex).trim() : "";
      }
    }
  }

  return blocks;
}

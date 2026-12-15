import type { UIMessage } from "@ai-sdk/react";
import { GINKGO_DATA_PART_TYPE, type PlatformStreamPayload } from "@ginkgolab/app-sdk";

/**
 * 前端 AI SDK v5 契约层（批次 F-2/F-3）：**UIMessage ↔ 宿主视图模型**的唯一转换点。
 *
 * 为什么（W8 ②）：`@ai-sdk/react` v2 的消息模型是 UIMessage（parts 数组、
 * tool part 扁平化 `tool-<name>`、data part `data-<name>`），与宿主自绘 UI
 * 演化出的视图形状（content string + `tool-invocation` 包裹 part + annotations）
 * 是两套模型。把协议转换收敛在本文件后：
 *   - MessageList / ToolInvocationCard / contentBlocks 等 UI 组件零改动
 *     （继续消费 ViewModelMessage）；
 *   - 持久化（会话存档）统一写 v5 形状，读侧 normalize 兼容存量 v4 JSON
 *     （读旧写新，会话零丢失）；
 *   - 服务端 F2-2 契约（data-ginkgo data part 承载平台载荷）在此转回宿主
 *     annotations 语义（extractFinops/Fallback/HumanInput 提取器不动）。
 *
 * 服务端契约对照（packages/ginkgo-llm/src/streamWriter.ts）：
 *   - 平台载荷统一为 `{ type: GINKGO_DATA_PART_TYPE, data: payload }` 持久 part；
 *   - keep_alive 为 transient 分块（不落消息 parts，onData 即弃）。
 */

export type { PlatformStreamPayload };

/** 宿主聊天消息（AI SDK v5 UIMessage，data parts 泛型绑定平台契约） */
export type PlatformChatMessage = UIMessage<unknown, { ginkgo: PlatformStreamPayload }>;

// ---------- 宿主视图模型（v4 Message 形状演化，UI 组件消费面） ----------

/** 视图层工具调用（v1 ToolInvocationState 形状，contentBlocks/UI 消费） */
export interface ViewModelToolInvocation {
  state: "call" | "result" | "partial-call";
  toolCallId: string;
  toolName: string;
  args?: Record<string, unknown>;
  result?: unknown;
}

/** 视图层消息 part（v1 包裹形态） */
export interface ViewModelPart {
  type: string;
  text?: string;
  reasoning?: string;
  toolInvocation?: ViewModelToolInvocation;
  [key: string]: unknown;
}

/** 视图层消息附件（v1 experimental_attachments 形状） */
export interface ViewModelAttachment {
  name?: string;
  contentType?: string;
  url: string;
}

/** 宿主视图模型消息：MessageList/ChatDashboard 等组件消费的唯一形状 */
export interface ViewModelMessage {
  id: string;
  role: string;
  content: string;
  parts?: ViewModelPart[];
  /** 平台载荷（data-ginkgo part 转回 annotations 语义，提取器零改动） */
  annotations?: unknown[];
  /** 用户附件引用（file part / 存量 experimental_attachments 转换） */
  experimental_attachments?: ViewModelAttachment[];
  createdAt?: Date;
  [key: string]: unknown;
}

// ---------- v5 UIMessage → 视图模型 ----------

/** 从 v5 part.type 提取工具名（`tool-<name>` / dynamic-tool 的 toolName 字段） */
function toolNameOfPart(part: Record<string, unknown>): string {
  if (typeof part.toolName === "string" && part.toolName.length > 0) {
    return part.toolName;
  }
  const type = typeof part.type === "string" ? part.type : "";
  return type.startsWith("tool-") ? type.slice("tool-".length) : "tool";
}

/** v5 工具 part 状态 → 视图状态 */
function viewModelToolState(state: unknown): ViewModelToolInvocation["state"] {
  switch (state) {
    case "input-streaming":
      return "partial-call";
    case "input-available":
      return "call";
    case "output-available":
    case "output-error":
      return "result";
    default:
      return "call";
  }
}

/**
 * v5 UIMessage → 宿主视图模型。
 * text parts 拼接为 content；tool parts 包裹为 tool-invocation；
 * data-ginkgo parts 转回 annotations；file parts 转 experimental_attachments。
 */
export function toViewModelMessage(message: PlatformChatMessage): ViewModelMessage {
  const parts = (Array.isArray(message.parts) ? message.parts : []) as Array<
    Record<string, unknown>
  >;
  const viewParts: ViewModelPart[] = [];
  const annotations: unknown[] = [];
  const attachments: ViewModelAttachment[] = [];
  let text = "";

  for (const part of parts) {
    const type = typeof part.type === "string" ? part.type : "";
    if (type === "text") {
      const delta = typeof part.text === "string" ? part.text : "";
      text += delta;
      // 文本段并入 content（标题/复制/模式匹配等消费面），但必须同时进 viewParts：
      // MessageList 在 parts 非空时「只按 parts 组装块、忽略 content」——漏放会导致
      // 带思考/工具的消息正文整段消失（思考完就中断的表象）。空文本 part 不入视图
      // （流式首帧空 text 会多渲染一个停顿 caret）
      if (delta.length > 0) viewParts.push({ type: "text", text: delta });
      continue;
    }
    if (type === "reasoning") {
      // v5 正文在 text；旧数据可能只有 reasoning 字段（空串视为缺失，优先非空）
      const text =
        typeof part.text === "string" && part.text.length > 0
          ? part.text
          : typeof part.reasoning === "string"
            ? part.reasoning
            : typeof part.text === "string"
              ? part.text
              : "";
      viewParts.push({ type: "reasoning", reasoning: text });
      continue;
    }
    if (type === "file") {
      attachments.push({
        name: typeof part.filename === "string" ? part.filename : undefined,
        contentType: typeof part.mediaType === "string" ? part.mediaType : undefined,
        url: typeof part.url === "string" ? part.url : "",
      });
      continue;
    }
    if (type === GINKGO_DATA_PART_TYPE) {
      annotations.push(part.data);
      continue;
    }
    if (type === "tool-invocation") {
      // 兼容：v5 不会有此形态，存量归一化前的防御透传
      viewParts.push(part as ViewModelPart);
      continue;
    }
    if (type.startsWith("tool-") || type === "dynamic-tool") {
      // v5 工具失败（state=output-error）没有 output、错误在 errorText——映射成
      // 失败形状供 isToolFailureLike 判定并展示原因，否则失败卡片显示为「已完成/空结果」
      const result =
        part.state === "output-error"
          ? { error: typeof part.errorText === "string" ? part.errorText : "工具执行失败" }
          : part.output ?? undefined;
      viewParts.push({
        type: "tool-invocation",
        toolInvocation: {
          state: viewModelToolState(part.state),
          toolCallId: typeof part.toolCallId === "string" ? part.toolCallId : "",
          toolName: toolNameOfPart(part),
          args: (part.input ?? undefined) as Record<string, unknown> | undefined,
          result,
        },
      });
      continue;
    }
    // 其余 part（source/step-start 等）不进入视图
  }

  const viewModel: ViewModelMessage = {
    id: message.id,
    role: message.role,
    content: text,
  };
  if (viewParts.length > 0) viewModel.parts = viewParts;
  if (annotations.length > 0) viewModel.annotations = annotations;
  if (attachments.length > 0) viewModel.experimental_attachments = attachments;
  if (message.metadata !== undefined) viewModel.metadata = message.metadata;
  return viewModel;
}

// ---------- 存量 v4 消息 JSON → v5 UIMessage（读旧写新） ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 存量 v4 Message JSON → v5 UIMessage 归一化：
 *   - content string → text part
 *   - 顶层 toolInvocations / parts 内 tool-invocation 包裹 → `tool-<name>` part
 *     （state 映射 partial-call→input-streaming、call→input-available、
 *      result→output-available；args→input、result→output）
 *   - experimental_attachments → file parts
 *   - annotations → data-ginkgo parts（平台载荷语义闭环）
 * 已经是 v5 形状的消息原样返回（幂等，可重复调用）。
 */
/** 工具 part 的完整度排序：数值越大越完整（决定重复 toolCallId 保留哪份） */
function toolPartRank(part: Record<string, unknown>): number {
  const state = typeof part.state === "string" ? part.state : "";
  if (state === "output-available") {
    return part.output !== undefined ? 4 : 3;
  }
  if (state === "output-error") return 2;
  if (state === "input-available") return 1;
  return 0;
}

function toolPartKey(part: Record<string, unknown>): string | null {
  const toolCallId = typeof part.toolCallId === "string" ? part.toolCallId : "";
  if (!toolCallId) return null;
  const name =
    typeof part.toolName === "string" && part.toolName.length > 0
      ? part.toolName
      : typeof part.type === "string"
        ? part.type
        : "tool";
  return `${name}|${toolCallId}`;
}

function isToolPartShape(part: Record<string, unknown>): boolean {
  const type = typeof part.type === "string" ? part.type : "";
  return type.startsWith("tool-") || type === "dynamic-tool";
}

/**
 * canonical parts 修复（幂等，快慢路径共用）：
 *   1. reasoning part 正文统一到 v5 `text` 字段（旧数据是 `reasoning` 字段）；
 *   2. 同 (toolName, toolCallId) 的工具 part 去重：保留最完整的一份，位置沿用首次出现。
 */
function canonicalizeParts(parts: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const fixed = parts.map((part) => {
    if (part.type !== "reasoning") return part;
    const text =
      typeof part.text === "string" && part.text.length > 0
        ? part.text
        : typeof part.reasoning === "string"
          ? part.reasoning
          : "";
    if (typeof part.text === "string" && part.text === text && !("reasoning" in part)) {
      return part;
    }
    const { reasoning: _legacyReasoning, ...rest } = part;
    void _legacyReasoning;
    return { ...rest, type: "reasoning", text };
  });

  const bestByKey = new Map<string, Record<string, unknown>>();
  for (const part of fixed) {
    if (!isToolPartShape(part)) continue;
    const key = toolPartKey(part);
    if (!key) continue;
    const prev = bestByKey.get(key);
    // 完整度高的胜出；同等级后者胜出（后写入的通常是更新状态）
    if (!prev || toolPartRank(part) >= toolPartRank(prev)) {
      bestByKey.set(key, part);
    }
  }

  const seen = new Set<string>();
  const out: Array<Record<string, unknown>> = [];
  for (const part of fixed) {
    if (isToolPartShape(part)) {
      const key = toolPartKey(part);
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(bestByKey.get(key) ?? part);
        continue;
      }
    }
    out.push(part);
  }
  return out;
}

export function normalizeLegacyMessage(raw: unknown): PlatformChatMessage {
  if (!isRecord(raw)) {
    return { id: `legacy-${Math.random().toString(36).slice(2)}`, role: "assistant", parts: [] };
  }
  const id = typeof raw.id === "string" && raw.id ? raw.id : `legacy-${Math.random().toString(36).slice(2)}`;
  const role = raw.role === "user" || raw.role === "system" ? raw.role : "assistant";

  const rawParts = Array.isArray(raw.parts) ? raw.parts : [];
  const annotations = Array.isArray(raw.annotations) ? raw.annotations : [];
  const attachments = Array.isArray(raw.experimental_attachments) ? raw.experimental_attachments : [];
  const topInvocations = Array.isArray(raw.toolInvocations) ? raw.toolInvocations : [];
  const hasContentString = typeof raw.content === "string" && raw.content.length > 0;

  const parts: Array<Record<string, unknown>> = [];
  const seenToolIds = new Set<string>();

  // 1) parts 保序：v4 包裹 / v5 扁平工具 part 统一为 v5 形状；其余 v5 part 原样保留
  for (const part of rawParts) {
    if (!isRecord(part)) continue; // 坏档防御：非对象 part 丢弃而非整条拒载
    const type = typeof part.type === "string" ? part.type : "";
    if (type === "tool-invocation" && isRecord(part.toolInvocation)) {
      const toolCallId =
        typeof part.toolInvocation.toolCallId === "string" ? part.toolInvocation.toolCallId : "";
      if (toolCallId) seenToolIds.add(toolCallId);
      pushLegacyToolInvocation(parts, part.toolInvocation);
      continue;
    }
    if (type.startsWith("tool-") || type === "dynamic-tool") {
      const toolCallId = typeof part.toolCallId === "string" ? part.toolCallId : "";
      if (toolCallId) seenToolIds.add(toolCallId);
      parts.push(part);
      continue;
    }
    parts.push(part);
  }

  // 2) 顶层 toolInvocations（更早形态）：只补 parts 未出现的 id（parts 保序）
  for (const inv of topInvocations) {
    if (!isRecord(inv)) continue;
    const toolCallId = typeof inv.toolCallId === "string" ? inv.toolCallId : "";
    if (toolCallId && seenToolIds.has(toolCallId)) continue;
    if (toolCallId) seenToolIds.add(toolCallId);
    pushLegacyToolInvocation(parts, inv);
  }

  // 3) content fallback：无 parts 时（纯 v4 content）或 parts 无 text 时补 text part
  const hasTextPart = parts.some(
    (part) => part.type === "text" && typeof part.text === "string" && part.text.length > 0
  );
  if (hasContentString && !hasTextPart) {
    parts.unshift({ type: "text", text: raw.content });
  }

  // 4) annotations → data-ginkgo parts
  for (const payload of annotations) {
    parts.push({ type: GINKGO_DATA_PART_TYPE, data: payload });
  }

  // 5) experimental_attachments → file parts
  for (const att of attachments) {
    if (!isRecord(att)) continue;
    if (typeof att.url !== "string") continue;
    parts.push({
      type: "file",
      url: att.url,
      mediaType: typeof att.contentType === "string" ? att.contentType : "application/octet-stream",
      ...(typeof att.name === "string" ? { filename: att.name } : {}),
    });
  }

  // 6) canonical repair（reasoning 字段归一 + 工具 part 去重；对纯 v5 形状同样幂等生效）
  const canonical = canonicalizeParts(parts);
  return {
    id,
    role,
    parts: canonical as PlatformChatMessage["parts"],
    ...(raw.metadata !== undefined ? { metadata: raw.metadata } : {}),
  };
}


function pushLegacyToolInvocation(
  parts: Array<Record<string, unknown>>,
  inv: Record<string, unknown>
): void {
  const state = inv.state;
  const toolName = typeof inv.toolName === "string" ? inv.toolName : "tool";
  const toolCallId = typeof inv.toolCallId === "string" ? inv.toolCallId : "";
  const input = inv.args ?? inv.input ?? undefined;
  const hasResult = "result" in inv || "output" in inv;
  const output = inv.output ?? inv.result;
  let v5State: string;
  if (state === "partial-call") v5State = "input-streaming";
  else if (state === "call" || !hasResult) v5State = "input-available";
  else v5State = "output-available";
  parts.push({
    type: `tool-${toolName}`,
    toolCallId,
    toolName,
    state: v5State,
    ...(input !== undefined ? { input } : {}),
    ...(v5State === "output-available" ? { output } : {}),
  });
}

// ---------- 视图辅助（宿主各处复用） ----------

/** 消息正文（text parts 拼接；视图/原始两态都安全） */
export function messageText(message: { content?: unknown; parts?: unknown }): string {
  if (typeof message.content === "string") return message.content;
  const parts = Array.isArray(message.parts) ? message.parts : [];
  let text = "";
  for (const part of parts) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      text += part.text;
    }
  }
  return text;
}

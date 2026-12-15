/**
 * 会话历史工具调用净化（provider 边界的韧性层）。
 *
 * 问题：客户端发送的 UI 消息里，工具调用可能因上一轮任务被中止而停留在
 * state:"call"（无结果悬空）——看门狗超时、服务重启、用户手动停止都会造成。
 * 悬空调用无法转成 provider 消息（AI SDK 抛 "ToolInvocation must have a result"），
 * 且历史每次请求都重发——**一条悬空调用把整条会话永久锁死**。
 *
 * 处置：在本边界统一净化——悬空调用合成「已中止」失败结果，会话自愈可续。
 * 幂等：已净化/已结果的消息原样返回。
 */

type AnyRecord = Record<string, unknown>;

/** 悬空调用的合成结果：语义明确告知模型该调用未完成，可重试或绕行 */
const ABORTED_RESULT = {
  success: false,
  aborted: true,
  error: "上一轮任务在工具执行期间被中止（超时/服务重启/手动停止），该调用未完成",
};

export function isRecord(v: unknown): v is AnyRecord {
  return v !== null && typeof v === "object";
}

/** 单个工具调用：非 result 状态 → 合成已中止结果（args 兜底防 partial-call 无 args 转换失败） */
function fixInvocation(t: AnyRecord): AnyRecord {
  if (t.state === "result") return t;
  return {
    ...t,
    state: "result",
    ...(isRecord(t.args) ? {} : { args: {} }),
    result: ABORTED_RESULT,
  };
}

/** parts 数组：修复悬空工具调用——v1 包裹形态（tool-invocation + toolInvocation）与
 * v5 扁平形态（type:"tool-<name>"，state 非 output-*，input/output）双感知 */
function fixParts(parts: unknown): unknown {
  if (!Array.isArray(parts)) return parts;
  let changed = false;
  const next = parts.map((p) => {
    if (isRecord(p) && p.type === "tool-invocation" && isRecord(p.toolInvocation)) {
      const fixed = fixInvocation(p.toolInvocation);
      if (fixed !== p.toolInvocation) {
        changed = true;
        return { ...p, toolInvocation: fixed };
      }
      return p;
    }
    // reasoning part 必须是 v5 形状（text 字段）：老数据只有 reasoning 字段时
    // convertToModelMessages 产出无 text 的 reasoning part，整条历史被 v5 校验拒绝
    if (isRecord(p) && p.type === "reasoning" && typeof p.text !== "string") {
      const legacy = typeof p.reasoning === "string" ? p.reasoning : "";
      changed = true;
      return { ...p, text: legacy };
    }
    // v5 扁平工具 part：非终态（input-streaming / input-available）→ 合成已中止结果，
    // 否则 convertToModelMessages 拒绝历史转换（provider 边界）
    if (
      isRecord(p) &&
      typeof p.type === "string" &&
      (p.type.startsWith("tool-") || p.type === "dynamic-tool") &&
      p.type !== "tool-invocation" &&
      p.state !== "output-available" &&
      p.state !== "output-error"
    ) {
      changed = true;
      return {
        ...p,
        state: "output-available",
        ...(isRecord(p.input) ? {} : { input: {} }),
        output: ABORTED_RESULT,
      };
    }
    return p;
  });
  return changed ? next : parts;
}

/**
 * 净化 UI 消息数组：assistant 消息里所有非 result 状态的工具调用
 * （顶层 toolInvocations 与 parts 双挂载）合成已中止结果。
 * 非 assistant 消息与合法历史原样返回（引用不变，零重排）。
 * 泛型透传：输入 unknown[] 输出 unknown[]，调用方类型不劣化。
 */
export function sanitizeUiMessages<T>(messages: T): T {
  if (!Array.isArray(messages)) return messages;
  return (messages.map((m) => {
    if (!isRecord(m) || m.role !== "assistant") return m;
    let next: AnyRecord | undefined;

    const tis = m.toolInvocations;
    if (Array.isArray(tis) && tis.some((t) => isRecord(t) && t.state !== "result")) {
      next = {
        ...m,
        toolInvocations: tis.map((t) => (isRecord(t) ? fixInvocation(t) : t)),
      };
    }
    if (Array.isArray(m.parts)) {
      const parts = fixParts(m.parts);
      if (parts !== m.parts) {
        next = { ...(next ?? m), parts };
      }
    }
    return next ?? m;
  }) as unknown) as T;
}

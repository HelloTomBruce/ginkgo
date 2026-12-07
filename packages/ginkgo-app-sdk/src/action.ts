/**
 * 渲染动作协议（平台级）：宿主与工作台插槽统一接收的动作形状。
 *
 * 上游 `@openuidev/lang-core` 的 `ActionEvent` 本就是结构化事件
 * （`{ type, params, humanFriendlyMessage, formState?, formName? }`），
 * 组件的 `useTriggerAction()` 也支持第三参携带 `{ type }`。
 * 因此平台**不发明第二套动作协议**：这里只做窄化投影——保留「要发什么话」、
 * 「这是什么动作」与「结构化载荷」。`params` 原样随本轮请求下发给应用
 * （不参与平台模式判定，见 `readActionParams` 的体积/形状约束）。
 *
 * 语义边界（唯一）：
 * - `type` 命中 {@link CONFIRM_ACTION_TYPES} ⇒ 本轮由"用户确认"发起：
 *   宿主把会话档位切到 Build，并以确认语义构造本轮请求；
 * - 其他任何 `type`（含模型经 DSL 给通用按钮传入的自定义值）⇒ 普通消息，无副作用。
 *
 * 刻意不做 `ginkgo.*` 前缀通配：模型可以通过 DSL 给 `ActionButton` 传 `action`，
 * 前缀通配会留下"内容自造动作类型触发模式迁移"的口子。
 */

/** 渲染动作（宿主/插槽统一形状；与 `UiSpecRenderer` 的出口结构一致） */
export interface RendererAction {
  /** 作为用户消息发送的文本 */
  prompt: string;
  /** 动作类型；仅保留命名空间下的取值会被平台解释 */
  type?: string;
  /**
   * 结构化载荷（如澄清答复、方法 id）：随本轮请求下发给应用，
   * 不参与平台模式判定、不持久化。宿主做体积与形状校验。
   */
  params?: Record<string, unknown>;
}

/** 规划确认卡「按此思路开始分析」的动作类型 */
export const PLAN_CONFIRM_ACTION_TYPE = "ginkgo.confirm-plan";
/** 模式提权审批「批准并开始构建」的动作类型 */
export const APPROVE_BUILD_ACTION_TYPE = "ginkgo.approve-build";

/**
 * 确认类动作白名单：命中即「切 Build + 本轮承接已确认方案」。
 * 组件与宿主一律引用上面的常量，禁止各写字面量（漂移会导致确认不切模式）。
 */
export const CONFIRM_ACTION_TYPES = [
  PLAN_CONFIRM_ACTION_TYPE,
  APPROVE_BUILD_ACTION_TYPE,
] as const;

export type ConfirmActionType = (typeof CONFIRM_ACTION_TYPES)[number];

/** 动作类型长度上限：防御异常/超长输入（类型只做精确比较，无需任意长） */
const ACTION_TYPE_MAX_LENGTH = 120;

/** 是否为确认类动作（命中白名单才具备"切 Build + 承接方案"语义） */
export function isConfirmAction(
  action: RendererAction | null | undefined
): action is RendererAction & { type: ConfirmActionType } {
  return (
    typeof action?.type === "string" &&
    (CONFIRM_ACTION_TYPES as readonly string[]).includes(action.type)
  );
}

function readType(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > ACTION_TYPE_MAX_LENGTH) return undefined;
  return trimmed;
}

/** 动作载荷上限（序列化字节）：超过则丢弃并告警，不阻断本轮 */
export const ACTION_PAYLOAD_MAX_BYTES = 32 * 1024;

/** 读取结构化载荷：仅接受普通对象；体积超限/非对象一律丢弃 */
export function readActionParams(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  try {
    const serialized = JSON.stringify(raw);
    if (serialized === undefined) return undefined;
    // TextEncoder 而非 Buffer：本模块同样在浏览器侧被引用
    if (new TextEncoder().encode(serialized).length > ACTION_PAYLOAD_MAX_BYTES) return undefined;
  } catch {
    return undefined;
  }
  return raw as Record<string, unknown>;
}

function readPrompt(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const ev = raw as {
      prompt?: unknown;
      humanFriendlyMessage?: unknown;
      userMessage?: unknown;
    };
    for (const candidate of [ev.prompt, ev.humanFriendlyMessage, ev.userMessage]) {
      if (typeof candidate === "string" && candidate.length > 0) return candidate;
    }
  }
  return "";
}

/**
 * 归一化任意渲染出口 → {@link RendererAction}。
 * 接受：裸字符串（历史通道）/ 上游 `ActionEvent` / 已是 `RendererAction` 的形状。
 * 无可读文案时返回空 `prompt`，由宿主决定忽略（不会把 JSON 塞给模型）。
 */
export function normalizeRendererAction(input: unknown): RendererAction {
  if (typeof input === "string") return { prompt: input };
  const prompt = readPrompt(input);
  const type = readType((input as { type?: unknown } | null)?.type);
  const params = readActionParams((input as { params?: unknown } | null)?.params);
  return {
    prompt,
    ...(type ? { type } : {}),
    ...(params ? { params } : {}),
  };
}

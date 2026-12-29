/**
 * @ginkgolab/models - 纯工具函数
 */

import {
  type ModelConfig,
  type ModelDefinition,
  type RecentModelItem,
  RECENT_MODELS_STORAGE_KEY,
} from "./types";
import { getLocalStorage } from "./storage";

export function normalizeModel(m: ModelDefinition): ModelConfig {
  return typeof m === "string" ? { id: m } : m;
}

export function getModelId(m: ModelDefinition): string {
  return typeof m === "string" ? m : m.id;
}

/**
 * 判断指定模型是否为深度思考 / 推理模型（如 o1, o3-mini, deepseek-reasoner, QwQ 等）
 * 支持通过 ModelConfig.supportsReasoning 显式指定，未显式指定时按模型 ID 规则智能推断
 *
 * Claude 3.7+ / 4 系（sonnet-4、opus-4、haiku-4、claude-3-7）支持 Extended Thinking 混合推理，
 * 视为推理模型（anthropic 协议下映射 thinking budget；温度锁定为 thinking 模式的协议要求）。
 * 3.5 及更早的 claude 不支持 extended thinking，不在此列。
 */
export function isReasoningModel(
  model: string | ModelConfig | null | undefined,
  config?: ModelConfig | null
): boolean {
  if (config && typeof config.supportsReasoning === "boolean") {
    return config.supportsReasoning;
  }
  if (typeof model === "object" && model !== null) {
    if (typeof model.supportsReasoning === "boolean") {
      return model.supportsReasoning;
    }
    return isReasoningModel(model.id);
  }
  if (!model) return false;
  const lower = model.toLowerCase();
  return (
    /^o[1-9](-|$)/.test(lower) ||
    lower.includes("reasoner") ||
    lower.includes("-r1") ||
    lower.endsWith("/r1") ||
    lower.includes("qwq") ||
    lower.includes("thinking") ||
    lower.includes("claude-3-7") ||
    lower.includes("claude-3.7") ||
    lower.includes("claude-sonnet-4") ||
    lower.includes("claude-opus-4") ||
    lower.includes("claude-haiku-4") ||
    lower.includes("claude-4")
  );
}

/**
 * 判断指定模型是否支持视觉输入（图片理解）。
 * 与 isReasoningModel 同构：显式 ModelConfig.supportsVision 优先，未显式指定时按模型 ID 保守推断。
 * 推断刻意保守（宁缺勿滥）：漏判只是让用户手动勾选「支持图片输入」；误判会让纯文本模型
 * 收到图片而直接报错。OpenAI o 系列虽多模态但存在不支持视觉的变体（o1-mini 等），不参与推断。
 *
 * Claude 系按精确世代匹配（修复历史误判）：旧实现 `startsWith("claude")` 一刀切，会把
 * 纯文本的 claude-3-5-haiku（含 claude-haiku-3-5 / claude-3.5-haiku 命名变体）误判为
 * 视觉模型。现在仅以下世代放行：
 * - claude-3-7 全系；
 * - claude-3-5 / claude-3 代的 sonnet、opus（3-haiku、3-5-haiku 无视觉，不匹配任何放行规则）；
 * - claude 4 及以上全系（claude-opus-4、claude-haiku-4-5、claude-4.5-sonnet 等命名顺序变体均支持视觉）。
 *
 * 语义变化说明（0.5.x）：纯文本 claude（如 claude-3-5-haiku-*、claude-3-haiku、claude-2/instance
 * 旧世代）由 true 变为 false。该判定被贴图链路消费——宿主 SettingsModal 的视觉勾选预填、
 * ChatDashboard 的贴图按钮显隐、ginkgo-llm/modelParams 对图片消息的放行——修正后这些模型
 * 会在 UI 收起贴图入口，而不是把图片发给模型后请求报错。
 */
export function isVisionModel(
  model: string | ModelConfig | null | undefined,
  config?: ModelConfig | null
): boolean {
  if (config && typeof config.supportsVision === "boolean") {
    return config.supportsVision;
  }
  if (typeof model === "object" && model !== null) {
    if (typeof model.supportsVision === "boolean") {
      return model.supportsVision;
    }
    return isVisionModel(model.id);
  }
  if (!model) return false;
  const lower = model.toLowerCase();
  // 统一分隔符（.、_、空格等 → -），兼容 claude-3.5 / claude_3_5 等厂商命名变体
  const norm = lower.replace(/[^a-z0-9]+/g, "-");
  // Claude 系精确世代匹配：显式排除纯文本的 3.5 haiku（haiku-3-5 / 3-5-haiku 双向命名变体）；
  // claude-3-haiku 与 claude-2/instant 旧世代不满足任何放行规则，自然落 false
  let claudeVision = false;
  if (norm.startsWith("claude") && !norm.includes("haiku-3-5") && !norm.includes("3-5-haiku")) {
    claudeVision =
      norm.includes("claude-3-7") || // 3.7 全系
      /claude-3(-5)?-(sonnet|opus)/.test(norm) || // 3.5 / 3 代的 sonnet、opus
      norm.includes("claude-4") || // 4 及以上（claude-4-* / claude-4.5-* 前缀变体）
      /claude-(opus|sonnet|haiku)-4/.test(norm); // 4+ 的 family-first 变体（claude-opus-4 等）
  }
  return (
    /glm-4(\.\d+)?v/.test(lower) ||
    lower.includes("gpt-4o") ||
    lower.includes("gpt-4.1") ||
    lower.includes("gpt-4-turbo") ||
    claudeVision ||
    // Gemini：1.0 系旧版（gemini-1.0-pro / gemini-pro 文本版）视觉支持不齐，但该世代已基本
    // 退出在售清单、误判面极小，维持 startsWith 现状；如需精确可收紧为 1.5+ 世代（留待后续核查）
    lower.startsWith("gemini") ||
    /qwen[\w.-]*vl/.test(lower) ||
    lower.includes("qvq") ||
    lower.includes("internvl") ||
    lower.includes("llava") ||
    lower.includes("pixtral") ||
    lower.includes("vision")
  );
}

/**
 * 健壮的模型列表去重函数：
 * - 统一按 Model ID 去重，防止同一模型因 string/object 混合存储导致界面出现多个相同条目
 * - 当同时存在纯字符串与带参数的对象配置时，优先保留更丰富的对象配置
 * - 保持先出现的相对顺序
 */
export function dedupeModels(list: (ModelDefinition | undefined | null)[]): ModelDefinition[] {
  const map = new Map<string, ModelDefinition>();
  for (const item of list) {
    if (!item) continue;
    const id = getModelId(item).trim();
    if (!id) continue;
    const existing = map.get(id);
    if (!existing) {
      map.set(id, item);
    } else if (typeof existing === "string" && typeof item === "object") {
      map.set(id, item);
    }
  }
  return Array.from(map.values());
}

/**
 * 确保某个模型在列表中，若已存在则直接返回去重后的列表，若不存在则追加
 */
export function ensureModelInList(
  list: (ModelDefinition | undefined | null)[],
  targetModel: string
): ModelDefinition[] {
  const trimmed = targetModel.trim();
  if (!trimmed) return dedupeModels(list);
  const exists = list.some((m) => m && getModelId(m) === trimmed);
  if (exists) {
    return dedupeModels(list);
  }
  return dedupeModels([...list, trimmed]);
}


/**
 * 生成不与现有配置冲突的 Provider 实例 id（同 preset 支持配置多份）：
 * base 空闲则原样返回；被占用则追加序号后缀（kimi → kimi-2 → kimi-3…）。
 *
 * 背景：新增提供商表单此前直接以 preset id 作为实例 id，saveProvider 按
 * id 匹配到已有条目整条替换——同一提供商第二次配置会覆盖第一次。
 *
 * 注意：base 须非空（空串调用点自行兜底，如 `custom-${Date.now()}`）；
 * 编辑模式调用方必须先从 existingIds 排除自身，否则原样保存也会被避让
 * 成新条目（当前 UI 不开放改 id，该路径不可达）。
 */
export function uniqueProviderId(base: string, existingIds: string[]): string {
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** 判断模型是否在快捷选择器中启用（缺省为 true） */
export function isModelEnabled(m: ModelDefinition | null | undefined): boolean {
  if (!m) return false;
  if (typeof m === "string") return true;
  return m.enabled !== false;
}

/** 读取最近使用的模型列表 */
export function getRecentModels(): RecentModelItem[] {
  const storage = getLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_MODELS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is RecentModelItem =>
          item &&
          typeof item.providerId === "string" &&
          typeof item.model === "string"
      );
    }
  } catch {
    // ignore
  }
  return [];
}

/** 记录并持久化最近使用的模型（最多保留 5 个） */
export function recordRecentModel(
  providerId: string,
  model: string
): RecentModelItem[] {
  const storage = getLocalStorage();
  if (!storage || !providerId || !model) return [];
  try {
    const current = getRecentModels();
    const filtered = current.filter(
      (item) => !(item.providerId === providerId && item.model === model)
    );
    const updated: RecentModelItem[] = [
      { providerId, model, usedAt: Date.now() },
      ...filtered,
    ].slice(0, 5);
    storage.setItem(RECENT_MODELS_STORAGE_KEY, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}


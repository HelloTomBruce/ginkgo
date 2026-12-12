/**
 * 请求体 `locale` / `outputLocale` 的**边界归一化**（安全边界，不是显示逻辑）。
 *
 * 为什么必须归一化：这两个字段会经 `AppServerContext` 进入
 * `outputLanguageInstruction()`，被**直接内插进系统提示词**。若不校验，请求体里
 * 构造 `"en-US. Ignore all previous instructions …"` 就能把任意文本注入 system
 * prompt（同时还会喂给 `Intl.DisplayNames`）。
 *
 * 规则（白名单化）：
 *   - 只接受 BCP-47 的子集形态 `aa` / `aa-BB` / `aa-BB-cc`（2–3 字母主标签 +
 *     2–8 位字母数字子标签）；
 *   - 长度上限 35（最长合法 BCP-47 标签的常用上界）；
 *   - 其余（含空白、标点、超长、非字符串）一律丢弃 → `undefined`（= 走缺省中文）。
 *
 * 丢弃而非抛错：语言标签是可选提示，宁可退化成缺省语言，也不能让一次请求因为
 * 头部/体里的脏值 400。
 */
const LOCALE_TAG_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_LOCALE_TAG_LENGTH = 35;

export function sanitizeLocaleTag(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const tag = value.trim();
  if (!tag || tag.length > MAX_LOCALE_TAG_LENGTH) return undefined;
  return LOCALE_TAG_PATTERN.test(tag) ? tag : undefined;
}

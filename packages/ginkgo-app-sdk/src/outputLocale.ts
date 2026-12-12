import type { AppServerContext } from "./types";

/**
 * AI 输出语言解析（docs/i18n-plan.md §5 第三条轴）。
 *
 * 界面语言（locale）与 AI 输出语言（outputLocale）解耦：
 * - outputLocale 携带时优先（设置中心独立开关 ginkgo_output_locale）；
 * - 否则跟随界面语言；
 * - 都未携带时按 "zh-CN"（保持应用既有中文提示词行为零变化）。
 */
export function resolveOutputLocale(
  ctx: Pick<AppServerContext, "locale" | "outputLocale">
): string {
  return ctx.outputLocale ?? ctx.locale ?? "zh-CN";
}

/** 常见语言标签 → 英文语言名（写进系统提示词，给模型看，用英文最稳） */
const LANGUAGE_NAMES: Record<string, string> = {
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  "en-US": "English",
  "en-GB": "English",
  "ja-JP": "Japanese",
  "ko-KR": "Korean",
  "fr-FR": "French",
  "de-DE": "German",
  "es-ES": "Spanish",
};

function languageName(locale: string): string {
  if (LANGUAGE_NAMES[locale]) return LANGUAGE_NAMES[locale];
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    return names.of(locale) ?? locale;
  } catch {
    return locale;
  }
}

/**
 * 输出语言指令段：应用把它追加到系统提示词末尾。
 *
 * 中文（含缺省）返回空串——应用既有中文 prompt 已是中文指令，无需追加，
 * 行为与接入前逐字节一致；非中文时返回一段明确的输出语言约束。
 */
export function outputLanguageInstruction(
  ctx: Pick<AppServerContext, "locale" | "outputLocale">
): string {
  const locale = resolveOutputLocale(ctx);
  if (locale.toLowerCase().startsWith("zh")) return "";
  return `

## Output language
The user's interface language is ${locale}. ALL natural-language content you produce in this turn — analysis, summaries, reports, card copy, questions and confirmations — MUST be written in ${languageName(locale)}. Code, identifiers, file paths, DSL/JSON/ fenced spec blocks, and tool arguments stay as-is and are NOT translated.`;
}

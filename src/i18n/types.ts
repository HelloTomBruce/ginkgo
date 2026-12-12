/**
 * 国际化基础类型（L4 宿主自持，零应用领域语义）。
 *
 * 设计定稿见 docs/i18n-plan.md：自持词条层，不引入 i18n 框架、不做 URL 语言段、
 * 不用 React Context——语言状态是模块级单例（插件 IIFE 无法访问宿主 Context，
 * 单例是宿主与插件唯一共同可达的形态）。
 */

/** 支持的界面语言（词条表键集一致，缺键由 tsc 拦截） */
export type LocaleCode = "zh-CN" | "en-US";

/** 语言清单（顺序即选择器展示顺序） */
export const SUPPORTED_LOCALES: readonly LocaleCode[] = ["zh-CN", "en-US"] as const;

/**
 * 语言自称：语言名称**不翻译**，一律用本族书写（简体中文 / English）。
 * 因此不进词条表——它是语言的身份，不是界面文案。
 */
export const LOCALE_LABELS: Record<LocaleCode, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
};

/** 词条插值变量：仅支持 `{name}` 简单替换（不做 ICU，见方案 §3.2） */
export type MessageVars = Record<string, string | number>;

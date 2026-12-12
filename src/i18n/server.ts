import { zh, type MessageKey, type Messages } from "./zh-CN";
import { en } from "./en-US";
import { SUPPORTED_LOCALES, type LocaleCode, type MessageVars } from "./types";

/**
 * 服务端词条解析（无 React、无模块单例、无存储副作用）。
 *
 * 背景：`t()` 读的是浏览器侧的模块级单例；服务端处理一个请求时没有「当前
 * 界面语言」这种东西——语言必须随请求传入（docs/i18n-plan.md §6 P2）。
 * 因此服务端一律用本函数显式传 locale，避免被上一个请求的状态污染。
 *
 * 未知/缺省语言回落中文（服务端错误消息的兜底与既有中文行为一致）。
 */
const SERVER_DICTS: Record<LocaleCode, Messages> = { "zh-CN": zh, "en-US": en };

function normalizeLocale(locale: string | undefined | null): LocaleCode {
  if (!locale) return "zh-CN";
  const lowered = locale.toLowerCase();
  // 中文区（含繁体）一律落简体词条：v1 只维护两份表（方案 §9）
  if (lowered.startsWith("zh")) return "zh-CN";
  return (SUPPORTED_LOCALES as readonly string[]).includes(locale)
    ? (locale as LocaleCode)
    : "en-US";
}

/** 按显式 locale 取词条（服务端用；客户端请用 `t()`） */
export function translateFor(
  locale: string | undefined | null,
  key: MessageKey,
  vars?: MessageVars
): string {
  const dict = SERVER_DICTS[normalizeLocale(locale)];
  const template = dict[key] ?? zh[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match
  );
}

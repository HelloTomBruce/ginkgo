import { useSyncExternalStore } from "react";
import { zh, type MessageKey, type Messages } from "./zh-CN";
import { en } from "./en-US";
import {
  SUPPORTED_LOCALES,
  type LocaleCode,
  type MessageVars,
} from "./types";

export {
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type LocaleCode,
  type MessageVars,
} from "./types";
export type { MessageKey, Messages } from "./zh-CN";

/** 语言偏好持久化键（与既有 `ginkgo_*` 同型，方案 §3.4） */
export const LOCALE_STORAGE_KEY = "ginkgo_locale";

/**
 * AI 输出语言覆盖键（方案 §5 第三条轴）：独立于界面语言。
 * 未设置 = 跟随界面语言；设置后随请求体 outputLocale 透传，应用 prompt 优先消费。
 * 不影响界面渲染，故不挂订阅——设置面板写后读即可。
 */
export const OUTPUT_LOCALE_STORAGE_KEY = "ginkgo_output_locale";

/** 读取 AI 输出语言覆盖；未设置返回 null（= 跟随界面语言） */
export function getOutputLocale(): LocaleCode | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(OUTPUT_LOCALE_STORAGE_KEY);
    return stored && isLocale(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** 设置/清除 AI 输出语言覆盖（null = 清除，恢复跟随界面语言）。变更会通知订阅者（评审 R1：匹配轴响应式） */
export function setOutputLocale(locale: LocaleCode | null): void {
  if (typeof window !== "undefined") {
    try {
      if (locale === null) window.localStorage.removeItem(OUTPUT_LOCALE_STORAGE_KEY);
      else window.localStorage.setItem(OUTPUT_LOCALE_STORAGE_KEY, locale);
    } catch {
      // 忽略：无存储时仅当前会话生效
    }
  }
  // 变更通知订阅者（评审 R1）：planConfirm 匹配轴依赖输出语言，需随切换重新
  // 解析——宿主 useLocale 订阅者收到通知后 snapshot 未变则不重渲染，无额外开销
  for (const listener of listeners) listener();
}

const DICTS: Record<LocaleCode, Messages> = { "zh-CN": zh, "en-US": en };

/**
 * 语言状态：**模块级单例，不用 React Context**。
 *
 * 理由（方案 §3.3）：第三方应用的客户端组件以 IIFE 加载，跨包只经
 * `window.__GINKGO_RUNTIME__` 共享——挂不到宿主 Context 上；单例是宿主与
 * 插件唯一共同可达的形态。同时也省掉一层 Provider（多条渲染根）。
 */
let current: LocaleCode | null = null;
const listeners = new Set<() => void>();

function isLocale(value: string): value is LocaleCode {
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * 首次访问的探测逻辑（纯函数，无副作用）：localStorage → navigator → 中文兜底。
 * 导出供测试与插件侧复算，生产路径由 `getLocale()` 惰性调用一次。
 */
export function detectLocale(): LocaleCode {
  if (typeof window === "undefined") return "zh-CN";
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored && isLocale(stored)) return stored;
  } catch {
    // 隐私模式 / 存储被禁用：按嗅探结果走，不影响可用性
  }
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return nav.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

/** 当前界面语言（首次访问时惰性探测：localStorage → navigator → 中文兜底） */
export function getLocale(): LocaleCode {
  if (current === null) current = detectLocale();
  return current;
}

/**
 * 切换界面语言：持久化 + 同步 `<html lang>` + 通知订阅者。
 *
 * 不做「同值免写」短路——测试与设置面板都依赖重复设置也落到存储里。
 */
export function setLocale(locale: LocaleCode): void {
  current = locale;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // 忽略：无存储时仅当前会话生效
    }
  }
  syncDocumentLang();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 语言变化订阅（插件侧响应式入口：宿主 shim 经 `useSyncExternalStore` 绑定
 * 本函数与 `getLocale`，供 `__GINKGO_RUNTIME__.useLocale()` 过桥——评审 i18n
 * 缺口 1：插件自绘组件随基座切换重渲染的机制面）。
 */
export function subscribeLocale(listener: () => void): () => void {
  return subscribe(listener);
}

/**
 * 同步 `<html lang>`。服务端 layout 输出静态 `zh-CN`（界面本就 `ssr:false`，
 * 不做 cookie 注入），客户端挂载后按实际语言改写——供读屏与浏览器语言判定。
 */
export function syncDocumentLang(): void {
  if (typeof document === "undefined") return;
  const lang = getLocale();
  if (document.documentElement.lang !== lang) {
    document.documentElement.lang = lang;
  }
}

/**
 * 取词条。`key` 为 `MessageKey`（拼错编译期报错）；`vars` 只做 `{name}` 替换。
 *
 * 非组件上下文（工具函数、事件回调）也能直接调用——读的是模块单例。
 */
export function t(key: MessageKey, vars?: MessageVars): string {
  const template = DICTS[getLocale()][key] ?? zh[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match
  );
}

/**
 * 订阅界面语言变化的 hook。返回值里的 `t` 与本 hook 订阅同一状态，
 * 语言切换会使调用方重渲染（**用了 `t` 的组件必须调用本 hook**，
 * 否则切换语言时该组件不刷新）。
 */
export function useLocale(): {
  locale: LocaleCode;
  setLocale: (locale: LocaleCode) => void;
  t: typeof t;
} {
  const locale = useSyncExternalStore(
    subscribe,
    getLocale,
    // 服务端快照固定中文：界面文案均在客户端生成，仅需保证 hydration 稳定
    () => "zh-CN" as LocaleCode
  );
  return { locale, setLocale, t };
}

import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  LOCALE_STORAGE_KEY,
  detectLocale,
  getLocale,
  setLocale,
  syncDocumentLang,
  t,
  useLocale,
} from "./index";

/**
 * 界面语言状态机（docs/i18n-plan.md §3）。
 *
 * 测试基线：src/test/setup.ts 在每个用例前把语言固定为 zh-CN
 * （jsdom 的 navigator.language 是 en-US，不固定会让断言随环境漂移）。
 */
describe("界面语言状态", () => {
  beforeEach(() => {
    window.localStorage.clear();
    setLocale("zh-CN");
  });

  it("默认取中文词条", () => {
    expect(getLocale()).toBe("zh-CN");
    expect(t("settings.title")).toBe("设置");
  });

  it("切换语言后 t() 取英文词条", () => {
    setLocale("en-US");
    expect(getLocale()).toBe("en-US");
    expect(t("settings.title")).toBe("Settings");
    expect(t("settings.tab.datasources")).toBe("Data sources");
  });

  it("切换语言持久化到 localStorage，并同步 <html lang>", () => {
    setLocale("en-US");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");

    syncDocumentLang();
    expect(document.documentElement.lang).toBe("en-US");
  });

  it("插值只替换 {name}，未知占位符原样保留", () => {
    expect(t("settings.providers.count", { count: 3 })).toBe("共 3 个提供商");
    expect(t("settings.providers.count", { other: 3 })).toBe("共 {count} 个提供商");
    setLocale("en-US");
    expect(t("settings.providers.count", { count: 2 })).toBe("2 providers configured");
  });

  it("detectLocale：存储值合法则优先采用", () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en-US");
    expect(detectLocale()).toBe("en-US");
  });

  it("detectLocale：存储值非法则按浏览器语言嗅探", () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "fr-FR");
    expect(detectLocale()).toBe("en-US"); // jsdom 默认 en-US

    const original = Object.getOwnPropertyDescriptor(navigator, "language");
    Object.defineProperty(navigator, "language", { value: "zh-Hans-CN", configurable: true });
    try {
      expect(detectLocale()).toBe("zh-CN");
    } finally {
      if (original) Object.defineProperty(navigator, "language", original);
    }
  });
});

describe("useLocale", () => {
  it("语言切换触发订阅组件重渲染", () => {
    const { result } = renderHook(() => useLocale());
    expect(result.current.locale).toBe("zh-CN");
    expect(result.current.t("settings.title")).toBe("设置");

    act(() => {
      result.current.setLocale("en-US");
    });

    expect(result.current.locale).toBe("en-US");
    expect(result.current.t("settings.title")).toBe("Settings");
  });
});

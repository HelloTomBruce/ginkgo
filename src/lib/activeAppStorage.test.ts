import { beforeEach, describe, expect, it } from "vitest";
import {
  STORAGE_ACTIVE_APP_ID_KEY,
  getInitialAppId,
  saveActiveAppId,
} from "./activeAppStorage";
import { appRegistry, DEFAULT_APP_ID } from "./apps/registry";

describe("activeAppStorage（活跃应用持久化，两段式恢复契约）", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("无持久化记录时回落默认应用", () => {
    expect(getInitialAppId()).toBe(DEFAULT_APP_ID);
  });

  it("localStorage 非空即乐观恢复——即使该应用尚未注册进客户端注册表", () => {
    // 防御：确认测试环境里该 id 确实未注册（种子应用已由 dev 源码通道注册，
    // 换用任意未注册 id 锁定「首屏不做注册表同步校验」的契约——否则刷新会
    // 丢失非注册应用的选择）
    expect(appRegistry.has("custom_extension")).toBe(false);
    saveActiveAppId("custom_extension");
    expect(getInitialAppId()).toBe("custom_extension");
  });

  it("纯空白值不视为合法持久化，回落默认应用", () => {
    localStorage.setItem(STORAGE_ACTIVE_APP_ID_KEY, "   ");
    expect(getInitialAppId()).toBe(DEFAULT_APP_ID);
  });

  it("saveActiveAppId 落盘后可在下次首屏读取恢复", () => {
    saveActiveAppId("design");
    expect(localStorage.getItem(STORAGE_ACTIVE_APP_ID_KEY)).toBe("design");
    expect(getInitialAppId()).toBe("design");
  });
});

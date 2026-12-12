import { describe, it, expect, beforeEach } from "vitest";
import type { AppClientContract } from "@ginkgolab/app-sdk";
import { localizeClientContract } from "./localizeClient";
import { setLocale } from "@/i18n";

/**
 * messages 覆盖层解析（docs/i18n-plan.md §4.1）。
 * 基线：setup.ts 每个用例前固定 zh-CN。
 */
describe("localizeClientContract", () => {
  beforeEach(() => {
    setLocale("zh-CN");
  });

  const base: AppClientContract = {
    welcomeMessage: "你好， analyst",
    defaultSessionTitle: "新建分析",
    workspaceTitle: "分析画布",
    streamingHint: "看板渲染中…",
    presetQueries: [
      { id: "weekly", text: "周报复盘" },
      { text: "无 id 条目" },
    ],
    sidebarTabs: [{ key: "presets", label: "推荐", icon: "Compass", description: "方法卡" }],
  };

  it("未声明 messages：原样返回（引用不变，第三方零迁移）", () => {
    const client: AppClientContract = { welcomeMessage: "x", presetQueries: [] };
    expect(localizeClientContract(client, "en-US")).toBe(client);
  });

  it("当前语言无覆盖：原样返回", () => {
    const client: AppClientContract = {
      ...base,
      messages: { "en-US": { welcomeMessage: "Hello" } },
    };
    expect(localizeClientContract(client, "zh-CN")).toBe(client);
  });

  it("标量字段按语言覆盖，扁平字段不动", () => {
    const client: AppClientContract = {
      ...base,
      messages: {
        "en-US": {
          welcomeMessage: "Hello, analyst",
          workspaceTitle: "Canvas",
          streamingHint: "Rendering…",
        },
      },
    };
    const next = localizeClientContract(client, "en-US");
    expect(next.welcomeMessage).toBe("Hello, analyst");
    expect(next.workspaceTitle).toBe("Canvas");
    expect(next.streamingHint).toBe("Rendering…");
    // 未覆盖字段保持扁平值
    expect(next.defaultSessionTitle).toBe("新建分析");
    // 入参不被修改
    expect(client.welcomeMessage).toBe("你好， analyst");
  });

  it("presetQueries 按 id 覆盖 text，无 id 条目保持原文", () => {
    const client: AppClientContract = {
      ...base,
      messages: { "en-US": { presetQueries: { weekly: "Weekly review" } } },
    };
    const next = localizeClientContract(client, "en-US");
    expect(next.presetQueries).toEqual([
      { id: "weekly", text: "Weekly review" },
      { text: "无 id 条目" },
    ]);
  });

  it("sidebarTabs 按 key 覆盖 label，description 保持原文", () => {
    const client: AppClientContract = {
      ...base,
      messages: { "en-US": { sidebarTabs: { presets: "Presets" } } },
    };
    const next = localizeClientContract(client, "en-US");
    expect(next.sidebarTabs?.[0]).toEqual({
      key: "presets",
      label: "Presets",
      icon: "Compass",
      description: "方法卡",
    });
  });

  it("默认读当前界面语言（模块单例）", () => {
    const client: AppClientContract = {
      ...base,
      messages: { "en-US": { welcomeMessage: "Hello" } },
    };
    setLocale("en-US");
    expect(localizeClientContract(client).welcomeMessage).toBe("Hello");
    setLocale("zh-CN");
    expect(localizeClientContract(client)).toBe(client);
  });
});

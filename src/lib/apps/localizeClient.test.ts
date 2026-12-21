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

  it('sidebarQuickActions 按 key 覆盖 label', () => {
    const client: AppClientContract = {
      ...base,
      sidebarQuickActions: [
        { key: 'qa1', label: '截图' },
        { key: 'qa2', label: '诊断', Component: () => null },
      ],
      messages: { 'en-US': { sidebarQuickActions: { qa1: 'Screenshot' } } },
    };
    const next = localizeClientContract(client, 'en-US');
    expect(next.sidebarQuickActions?.[0].label).toBe('Screenshot');
    expect(next.sidebarQuickActions?.[1].label).toBe('诊断');
  });

  it('toolRenderers 按 toolName 覆盖 title（仅已声明 title 的条目）', () => {
    const client: AppClientContract = {
      ...base,
      toolRenderers: [
        { toolName: 'edit_file', renderer: 'diff', title: '代码变更' },
        { toolName: 'run_command', renderer: 'terminal' },
      ],
      messages: { 'en-US': { toolRenderers: { edit_file: 'Code diff', run_command: 'Terminal' } } },
    };
    const next = localizeClientContract(client, 'en-US');
    expect(next.toolRenderers?.[0].title).toBe('Code diff');
    // 原条目无 title：覆盖不物化字段
    expect(next.toolRenderers?.[1].title).toBeUndefined();
  });

  it('approvalRules 按 toolName 覆盖 title / defaultRejectFeedback', () => {
    const client: AppClientContract = {
      ...base,
      approvalRules: [
        { toolName: 'run_command', riskLevel: 'danger', title: '高危命令', defaultRejectFeedback: '已拒绝' },
      ],
      messages: {
        'en-US': {
          approvalRules: { run_command: { title: 'Dangerous command', defaultRejectFeedback: 'Rejected' } },
        },
      },
    };
    const next = localizeClientContract(client, 'en-US');
    expect(next.approvalRules?.[0].title).toBe('Dangerous command');
    expect(next.approvalRules?.[0].defaultRejectFeedback).toBe('Rejected');
  });

  it('dashboardToolbarTitle 覆盖工具条标题', () => {
    const client: AppClientContract = {
      ...base,
      dashboardToolbar: { title: '动态看板', pin: true },
      messages: { 'en-US': { dashboardToolbarTitle: 'Live dashboard' } },
    };
    const next = localizeClientContract(client, 'en-US');
    expect(next.dashboardToolbar?.title).toBe('Live dashboard');
    expect(next.dashboardToolbar?.pin).toBe(true);
  });

  it('messageExtensions 覆盖 label/actionPrompt（patterns 不经界面语言轴）', () => {
    const client: AppClientContract = {
      ...base,
      messageExtensions: {
        planConfirm: {
          patterns: ['请确认'],
          patternsByOutputLocale: { 'en-US': ['Please confirm the plan'] },
          label: '确认方案',
          actionPrompt: '按方案执行',
        },
        completion: { title: '已完成', buttonLabel: '生成报告', actionPrompt: '生成' },
        toolSettledHint: '执行完成',
      },
      messages: {
        'en-US': {
          messageExtensions: {
            planConfirm: { label: 'Confirm plan', actionPrompt: 'Execute the plan' },
            completion: { title: 'Done', buttonLabel: 'Report' },
            toolSettledHint: 'Tool settled',
          },
        },
      },
    };
    const next = localizeClientContract(client, 'en-US');
    expect(next.messageExtensions?.planConfirm?.label).toBe('Confirm plan');
    expect(next.messageExtensions?.planConfirm?.actionPrompt).toBe('Execute the plan');
    // patterns 属输出语言轴：本地化不触碰
    expect(next.messageExtensions?.planConfirm?.patterns).toEqual(['请确认']);
    // 输出语言轴覆盖必须经 merge 存活（评审 O1：显式字段枚举回归防护）
    expect(next.messageExtensions?.planConfirm?.patternsByOutputLocale).toEqual({
      'en-US': ['Please confirm the plan'],
    });
    expect(next.messageExtensions?.completion?.title).toBe('Done');
    expect(next.messageExtensions?.toolSettledHint).toBe('Tool settled');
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

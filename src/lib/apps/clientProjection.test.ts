import { describe, it, expect } from "vitest";
import { buildClientProjection } from "./clientProjection";
import type { AppClientContract } from "@ginkgolab/app-sdk";

const Dummy = () => null;

describe("buildClientProjection 客户端契约投影", () => {
  it("数据字段原样保留（welcome/presetQueries/messageExtensions/toolRenderers/sidebarTabs 等）", () => {
    const client: AppClientContract = {
      welcomeMessage: "你好",
      presetQueries: [{ text: "试例", category: "演示" }],
      defaultSessionTitle: "新演示",
      defaultInteractionMode: "plan",
      workspaceView: "files",
      workspaceMount: true,
      workspaceTitle: "产物",
      sidebarTabs: [{ key: "presets", label: "推荐", icon: "Compass" }],
      dashboardToolbar: { title: "动态看板", pin: true },
      streamingHint: "正在渲染可视化…",
      messageExtensions: {
        planConfirm: {
          patterns: ["请确认大纲"],
          label: "确认大纲并开始逐页设计",
          actionPrompt: "大纲已确认",
        },
      },
      toolRenderers: [{ toolName: "write_file", renderer: "diff", defaultOpen: true }],
    };
    const projection = buildClientProjection(client);

    expect(projection.welcomeMessage).toBe("你好");
    expect(projection.presetQueries).toHaveLength(1);
    expect(projection.defaultSessionTitle).toBe("新演示");
    expect(projection.defaultInteractionMode).toBe("plan");
    expect(projection.workspaceView).toBe("files");
    expect(projection.workspaceMount).toBe(true);
    expect(projection.sidebarTabs).toHaveLength(1);
    expect(projection.dashboardToolbar?.pin).toBe(true);
    expect(projection.messageExtensions?.planConfirm?.patterns).toEqual(["请确认大纲"]);
    expect(projection.toolRenderers?.[0]?.renderer).toBe("diff");
    expect(projection.streamingHint).toBe("正在渲染可视化…");
    // JSON 往返无损（纯数据）——夹具未声明 hasWorkspace，归一输出 false
    expect(JSON.parse(JSON.stringify(projection))).toEqual(
      JSON.parse(JSON.stringify({ ...client, hasWorkspace: false, hasInputAccessory: false }))
    );
  });

  it("多语言覆盖层 messages 原样投影（纯数据，i18n-plan §4.2）", () => {
    const client: AppClientContract = {
      welcomeMessage: "你好",
      presetQueries: [],
      messages: {
        "en-US": {
          welcomeMessage: "Hello",
          workspaceTitle: "Artifacts",
          presetQueries: { weekly: "Weekly review" },
        },
      },
    };
    const projection = buildClientProjection(client);

    expect(projection.messages?.["en-US"]?.welcomeMessage).toBe("Hello");
    expect(projection.messages?.["en-US"]?.presetQueries?.weekly).toBe("Weekly review");
    expect(JSON.parse(JSON.stringify(projection)).messages).toEqual(client.messages);
  });

  it("未声明 messages 时投影不含该键（第三方旧包零迁移）", () => {
    const projection = buildClientProjection({ welcomeMessage: "x", presetQueries: [] });
    expect("messages" in projection).toBe(false);
  });

  it("组件引用剥离并按存在性归一 hasWorkspace / hasInputAccessory", () => {
    // canvas 视图无组件 → false（宿主无法通用渲染画布）
    const canvasProjection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      hasWorkspace: true,
      workspaceView: "canvas",
      hasInputAccessory: true,
    });
    expect(canvasProjection.hasWorkspace).toBe(false);
    expect(canvasProjection.hasInputAccessory).toBe(false);
    expect(canvasProjection.WorkspaceComponent).toBeUndefined();
    expect(canvasProjection.InputAccessoryComponent).toBeUndefined();

    // files 视图无组件 → true（宿主 FilesWorkbenchPanel 通用兜底渲染）
    const filesProjection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      hasWorkspace: true,
      workspaceView: "files",
    });
    expect(filesProjection.hasWorkspace).toBe(true);

    const withComponents = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      hasWorkspace: true,
      WorkspaceComponent: Dummy,
      hasInputAccessory: true,
      InputAccessoryComponent: Dummy,
    });
    // 声明了组件时归一为 true（服务端投影给本地消费时仍可用）
    expect(withComponents.hasWorkspace).toBe(true);
    expect(withComponents.hasInputAccessory).toBe(true);
    // 但组件引用本身不出现在投影结果里（不可序列化）
    expect(
      Object.prototype.hasOwnProperty.call(withComponents, "WorkspaceComponent")
    ).toBe(false);
  });

  it("resolvePresetQueries 函数剥离（客户端回落静态 presetQueries）", () => {
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [{ text: "静态推荐" }],
      resolvePresetQueries: async () => [{ text: "动态" }],
    });
    expect(projection.resolvePresetQueries).toBeUndefined();
    expect(projection.presetQueries).toEqual([{ text: "静态推荐" }]);
  });

  it("approvalRules 剥离 condition 函数（投影语义：该工具全部调用均需审批）", () => {
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      approvalRules: [
        {
          toolName: "run_command",
          riskLevel: "danger",
          title: "高危命令审批",
          condition: () => true,
          defaultRejectFeedback: "已拒绝",
        },
      ],
    });
    const rule = projection.approvalRules?.[0];
    expect(rule?.toolName).toBe("run_command");
    expect(rule?.condition).toBeUndefined();
    expect(rule?.defaultRejectFeedback).toBe("已拒绝");
  });

  it("sidebarQuickActions：声明 Component/onClick 的条目丢弃，纯数据条目保留", () => {
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      sidebarQuickActions: [
        { key: "component-catalog", label: "组件目录", icon: "Grid" },
        { key: "custom-panel", label: "自定义", Component: Dummy },
        { key: "custom-action", label: "动作", onClick: () => {} },
      ],
    });
    expect(projection.sidebarQuickActions).toEqual([
      { key: "component-catalog", label: "组件目录", icon: "Grid" },
    ]);
  });

  it("settingsSections / dashboardLibrary 整体丢弃（宿主无法渲染第三方组件）", () => {
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [],
      settingsSections: [{ key: "ppt", label: "演示设置", Component: Dummy }],
      dashboardLibrary: { some: "library" },
    } as unknown as AppClientContract);
    expect(projection.settingsSections).toBeUndefined();
    expect(projection.dashboardLibrary).toBeUndefined();
  });

  it("client 缺省返回最小合法契约", () => {
    const projection = buildClientProjection(undefined);
    expect(projection.welcomeMessage).toBe("");
    expect(projection.presetQueries).toEqual([]);
  });

  it("声明 hasClientEntry 时保留 hasWorkspace(canvas) 与 hasInputAccessory 标志位", () => {
    const projection = buildClientProjection(
      {
        welcomeMessage: "x",
        presetQueries: [],
        hasWorkspace: true,
        workspaceView: "canvas",
        hasInputAccessory: true,
      },
      { hasClientEntry: true }
    );
    expect(projection.hasWorkspace).toBe(true);
    expect(projection.hasInputAccessory).toBe(true);
    expect(projection.WorkspaceComponent).toBeUndefined();
    expect(projection.InputAccessoryComponent).toBeUndefined();
  });
});

// ── P1 守卫：契约字段穷举登记（编译期 + 运行期双层强制）─────────────────
// 背景：投影器是逐字段白名单——历史上 streamingHint 声明进契约、宿主已消费，
// 投影却漏登记，第三方应用字段静默丢失且测试全绿。本守卫把「契约新增字段」
// 与「投影行为登记」强制挂钩：
// 1) 契约新增字段而未写入 CONTRACT_FIELDS → Record<keyof …> 缺键，typecheck 报错；
// 2) 登记进 CONTRACT_FIELDS 而未归入语义分组 → 分组穷举用例失败。
const CONTRACT_FIELDS: Record<keyof AppClientContract, true> = {
  welcomeMessage: true,
  defaultSessionTitle: true,
  presetQueries: true,
  defaultInteractionMode: true,
  streamingHint: true,
  WorkspaceComponent: true,
  InputAccessoryComponent: true,
  hasWorkspace: true,
  workspaceTitle: true,
  hasInputAccessory: true,
  sidebarTabs: true,
  sidebarQuickActions: true,
  settingsSections: true,
  dashboardLibrary: true,
  dashboardToolbar: true,
  workspaceView: true,
  workspaceMount: true,
  messageExtensions: true,
  toolRenderers: true,
  approvalRules: true,
  resolvePresetQueries: true,
  messages: true,
};

// 与 clientProjection.ts 头注释「投影规则」一一对应的六组语义
const PASS_THROUGH_FIELDS = [
  "welcomeMessage",
  "defaultSessionTitle",
  "presetQueries",
  "defaultInteractionMode",
  "streamingHint",
  "workspaceTitle",
  "sidebarTabs",
  "dashboardToolbar",
  "workspaceView",
  "workspaceMount",
  "messageExtensions",
  "toolRenderers",
  "messages",
] as const;
const NORMALIZED_FLAG_FIELDS = ["hasWorkspace", "hasInputAccessory"] as const;
const FILTERED_FIELDS = ["sidebarQuickActions"] as const;
const TRANSFORMED_FIELDS = ["approvalRules"] as const;
const STRIPPED_FIELDS = [
  "WorkspaceComponent",
  "InputAccessoryComponent",
  "resolvePresetQueries",
] as const;
const DROPPED_FIELDS = ["settingsSections", "dashboardLibrary"] as const;

describe("P1 守卫：契约字段 ↔ 投影行为强制同步", () => {
  it("分组穷举：每个契约字段都已归入投影语义分组", () => {
    const grouped = [
      ...PASS_THROUGH_FIELDS,
      ...NORMALIZED_FLAG_FIELDS,
      ...FILTERED_FIELDS,
      ...TRANSFORMED_FIELDS,
      ...STRIPPED_FIELDS,
      ...DROPPED_FIELDS,
    ].sort();
    expect(grouped).toEqual(Object.keys(CONTRACT_FIELDS).sort());
  });

  it("投影行为与分组声明一致（含 streamingHint 回归锁）", () => {
    const Dummy2 = () => null;
    const projection = buildClientProjection({
      welcomeMessage: "x",
      presetQueries: [{ text: "q" }],
      defaultSessionTitle: "t",
      defaultInteractionMode: "plan",
      streamingHint: "生成中…",
      workspaceTitle: "wt",
      sidebarTabs: [{ key: "k", label: "l", icon: "i" }],
      dashboardToolbar: { pin: true },
      workspaceView: "files",
      workspaceMount: true,
      messageExtensions: { planConfirm: { patterns: ["p"], label: "l", actionPrompt: "ap" } },
      toolRenderers: [{ toolName: "t", renderer: "diff" }],
      hasWorkspace: true,
      hasInputAccessory: true,
      WorkspaceComponent: Dummy2,
      InputAccessoryComponent: Dummy2,
      resolvePresetQueries: async () => [{ text: "dynamic" }],
      sidebarQuickActions: [{ key: "k", label: "纯数据" }],
      approvalRules: [
        { toolName: "t", riskLevel: "danger", title: "r", condition: () => true },
      ],
    });

    // 直通组：逐字段断言保留
    expect(projection.welcomeMessage).toBe("x");
    expect(projection.defaultSessionTitle).toBe("t");
    expect(projection.presetQueries).toEqual([{ text: "q" }]);
    expect(projection.defaultInteractionMode).toBe("plan");
    expect(projection.streamingHint).toBe("生成中…");
    expect(projection.workspaceTitle).toBe("wt");
    expect(projection.sidebarTabs).toHaveLength(1);
    expect(projection.dashboardToolbar?.pin).toBe(true);
    expect(projection.workspaceView).toBe("files");
    expect(projection.workspaceMount).toBe(true);
    expect(projection.messageExtensions?.planConfirm?.patterns).toEqual(["p"]);
    expect(projection.toolRenderers).toHaveLength(1);
    // 剥离组：组件/函数字段不出现
    expect(projection.WorkspaceComponent).toBeUndefined();
    expect(projection.InputAccessoryComponent).toBeUndefined();
    expect(projection.resolvePresetQueries).toBeUndefined();
    // 丢弃组
    expect(projection.settingsSections).toBeUndefined();
    expect(projection.dashboardLibrary).toBeUndefined();
  });
});

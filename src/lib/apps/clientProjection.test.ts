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
    // JSON 往返无损（纯数据）——夹具未声明 hasWorkspace，归一输出 false
    expect(JSON.parse(JSON.stringify(projection))).toEqual(
      JSON.parse(JSON.stringify({ ...client, hasWorkspace: false, hasInputAccessory: false }))
    );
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

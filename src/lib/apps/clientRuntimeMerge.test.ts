import { describe, it, expect } from "vitest";
import type { AppClientContract, AppClientRuntimeExports } from "@ginkgolab/app-sdk";
import { mergeClientContractWithRuntime } from "./clientRuntimeMerge";

const DummyWorkspace = () => null;
const DummyAccessory = () => null;
const DummyTab = () => null;
const DummyModal = () => null;
const DummySettings = () => null;
const DummyTool = () => null;

describe("mergeClientContractWithRuntime 客户端契约与运行期插件合并", () => {
  it("runtime 为空时原样返回 base 引用", () => {
    const base: AppClientContract = {
      welcomeMessage: "hi",
      presetQueries: [],
    };
    expect(mergeClientContractWithRuntime(base, null)).toBe(base);
    expect(mergeClientContractWithRuntime(base, undefined)).toBe(base);
  });

  it("合并全量客户端插槽组件、函数与按 key 覆盖条目", () => {
    const base: AppClientContract = {
      welcomeMessage: "你好",
      presetQueries: [{ text: "静态" }],
      hasWorkspace: true,
      hasInputAccessory: true,
      sidebarTabs: [{ key: "presets", label: "推荐", icon: "Compass" }],
      sidebarQuickActions: [{ key: "builtin", label: "内置", icon: "Star" }],
      toolRenderers: [{ toolName: "write_file", renderer: "diff" }],
      approvalRules: [
        { toolName: "run_command", riskLevel: "danger", title: "命令审批" },
      ],
    };

    const runtimeResolver = async () => [{ text: "动态" }];
    const conditionFn = () => true;
    const runtime: AppClientRuntimeExports = {
      WorkspaceComponent: DummyWorkspace,
      InputAccessoryComponent: DummyAccessory,
      dashboardLibrary: { root: "Root" },
      resolvePresetQueries: runtimeResolver,
      sidebarTabs: [{ key: "presets", label: "推荐", Component: DummyTab }],
      sidebarQuickActions: [
        { key: "help", label: "方法说明", Component: DummyModal },
      ],
      settingsSections: [
        { key: "ext", label: "插件设置", Component: DummySettings },
      ],
      toolRenderers: [{ toolName: "custom_tool", renderer: DummyTool }],
      approvalRules: [
        {
          toolName: "run_command",
          riskLevel: "danger",
          title: "命令审批",
          condition: conditionFn,
        },
      ],
    };

    const merged = mergeClientContractWithRuntime(base, runtime);

    expect(merged.WorkspaceComponent).toBe(DummyWorkspace);
    expect(merged.InputAccessoryComponent).toBe(DummyAccessory);
    expect(merged.hasWorkspace).toBe(true);
    expect(merged.hasInputAccessory).toBe(true);
    expect(merged.dashboardLibrary).toEqual({ root: "Root" });
    expect(merged.resolvePresetQueries).toBe(runtimeResolver);
    expect(merged.sidebarTabs).toEqual([
      { key: "presets", label: "推荐", icon: "Compass", Component: DummyTab },
    ]);
    expect(merged.sidebarQuickActions).toHaveLength(2);
    expect(merged.sidebarQuickActions?.[1]?.Component).toBe(DummyModal);
    expect(merged.settingsSections?.[0]?.Component).toBe(DummySettings);
    expect(merged.toolRenderers).toHaveLength(2);
    expect(merged.toolRenderers?.[1]?.renderer).toBe(DummyTool);
    expect(merged.approvalRules?.[0]?.condition).toBe(conditionFn);
  });

  it("base.hasInputAccessory=true 但未提供 InputAccessoryComponent 时保持 false", () => {
    const base: AppClientContract = {
      welcomeMessage: "hi",
      presetQueries: [],
      hasInputAccessory: true,
    };
    const merged = mergeClientContractWithRuntime(base, {
      WorkspaceComponent: DummyWorkspace,
    });
    expect(merged.hasInputAccessory).toBe(false);
  });
});

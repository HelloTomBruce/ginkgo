import { describe, it, expect } from "vitest";
import { pptAppPackage, pptManifest, pptClient } from "./index";

describe("app-ppt 静态包契约", () => {
  it("manifest 形态符合平台规范（id 合法、宣称 pptx 交付）", () => {
    expect(pptManifest.id).toBe("ppt");
    expect(pptManifest.id).toMatch(/^[a-z0-9_-]{1,64}$/);
    expect(pptManifest.name).toBe("演示工坊");
    expect(pptManifest.icon).toBe("Presentation");
    expect(pptManifest.description).toContain("pptx");
    expect(pptManifest.category).toBe("演示创作");
  });

  it("defineApp 校验通过且必填契约齐备", () => {
    expect(pptAppPackage.manifest.id).toBe("ppt");
    expect(pptClient.welcomeMessage).toBeTruthy();
    expect(pptClient.welcomeMessage).toContain("pptx");
    expect(pptClient.presetQueries.length).toBeGreaterThanOrEqual(4);
    for (const q of pptClient.presetQueries) {
      expect(q.text).toBeTruthy();
      expect(q.category).toBeTruthy();
    }
  });

  it("声明工作台投影与平台能力（不申请数据源工具）", () => {
    expect(pptClient.hasWorkspace).toBe(true);
    expect(pptClient.workspaceView).toBe("files");
    expect(pptClient.workspaceMount).toBe(true);
    expect(pptClient.hasInputAccessory).toBe(false);

    expect(pptAppPackage.server.needsWorkspace).toBe(true);
    expect(pptAppPackage.server.requiresDataTools).toBe(false);
    expect(pptAppPackage.server.requiredCapabilities).toEqual([
      "workspace_sandbox",
      "filesystem",
      "bash",
      "diagram",
    ]);
  });

  it("默认交互模式为 plan（先大纲确认，再逐页设计）", () => {
    expect(pptClient.defaultInteractionMode).toBe("plan");
  });

  it("侧栏声明推荐 Tab（借用宿主内置 presets 面板）", () => {
    expect(pptClient.sidebarTabs).toEqual([
      {
        key: "presets",
        label: "推荐",
        icon: "Compass",
        description: "演示场景与方法卡",
      },
    ]);
  });
});

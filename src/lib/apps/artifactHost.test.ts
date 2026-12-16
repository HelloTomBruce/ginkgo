import { describe, it, expect } from "vitest";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";
import { dashboardsBaseUrl, resolveArtifactHostAppId } from "./artifactHost";
import { DEFAULT_APP_ID } from "./registry";

/**
 * 产物域宿主解析：**声明驱动**（谁声明 dashboardToolbar 谁托管看板 REST），
 * 取代原来在 fetch 里写死 "analytics" 的做法——app 改名/换实现时宿主无需改代码。
 */
function stubApp(
  id: string,
  overrides: { dashboardToolbar?: boolean } = {}
): AppPackageDefinition {
  return {
    manifest: { id, name: id, description: "stub", icon: "Box", version: "0.0.0" },
    client: {
      welcomeMessage: `Hi ${id}`,
      presetQueries: [],
      ...(overrides.dashboardToolbar
        ? { dashboardToolbar: { title: "看板", pin: true, favorite: true, exportPdf: true } }
        : {}),
    },
    server: {},
  };
}

describe("resolveArtifactHostAppId", () => {
  it("取声明 dashboardToolbar 的应用（与注册顺序无关）", () => {
    const apps = [stubApp("general"), stubApp("bi-host", { dashboardToolbar: true })];
    expect(resolveArtifactHostAppId(apps)).toBe("bi-host");
    expect(dashboardsBaseUrl(apps)).toBe("/api/apps/bi-host/dashboards");
  });

  it("多个声明者取注册顺序第一个（确定性）", () => {
    const apps = [
      stubApp("first", { dashboardToolbar: true }),
      stubApp("second", { dashboardToolbar: true }),
    ];
    expect(resolveArtifactHostAppId(apps)).toBe("first");
  });

  it("无声明者 → 返回空串（看板能力整体不可用，不回落默认应用）", () => {
    // v0.4.0 语义修正：默认应用与看板宿主是两个概念——回落 DEFAULT_APP_ID
    // 会让无看板能力的应用（general）收到永久 404 请求（回归实测噪音源）。
    expect(resolveArtifactHostAppId([stubApp("general")])).toBe("");
    expect(resolveArtifactHostAppId([])).toBe("");
  });
});

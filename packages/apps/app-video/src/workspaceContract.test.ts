import { describe, it, expect } from "vitest";
import { videoAppPackage } from "./index";
import { videoClientData } from "./clientContract";

describe("app-video 客户端工作台契约", () => {
  it("hasWorkspace 随纯数据契约暴露（dev 源码通道不丢工作台入口）", () => {
    expect(videoClientData.hasWorkspace).toBe(true);
    expect(videoAppPackage.client.hasWorkspace).toBe(true);
  });

  it("dev index 定义自带 WorkspaceComponent 与 dashboardLibrary", () => {
    expect(videoAppPackage.client.WorkspaceComponent).toBeTruthy();
    expect(videoAppPackage.client.dashboardLibrary).toBeTruthy();
  });
});

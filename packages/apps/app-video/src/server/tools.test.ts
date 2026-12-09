import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { getVideoTools } from "./tools";

async function makeCtx(mode: AppServerContext["mode"]): Promise<AppServerContext> {
  const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-tools-"));
  return {
    appId: "video",
    sessionId: "tools-test",
    mode,
    messages: [],
    userQuery: "",
    workspace: { appId: "video", sandboxDir },
  };
}

describe("getVideoTools 权限档装配（plan 档写工具不注册）", () => {
  it("plan 档：沙箱只读子集 + 只读 CLI 工具，无写面工具", async () => {
    const tools = await getVideoTools(await makeCtx("plan"));
    expect(Object.keys(tools)).toEqual(
      expect.arrayContaining([
        "read_file",
        "list_dir",
        "request_build_permission",
        "video_check",
        "video_timeline",
      ])
    );
    expect(tools.write_file).toBeUndefined();
    expect(tools.edit_file).toBeUndefined();
    expect(tools.run_command).toBeUndefined();
    expect(tools.video_snapshot).toBeUndefined();
    expect(tools.video_render).toBeUndefined();
    expect(tools.video_preview_link).toBeUndefined();
  });

  it("build 档：全部装配，owned 写面工具带 mutating 标记", async () => {
    const tools = await getVideoTools(await makeCtx("build"));
    expect(tools.video_snapshot).toBeDefined();
    expect(tools.video_render).toBeDefined();
    expect(tools.video_preview_link).toBeDefined();
    expect((tools.video_snapshot as { mutating?: boolean }).mutating).toBe(true);
    expect((tools.video_render as { mutating?: boolean }).mutating).toBe(true);
    expect((tools.video_preview_link as { mutating?: boolean }).mutating).toBe(true);
    // 只读 CLI 工具不标 mutating（plan/build 均可用）
    expect((tools.video_check as { mutating?: boolean }).mutating).toBeUndefined();
    // 沙箱自带工具的标记保持不变（写文件 = mutating）
    expect((tools.write_file as { mutating?: boolean }).mutating).toBe(true);
    expect((tools.read_file as { mutating?: boolean }).mutating).toBe(false);
  });

  it("toolPermissions 覆盖全部可能装配的工具（default deny 不误伤）", async () => {
    const { videoInstallPackage } = await import("../install");
    const mapping = videoInstallPackage.server.toolPermissions ?? {};
    for (const mode of ["plan", "build"] as const) {
      const tools = await getVideoTools(await makeCtx(mode));
      for (const name of Object.keys(tools)) {
        expect(mapping[name], `工具 ${name} 未登记 toolPermissions（会被 default deny 丢弃）`).toBeTruthy();
      }
    }
  });
});

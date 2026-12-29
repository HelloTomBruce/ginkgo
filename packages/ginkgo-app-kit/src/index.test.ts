import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { composeCapabilityTools } from "./index";
import { createMockServerContext, } from "@ginkgolab/app-sdk/testing";
import { KIT_SUGGESTED_TOOL_PERMISSIONS } from "@ginkgolab/app-sdk";

/** 组合器单测：spec 失配抛错 / 模式权限档 / prompt 同源 / 权限建议映射 */

describe("composeCapabilityTools", () => {
  it("spec 请求 sandbox 但缺 needsWorkspace/workspace → 装配期抛错（失配早暴露）", async () => {
    await expect(
      composeCapabilityTools(createMockServerContext({}), { sandbox: "full" })
    ).rejects.toThrow(/needsWorkspace/);
  });

  it("web-only：无需工作区；web_fetch 常驻、无搜索后端则无 web_search；权限映射 network.outbound", async () => {
    const kit = await composeCapabilityTools(createMockServerContext({}), { web: true });
    expect(Object.keys(kit.tools)).toContain("web_fetch");
    expect(Object.keys(kit.tools)).not.toContain("web_search");
    expect(kit.toolPermissions["web_fetch"]).toBe("network.outbound");
    expect(kit.promptSection).toContain("web_fetch");
  });

  it("sandbox full + build 模式：写/shell 工具在，权限映射落 shell.execute/workspace.write", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-kit-sandbox-"));
    try {
      const kit = await composeCapabilityTools(
        createMockServerContext({ mode: "build", sandboxDir: dir }),
        { sandbox: "full" }
      );
      expect(Object.keys(kit.tools)).toContain("run_command");
      expect(Object.keys(kit.tools)).toContain("write_file");
      expect(kit.toolPermissions["run_command"]).toBe("shell.execute");
      expect(kit.toolPermissions["write_file"]).toBe("workspace.write");
      expect(kit.toolPermissions["read_file"]).toBe("workspace.read");
      expect(kit.promptSection).toContain("run_command");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("sandbox full + plan 模式：自动降 readonly（无写/shell，有提权申请）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-kit-plan-"));
    try {
      const kit = await composeCapabilityTools(
        createMockServerContext({ mode: "plan", sandboxDir: dir }),
        { sandbox: "full" }
      );
      expect(Object.keys(kit.tools)).not.toContain("run_command");
      expect(Object.keys(kit.tools)).not.toContain("write_file");
      expect(Object.keys(kit.tools)).toContain("request_build_permission");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("prompt 段与工具集同源：sandbox+web 组合的段聚合两包内容", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-kit-mix-"));
    try {
      const kit = await composeCapabilityTools(
        createMockServerContext({ mode: "build", sandboxDir: dir }),
        { sandbox: "full", web: true }
      );
      expect(kit.promptSection).toContain("web_fetch");
      expect(kit.promptSection).toContain("read_file");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("diagram fail-soft：装配异常只失去 diagram_* 能力，其余工具不受影响", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-kit-diagram-"));
    try {
      const kit = await composeCapabilityTools(
        createMockServerContext({ mode: "build", sandboxDir: dir }),
        { diagram: true, web: true }
      );
      // 无论 diagram 装配成功与否，web 工具面必须完好
      expect(Object.keys(kit.tools)).toContain("web_fetch");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("R6 parity：组合器输出 ⊆ L0 快照且值一致（快照丢键/错值即红）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-kit-parity-"));
    try {
      // sandbox+web+browser 全部离线可实例化；diagram 装配失败由 compose 内部
      // 容错（失败则该族不参与比对，快照冗余无害）
      const kit = await composeCapabilityTools(
        createMockServerContext({ mode: "build", sandboxDir: dir }),
        { sandbox: "full", web: true, browser: "core", diagram: true }
      );
      const entries = Object.entries(kit.toolPermissions);
      expect(entries.length, "组合器应产出非空映射").toBeGreaterThan(0);
      for (const [name, permission] of entries) {
        expect(
          KIT_SUGGESTED_TOOL_PERMISSIONS[name],
          `L0 快照缺键：${name}`
        ).toBe(permission);
      }
      // 快照中 sandbox/web 家族的固定名必须与组合器逐键一致（防快照值漂移）
      expect(KIT_SUGGESTED_TOOL_PERMISSIONS["run_command"]).toBe("shell.execute");
      expect(KIT_SUGGESTED_TOOL_PERMISSIONS["web_fetch"]).toBe("network.outbound");
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

import { describe, it, expect } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { getPptTools } from "./index";

/**
 * 装配契约：preset/permission 与 prompt 工具说明段同源判定
 * （plan → readonly 只读档且不装配 compile_deck；execute/direct → full 全量档）。
 */
function ctxOf(mode: AppServerContext["mode"]): AppServerContext {
  return {
    appId: "ppt",
    sessionId: "test-sess-ppt-1",
    mode,
    workspace: { appId: "ppt", sandboxDir: "/tmp/ginkgo-ppt-tools-test" },
  };
}

describe("getPptTools 沙箱与编译工具装配", () => {
  it("plan 模式只装配只读工具（read_file/list_dir，无写/命令/编译）", () => {
    const tools = getPptTools(ctxOf("plan")) as Record<string, unknown>;

    expect(tools.read_file).toBeDefined();
    expect(tools.list_dir).toBeDefined();
    expect(tools.request_build_permission).toBeDefined();
    expect(tools.write_file).toBeUndefined();
    expect(tools.edit_file).toBeUndefined();
    expect(tools.run_command).toBeUndefined();
    // 安全默认：plan 档不装配确定性编译工具
    expect(tools.compile_deck).toBeUndefined();
  });

  it("plan 模式工具集完备性：只读沙箱三件套 + 只读领域工具（任何新增写入面都会被拦下）", () => {
    const tools = getPptTools(ctxOf("plan")) as Record<string, unknown>;
    expect(Object.keys(tools).sort()).toEqual([
      "deck_status",
      "list_dir",
      "read_file",
      "request_build_permission",
      "validate_deck",
    ]);
    // 流程工具在 plan 档可用：状态投影 + 草稿校验（均只读、确定性）
    expect(tools.deck_status).toBeDefined();
    expect(tools.validate_deck).toBeDefined();
  });

  it("deck_status 按请求模式取 nextAction 文案（plan 档不指引未装配的编译工具）", async () => {
    const planTools = getPptTools(ctxOf("plan")) as Record<
      string,
      { execute: (args: { specPath?: string }) => Promise<Record<string, unknown>> }
    >;
    const result = (await planTools.deck_status.execute({ specPath: "decks/none.spec.json" })) as {
      stage: string;
      nextAction: string;
    };
    expect(result.stage).toBe("empty");
    expect(result.nextAction).not.toContain("compile_deck");
    expect(result.nextAction).not.toContain("previewDsl");
  });

  it("execute 模式装配全量沙箱工具与 compile_deck / generate_image", () => {
    const tools = getPptTools(ctxOf("execute")) as Record<string, unknown>;

    expect(tools.read_file).toBeDefined();
    expect(tools.write_file).toBeDefined();
    expect(tools.edit_file).toBeDefined();
    expect(tools.run_command).toBeDefined();
    expect(tools.list_dir).toBeDefined();
    expect(tools.compile_deck).toBeDefined();
    expect(tools.generate_image).toBeDefined();
    // 流程工具全模式装配（与 prompt 流程与校验工具段同源）
    expect(tools.deck_status).toBeDefined();
    expect(tools.validate_deck).toBeDefined();
  });

  it("direct 模式与 execute 同档（全量）", () => {
    const tools = getPptTools(ctxOf("direct")) as Record<string, unknown>;
    expect(tools.compile_deck).toBeDefined();
    expect(tools.write_file).toBeDefined();
  });

  it("workspace 缺失时降级进程内默认沙箱（不抛错）", () => {
    const tools = getPptTools({
      appId: "ppt",
      sessionId: "fallback-sess",
      mode: "direct",
    }) as Record<string, unknown>;
    expect(tools.read_file).toBeDefined();
  });
});

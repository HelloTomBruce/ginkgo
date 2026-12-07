import { describe, it, expect } from "vitest";
import type { AppServerContext } from "@ginkgolab/app-sdk";
import { getPptTools } from "./index";

/**
 * 装配契约：preset/permission 与 prompt 工具说明段同源判定
 * （plan → readonly 只读档且不装配 compile_deck；execute/direct → full 全量档）。
 * getPptTools 为 async（diagram 工具工厂异步装配），一律 await。
 */

/** plan 档基线只读面：只读沙箱三件套 + 流程工具（恒在） */
const PLAN_BASELINE = [
  "deck_status",
  "list_dir",
  "read_file",
  "request_build_permission",
  "validate_deck",
] as const;

/** diagram 只读面（核心校验/规范链路零 Python，恒在）；diagram_import 依赖 python3 探测（可选） */
const PLAN_DIAGRAM_READONLY = ["diagram_check", "diagram_get_spec", "diagram_list_types"] as const;
const PLAN_ALLOWED = new Set<string>([...PLAN_BASELINE, ...PLAN_DIAGRAM_READONLY, "diagram_import"]);

function ctxOf(
  mode: AppServerContext["mode"],
  confirm?: boolean
): AppServerContext {
  return {
    appId: "ppt",
    sessionId: "test-sess-ppt-1",
    mode,
    ...(confirm ? { confirm } : {}),
    workspace: { appId: "ppt", sandboxDir: "/tmp/ginkgo-ppt-tools-test" },
  };
}

describe("getPptTools 沙箱与编译工具装配", () => {
  it("plan 模式只装配只读工具（read_file/list_dir，无写/命令/编译）", async () => {
    const tools = (await getPptTools(ctxOf("plan"))) as Record<string, unknown>;

    expect(tools.read_file).toBeDefined();
    expect(tools.list_dir).toBeDefined();
    expect(tools.request_build_permission).toBeDefined();
    expect(tools.write_file).toBeUndefined();
    expect(tools.edit_file).toBeUndefined();
    expect(tools.run_command).toBeUndefined();
    // 安全默认：plan 档不装配确定性编译工具
    expect(tools.compile_deck).toBeUndefined();
  });

  it("plan 模式工具集完备性：基线只读面 + diagram 只读面恒在，白名单外的新增写入面都会被拦下", async () => {
    const tools = (await getPptTools(ctxOf("plan"))) as Record<string, unknown>;
    const keys = Object.keys(tools).sort();
    // 基线 + diagram 只读面必须恒在（diagram_import 依赖 python3 探测，不作必含断言）
    for (const k of [...PLAN_BASELINE, ...PLAN_DIAGRAM_READONLY]) {
      expect(keys, `plan 档缺少只读工具 ${k}`).toContain(k);
    }
    // 白名单锁：出现的每个键都必须是已知只读面（任何新增写入面在此暴露）
    for (const k of keys) {
      expect(PLAN_ALLOWED.has(k), `plan 档出现白名单外工具 ${k}`).toBe(true);
    }
    // 流程工具在 plan 档可用：状态投影 + 草稿校验（均只读、确定性）
    expect(tools.deck_status).toBeDefined();
    expect(tools.validate_deck).toBeDefined();
  });

  it("deck_status 按请求模式取 nextAction 文案（plan 档不指引未装配的编译工具）", async () => {
    const planTools = (await getPptTools(ctxOf("plan"))) as Record<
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

  it("build + confirm 装配全量沙箱工具与 compile_deck / generate_image / diagram 面板", async () => {
    const tools = (await getPptTools(ctxOf("build", true))) as Record<string, unknown>;

    expect(tools.read_file).toBeDefined();
    expect(tools.write_file).toBeDefined();
    expect(tools.edit_file).toBeDefined();
    expect(tools.run_command).toBeDefined();
    expect(tools.list_dir).toBeDefined();
    expect(tools.compile_deck).toBeDefined();
    expect(tools.generate_image).toBeDefined();
    // diagram 写面：full 档装配 diagram_export（不依赖 python3，环境无关）
    expect(tools.diagram_export).toBeDefined();
    // 流程工具全模式装配（与 prompt 流程与校验工具段同源）
    expect(tools.deck_status).toBeDefined();
    expect(tools.validate_deck).toBeDefined();
  });

  it("build 直接轮与确认轮同档（全量）", async () => {
    const tools = (await getPptTools(ctxOf("build"))) as Record<string, unknown>;
    expect(tools.compile_deck).toBeDefined();
    expect(tools.write_file).toBeDefined();
  });

  it("workspace 缺失时降级进程内默认沙箱（不抛错）", async () => {
    const tools = (await getPptTools({
      appId: "ppt",
      sessionId: "fallback-sess",
      mode: "build",
    })) as Record<string, unknown>;
    expect(tools.read_file).toBeDefined();
  });
});

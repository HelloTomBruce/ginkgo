import path from "node:path";
import { z } from "zod";
import { zodTool } from "@ginkgolab/harness-core";
import {
  toolFailure,
  type AppServerContext,
  type AppWorkspaceContext,
} from "@ginkgolab/app-sdk";
import { createSandboxTools } from "@ginkgolab/sandbox";
import { compileDeckInSandbox } from "./compileDeck";
import { buildGenerateImageTool } from "./imageGen";
import { dispatchPptAction } from "./dispatchAction";
import { pptDeliverable } from "../deliverable";
import { DEFAULT_SPEC_PATH } from "../pptSpec";

export { dispatchPptAction };

/**
 * 演示工坊的交付物契约（纯数据定义在 ../deliverable，同构模块）——
 * 此处 re-export 供宿主经 AppServerContract.deliverable 声明式消费。
 */
export { pptDeliverable };

/**
 * 演示工坊的沙箱与编译工具装配（运行时实现，仅服务端经 `@ginkgolab/app-ppt/server`
 * 入口消费——宿主组合根 runtimeServers 注入；不得进应用包主入口，否则 Node
 * 内置模块与 pptxgenjs 泄漏进客户端 bundle）。
 *
 * 1. 消费平台 ginkgo-sandbox 能力包（explorer 预设 = read/edit/write/bash + list_dir），
 *    不自研「看板式」领域 API——agent 用原子文件工具自由操作 spec；
 * 2. compile_deck 是唯一的领域工具：确定性编译（零 LLM），仅在 full 权限档装配，
 *    与 prompt 工具说明段同源判定（permission 派生自同一 ctx.mode）。
 */

/**
 * 工作区根目录（仅作 `ctx.workspace` 缺失时的兜底）。
 * 应用包禁止 import 宿主模块，经环境变量契约对齐存储根（同 app-general 约定）。
 */
function resolveWorkspaceRoot(appDir: string): string {
  const explicit =
    process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
  if (explicit) return path.join(path.resolve(explicit), "data", "workspaces", appDir);
  const resolved = process.env.GINKGO_RESOLVED_HOME?.trim();
  if (resolved) return path.join(path.resolve(resolved), "data", "workspaces", appDir);
  return path.join(process.cwd(), "data", "workspaces", appDir);
}

function resolveSandboxDir(ctx: AppServerContext | AppWorkspaceContext): string {
  return (
    (ctx as AppServerContext).workspace?.sandboxDir ||
    path.join(resolveWorkspaceRoot("ppt"), ctx.sessionId || "default")
  );
}

function buildCompileDeckTool(sandboxDir: string) {
  return zodTool({
    description:
      "把沙箱内的幻灯片 slide-spec 编译为产物三件套：spec 保持不变，生成可在浏览器放映的 " +
      ".html 与可在 PowerPoint/WPS 中打开继续编辑的 .pptx。spec 修改后必须调用本工具重新编译，" +
      "编译成功返回产物路径与页数；spec 校验失败会返回错误清单，按清单修正后重试。",
    parameters: z.object({
      specPath: z
        .string()
        .optional()
        .describe(`spec 文件在沙箱内的相对路径，缺省 ${DEFAULT_SPEC_PATH}`),
    }),
    execute: async ({ specPath }) => {
      try {
        return await compileDeckInSandbox(sandboxDir, specPath || DEFAULT_SPEC_PATH);
      } catch (err) {
        // AbortError 必须透传（取消语义优先于错误收敛）
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "compile_deck",
          err instanceof Error ? err.message : String(err)
        );
      }
    },
  });
}

export function getPptTools(ctx: AppServerContext) {
  const sandboxDir = resolveSandboxDir(ctx);
  const permission = ctx.mode === "plan" ? "readonly" : "full";

  const sandboxTools = createSandboxTools({
    sandboxDir,
    preset: "explorer",
    permission,
  });

  const tools: Record<string, unknown> = { ...sandboxTools };
  // 与 prompt 工具说明段同源：只有 full 档装配写面工具（plan 只读，不宣称不装配）
  if (permission === "full") {
    tools.compile_deck = buildCompileDeckTool(sandboxDir);
    // 配图创建：SVG 矢量描述 → PNG（零外部环境依赖，不依赖用户 Python）
    tools.generate_image = buildGenerateImageTool(sandboxDir);
  }
  return tools;
}

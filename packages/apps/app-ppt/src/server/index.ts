import path from "node:path";
import { z } from "zod";
import { zodTool } from "@ginkgolab/harness-core";
import {
  toolFailure,
  type AppHealthCheckResult,
  type AppServerContext,
  type AppWorkspaceContext,
} from "@ginkgolab/app-sdk";
import { createSandboxTools } from "@ginkgolab/sandbox";
import {
  checkDiagramHealth,
  createDiagramTools,
  type DiagramToolsPackage,
} from "@ginkgolab/diagram";
import { compileDeckInSandbox } from "./compileDeck";
import { buildGenerateImageTool } from "./imageGen";
import { dispatchPptAction } from "./dispatchAction";
import { inspectDeckStage, validateDeckInSandbox } from "./deckStage";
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
 *    与 prompt 工具说明段同源判定（permission 派生自同一 ctx.mode）；
 * 3. 消费平台 ginkgo-diagram 能力包（出版级示意图）：核心校验/导出链路零 Python，
 *    diagram_import 为可选增强，工厂内部探测 python3 决定是否装配。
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

function buildDeckStatusTool(sandboxDir: string, permission: "readonly" | "full") {
  return zodTool({
    description:
      "查看演示工作流当前阶段与下一步建议。状态从沙箱事实推导（spec 内容 + 产物 freshness），" +
      "不依赖对话记忆——不确定下一步、续接旧任务、或需要确认进度时调用。返回 stage/进度/产物状态/issues 清单/nextAction。",
    parameters: z.object({
      specPath: z
        .string()
        .optional()
        .describe(`spec 文件在沙箱内的相对路径，缺省 ${DEFAULT_SPEC_PATH}`),
    }),
    execute: async ({ specPath }) => {
      try {
        // nextAction 按当前权限档取文案——只读模式不指引未装配的编译工具
        return await inspectDeckStage(sandboxDir, specPath || DEFAULT_SPEC_PATH, permission);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure("deck_status", err instanceof Error ? err.message : String(err));
      }
    },
  });
}

function buildValidateDeckTool(sandboxDir: string) {
  return zodTool({
    description:
      "校验沙箱内 slide-spec 的结构合法性（确定性校验，零产物成本）：布局/模板槽位/图表数据/notes 等清单式返回；" +
      "layouts 存在时返回刷新的 previewDsl（版式微调无需编译即可获得权威预览）。配图文件缺失不阻断（编译时才要求存在）。" +
      "**填充阶段的每次编辑后调用本工具自修——编译（compile_deck）只在交付时执行一次**。",
    parameters: z.object({
      specPath: z
        .string()
        .optional()
        .describe(`spec 文件在沙箱内的相对路径，缺省 ${DEFAULT_SPEC_PATH}`),
    }),
    execute: async ({ specPath }) => {
      try {
        return await validateDeckInSandbox(sandboxDir, specPath || DEFAULT_SPEC_PATH);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw err;
        return toolFailure(
          "validate_deck",
          err instanceof Error && err.message.includes("越出沙箱")
            ? err.message
            : `spec 读取失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
  });
}

function buildCompileDeckTool(sandboxDir: string) {
  return zodTool({
    description:
      "把沙箱内的幻灯片 slide-spec 编译为产物三件套：spec 保持不变，生成可在浏览器放映的 " +
      ".html 与可在 PowerPoint/WPS 中打开继续编辑的 .pptx。**交付时调用**（页面全部完成、或用户明确要求导出/预览产物）——" +
      "填充过程中的编辑用 validate_deck 校验即可，无需反复编译；交付前若 spec 有改动，本工具必须重跑一次（否则产物过期）。" +
      "spec 含 layouts 版式库时，返回的 previewDsl 字段是版式预览的对话渲染代码——" +
      "原样粘贴到回复即可请用户确认版式（禁止手写或改动参数，否则预览与产物不一致）。",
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

export async function getPptTools(ctx: AppServerContext) {
  const sandboxDir = resolveSandboxDir(ctx);
  const permission = ctx.mode === "plan" ? "readonly" : "full";

  const sandboxTools = createSandboxTools({
    sandboxDir,
    preset: "explorer",
    permission,
  });

  // 出版级示意图能力包（L2 @ginkgolab/diagram）：readonly 档工厂内部不装配
  // diagram_export（能力边界 = 工具集，与 prompt 同源不宣称）。
  let diagramPkg: DiagramToolsPackage | null = null;
  try {
    diagramPkg = await createDiagramTools({
      workspaceDir: sandboxDir,
      sessionId: ctx.sessionId,
      appId: "ppt",
      permissionLevel: permission,
    });
  } catch (err: unknown) {
    // 资产缺失等装配异常不应拖垮整个工具面：仅失去 diagram_* 能力。
    // 但必须留痕——编程错误（schema 笔误、options 形态错）也会走到这里，
    // 静默吞掉会让工具无声消失而 health 仍报 ready（与 app-general 同一评审教训）。
    console.warn(
      "[app-ppt] diagram 工具装配失败，本会话无 diagram_* 能力：",
      err instanceof Error ? err.message : err
    );
    diagramPkg = null;
  }

  const tools: Record<string, unknown> = { ...sandboxTools };
  // 流程与校验工具：只读、确定性，任意模式装配（plan 档可查阶段/校验草稿）
  tools.deck_status = buildDeckStatusTool(sandboxDir, permission);
  tools.validate_deck = buildValidateDeckTool(sandboxDir);
  // 与 prompt 工具说明段同源：只有 full 档装配写面工具（plan 只读，不宣称不装配）
  if (permission === "full") {
    tools.compile_deck = buildCompileDeckTool(sandboxDir);
    // 配图创建：SVG 矢量描述 → PNG（零外部环境依赖，不依赖用户 Python）
    tools.generate_image = buildGenerateImageTool(sandboxDir);
  }
  return {
    ...tools,
    ...(diagramPkg?.tools ?? {}),
  };
}

/**
 * 演示工坊健康自检（diagram 能力就绪度上报，与 app-general 同构）。
 *
 * diagram 的完整能力边界依赖运行时探测：python3（图源导入增强）与 sharp
 * （PNG 光栅化——同时是 compile_deck 嵌图依赖）。python 不可用只降级导入
 * （healthy 保持 true）；sharp 或能力包资产缺失按契约上报。
 */
export async function checkPptHealth(): Promise<AppHealthCheckResult> {
  const health = await checkDiagramHealth();
  if (!health.ok) {
    return {
      healthy: false,
      status: "missing_deps",
      missingCapabilities: ["diagram"],
      remediationGuide:
        health.detail ?? "示意图能力包资产缺失，请重新安装 @ginkgolab/diagram",
    };
  }
  if (!health.pngRasterizer) {
    // app-ppt 语境下 sharp 是 compile_deck 的硬依赖（配图预裁剪 / diagram 页
    // 光栅化均经模块顶层静态 import）：动态探测失败 = 依赖安装损坏，交付编译
    // 必然失败——按不健康上报而非降级（能力包自身语境 sharp 才是可选）
    return {
      healthy: false,
      status: "missing_deps",
      missingCapabilities: ["sharp"],
      remediationGuide:
        "sharp 不可用（compile_deck 的配图预裁剪与 diagram 页光栅化均依赖），请重装依赖",
    };
  }
  const notes: string[] = [];
  if (!health.pythonImport) {
    notes.push(
      "未检测到 python3：图源导入（Mermaid/draw.io/Excalidraw/PlantUML → IR）已停用，核心画图与校验不受影响"
    );
  }
  return {
    healthy: true,
    status: notes.length > 0 ? "degraded" : "ready",
    message: notes.length > 0 ? notes.join("；") : undefined,
  };
}

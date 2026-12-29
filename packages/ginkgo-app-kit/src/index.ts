/**
 * @ginkgolab/app-kit · 能力工具组合器（S1，docs/iteration-plan-v0.5.md §4.1）
 *
 * L2 **聚合位**：全仓唯一允许 import 全部能力包的包（架构边界 K2 白名单单向：
 * kit → 能力包合法；能力包之间、能力包 → kit 均禁止）。消费方（应用包）在
 * server.getTools 接缝内调用 composeCapabilityTools，获得**预接线**的工具集：
 * 会话作用域（browser sessionId 隔离）、沙箱目录（ctx.workspace 注入）、权限档
 * （跟随会话模式或 spec 强制）、prompt 段（与工具集**同源派生**——装了什么工具
 * 才说什么话，杜绝两处手写漂移）、toolPermissions 建议（default-deny 门禁消费）。
 *
 * v1 范围（刻意不含 datasources）：requiresDataTools 类应用的深域装配（schema
 * 摘要、跨源映射、语义层）继续应用自持；第二个数据类应用出现且装配形状收敛后
 * 再评估（iteration-plan §6）。
 *
 * spec 契约在 L0（`@ginkgolab/app-sdk` contracts/kit.ts）——组合器实现可被替换，
 * 规格不变。
 */
import type {
  AppPermission,
  AppServerContext,
  CapabilityToolsetSpec,
  ComposedToolset,
} from "@ginkgolab/app-sdk";
import {
  createSandboxTools,
  permissionForMode,
  sandboxToolsPromptSection,
} from "@ginkgolab/sandbox";
import { createBrowserTools } from "@ginkgolab/browser";
import {
  createWebTools,
  webToolsPromptSection,
  type WebSearchConfig,
} from "@ginkgolab/web";
import {
  createDiagramTools,
  type DiagramBrandPreset,
  type DiagramToolsPackage,
} from "@ginkgolab/diagram";
import { buildDiagramPromptSection } from "@ginkgolab/diagram/prompts";

/** 组合可选透传项（应用特有配置不进 spec 契约，走 extras） */
export interface ComposeExtras {
  /** web_search 搜索后端配置；缺省不装配 web_search（能力边界 = 工具集） */
  webSearch?: WebSearchConfig;
  /** run_command 子进程额外环境变量（白名单之上的显式放行，如 GITHUB_TOKEN） */
  sandboxEnv?: Record<string, string>;
  /** diagram 品牌皮肤预设（缺省 ginkgo） */
  diagramBrandPreset?: DiagramBrandPreset;
}

/** spec 需要沙箱但 ctx.workspace 缺失的失配报错（装配期暴露，不静默降级） */
function requireSandboxDir(ctx: AppServerContext): string {
  const sandboxDir = ctx.workspace?.sandboxDir;
  if (!sandboxDir) {
    throw new Error(
      "[app-kit] spec 请求了 sandbox/browser/diagram，但 ctx.workspace 缺失——" +
        "请在应用 server 契约声明 needsWorkspace: true（spec 与声明失配）"
    );
  }
  return sandboxDir;
}

export async function composeCapabilityTools(
  ctx: AppServerContext,
  spec: CapabilityToolsetSpec,
  extras: ComposeExtras = {}
): Promise<ComposedToolset> {
  const tools: Record<string, unknown> = {};
  const sections: string[] = [];
  const toolPermissions: Record<string, AppPermission> = {};
  /** 会话档位（plan → readonly / build → full）；spec 显式 "readonly" 可强制覆盖 */
  const modeLevel = permissionForMode(ctx.mode);  // ── sandbox ─────────────────────────────────────────────────────────────
  if (spec.sandbox) {
    const sandboxDir = requireSandboxDir(ctx);
    const permission = spec.sandbox === "readonly" ? "readonly" : modeLevel;
    Object.assign(
      tools,
      createSandboxTools({
        sandboxDir,
        permission,
        ...(extras.sandboxEnv ? { env: extras.sandboxEnv } : {}),
      })
    );
    sections.push(sandboxToolsPromptSection(permission));
    toolPermissions["run_command"] = "shell.execute";
    toolPermissions["write_file"] = "workspace.write";
    toolPermissions["edit_file"] = "workspace.write";
    toolPermissions["checkpoint"] = "workspace.write";
    toolPermissions["read_file"] = "workspace.read";
    toolPermissions["list_dir"] = "workspace.read";
    toolPermissions["request_build_permission"] = "workspace.read";
  }

  // ── browser ─────────────────────────────────────────────────────────────
  if (spec.browser) {
    const sandboxDir = requireSandboxDir(ctx);
    const permissionLevel = spec.browser === "readonly" ? "readonly" : modeLevel;
    const browserPkg = createBrowserTools({
      sessionId: ctx.sessionId || "default",
      workspaceDir: sandboxDir,
      permissionLevel,
      toolset: spec.browser === "all" ? "all" : "core",
      headless: true,
    });
    Object.assign(tools, browserPkg.tools);
    sections.push(browserPkg.promptSection);
    // 浏览器自动化 = 出网能力（截图/下载已落沙箱工作区，写面由 sandbox 档承载）
    for (const name of browserPkg.toolNames) {
      toolPermissions[name] = "network.outbound";
    }
  }

  // ── diagram ─────────────────────────────────────────────────────────────
  if (spec.diagram) {
    const sandboxDir = requireSandboxDir(ctx);
    let diagramPkg: DiagramToolsPackage | null = null;
    try {
      diagramPkg = await createDiagramTools({
        workspaceDir: sandboxDir,
        sessionId: ctx.sessionId,
        appId: ctx.appId,
        permissionLevel: modeLevel,
      });
    } catch (err: unknown) {
      // 资产缺失等装配异常不拖垮整个工具面（与 app-general 参考实现同一纪律）：
      // 仅失去 diagram_* 能力，但必须留痕——静默吞掉会让工具无声消失。
      console.warn(
        "[app-kit] diagram 工具装配失败，本会话无 diagram_* 能力：",
        err instanceof Error ? err.message : err
      );
    }
    if (diagramPkg) {
      Object.assign(tools, diagramPkg.tools);
      // diagram 导出产物落沙箱工作区：写面权限
      for (const name of diagramPkg.toolNames) {
        toolPermissions[name] = "workspace.write";
      }
      sections.push(
        buildDiagramPromptSection({
          permissionLevel: modeLevel,
          ...(extras.diagramBrandPreset
            ? { brandPreset: extras.diagramBrandPreset }
            : {}),
        })
      );
    }
  }

  // ── web ─────────────────────────────────────────────────────────────────
  if (spec.web) {
    const webTools = createWebTools(extras.webSearch ? { search: extras.webSearch } : {});
    Object.assign(tools, webTools);
    sections.push(webToolsPromptSection({ hasSearch: "web_search" in webTools }));
    for (const name of Object.keys(webTools)) {
      toolPermissions[name] = "network.outbound";
    }
  }

  return {
    tools,
    promptSection: sections.join("\n\n"),
    toolPermissions,
  };
}

/**
 * 静态建议映射快照（A5/评审 R6）：快照本体已上移 L0
 * （`@ginkgolab/app-sdk` contracts/kit.ts 的 `KIT_SUGGESTED_TOOL_PERMISSIONS`——
 * dev/install 双形态 server 契约只能经 L0 共享，workspace 主入口 client-safe
 * 不能 import 本包）。此处仅转发保持消费方 import 稳定；parity 测试锁定
 * 「组合器运行时输出 ⊆ 快照且值一致」。
 */
export { KIT_SUGGESTED_TOOL_PERMISSIONS as suggestedToolPermissions } from "@ginkgolab/app-sdk";

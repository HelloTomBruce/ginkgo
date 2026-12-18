import type { AppServerContext } from "@ginkgolab/app-sdk";

/**
 * 应用服务端契约（领域逻辑全自持）。
 * catalog: server.* —— 全量接缝见 `ginkgo capabilities`（kind=server-seam）。
 *
 * 扩展点（按需添加）：
 * - getTools：应用工具集（建议用 @ginkgolab/harness-core 的 zodTool 构造；
 *   plan 档有副作用的工具标 mutating: true）；
 * - toolPermissions：工具 → 权限映射（配合 manifest.permissions，default deny）；
 * - httpHandlers：应用自有 REST 路由面（挂 /api/apps/<appId>/ 命名空间）；
 * - listArtifacts / refreshArtifact：产物协议；
 * - healthCheck / checkEnvironment：外部依赖探测；
 * - deliverable / onTaskFinish：终态与收尾；
 * - needsWorkspace：声明后宿主注入沙箱上下文（ctx.workspace）。
 */
export const appServer = {
  // 领域 System Prompt：应用自治（平台只强制追加注入防御段，勿重复内联）。
  // ctx 携带 mode/confirm/workspace/locale 等运行时上下文，可按档位差异化
  buildSystemPrompt: (ctx: AppServerContext) =>
    "你是「__APP_NAME__」——基于 Ginkgo 应用模板创建的助手。" +
    `当前档位：${ctx.mode ?? "build"}；回答保持简洁、结构化。`,

  async dispatchAction(action: string, payload: Record<string, unknown>) {
    // 工作台/设置面板发来的动作在这里分发（命令分发模式），返回值直接 JSON 回包
    if (action === "ping") {
      return { ok: true, action, payload };
    }
    return { ok: false, error: `unknown action: ${action}` };
  },
};

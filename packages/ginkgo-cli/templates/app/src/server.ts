import {
  EXECUTION_POLICY_VERSION,
  defineTool,
  defineTools,
  type AppActionContext,
  type AppHttpHandler,
  type AppPermission,
  type AppServerContext,
  type AppToolsContext,
  type ExecutionPolicy,
} from "@ginkgolab/app-sdk";
import { createAppStorage } from "@ginkgolab/app-sdk/storage";
import { z } from "zod";
import { appManifest } from "./manifestMeta";

/**
 * 应用服务端契约（领域逻辑全自持）。
 * catalog: server.* —— 全量接缝见 `ginkgo capabilities`（kind=server-seam）。
 *
 * 本文件是「双面最小 conformance 示例」的服务端面，覆盖：
 * - 四接缝最小实现：buildSystemPrompt / getTools / dispatchAction / httpHandlers；
 * - 权限与执行策略**四声明成对齐全**（接入指南 §4.9 + RFC-2 §10.2 声明样式）：
 *     ① manifest.permissions（见 manifestMeta.ts）
 *     ② server.toolPermissions（工具 → 权限，未登记 = default deny 丢弃）
 *     ③ server.actionPolicies（actionName → ExecutionPolicy，词汇镜像 ②）
 *     ④ httpHandlers[].policy（每路由一份 ExecutionPolicy，单一声明点）
 * - warn 遥测出口最小示例（AppToolsContext 接缝；DEC-1798186520574③ 裁决挂钩）。
 *
 * 其他按需扩展点（本模板未演示）：
 * - listArtifacts / refreshArtifact：产物协议；
 * - healthCheck / checkEnvironment：外部依赖探测；
 * - deliverable / onTaskFinish：终态与收尾；
 * - needsWorkspace：声明后宿主注入沙箱上下文（ctx.workspace）。
 */

// ===== 执行策略命名常量（RFC-2 §10.2 声明样式：字面段先于路由/动作表） =====
// policyVersion 一律引用平台常量 EXECUTION_POLICY_VERSION（词汇代际唯一合法值；
// 硬编码数字会在平台代际演进时静默失配为 policy-invalid）。

/** Plan 档安全（read-only）+ Build 档放行：纯读动作/路由用 */
const PLAN_SAFE: ExecutionPolicy = {
  policyVersion: EXECUTION_POLICY_VERSION,
  sideEffect: "read-only",
  modeScopes: ["plan", "build"],
};

/** 仅 Build 档 + 写副作用：app.storage 属写能力权限（F6.5 词汇层验证），不可进 plan */
const BUILD_ONLY_MUTATING: ExecutionPolicy = {
  policyVersion: EXECUTION_POLICY_VERSION,
  sideEffect: "mutating",
  modeScopes: ["build"],
  requiredPermissions: ["app.storage"],
};

// ===== 应用私有存储（S2：ctx.storage 注入通道 / httpHandlers 自持声明两形态） =====

/** 单文档 JSON collection（路径监狱 data/apps/<appId>/notes.json，原子写） */
type NoteEntry = { text: string; createdAt: string };

function notesCollection() {
  return createAppStorage({ appId: appManifest.id }).collection<NoteEntry[]>("notes");
}

// ===== 工具集（getTools 接缝；工具名即 toolPermissions 的键，两处成对勿拆） =====

/**
 * 最小示例工具：把一条备忘追加到应用私有存储。
 * 零领域语义占位——领域应用改造成自己的工具时保留「声明成对」纪律即可。
 *
 * **C1 类型推导**：defineTool 让 execute 入参从 zod schema 自动推导
 * （只写一遍 schema；args 有补全，拼错编译期红）。运行时解析语义由宿主
 * 工具管道保证（AI SDK 接受 zod inputSchema）。
 */
const appendNoteTool = defineTool({
  description: "把一条备忘追加到本应用的私有存储，返回当前备忘总数。",
  inputSchema: z.object({
    text: z.string().describe("备忘内容（一句以内）"),
  }),
  execute: async ({ text }) => {
    const notes = (await notesCollection().get()) ?? [];
    notes.push({ text, createdAt: new Date().toISOString() });
    await notesCollection().set(notes);
    return { ok: true, total: notes.length };
  },
});

export const appServer = {
  // 领域 System Prompt：应用自治（平台只强制追加注入防御段，勿重复内联）。
  // ctx 携带 mode/confirm/workspace/locale 等运行时上下文，可按档位差异化。
  // 注意：本通道不注入 warn（warn 仅 getTools 通道，见 AppToolsContext 契约）。
  buildSystemPrompt: (ctx: AppServerContext) =>
    "你是「__APP_NAME__」——基于 Ginkgo 应用模板创建的助手。" +
    `当前档位：${ctx.mode ?? "build"}；回答保持简洁、结构化。` +
    "你可以用 notes_append 工具帮用户记录备忘。" +
    "需要展示结论卡片时，用 ```ginkgo 围栏产出 UiSpec（模板已注册 InsightBox 组件：title/content 两属性）。",

  /**
   * 应用工具集（AppToolsContext 接缝）。
   *
   * **warn 遥测示例（DEC-1798186520574③）**：宿主仅在本通道注入可选
   * `ctx.warn`（AppToolsContext 扩展字段；buildSystemPrompt 通道不注入）。
   * 装配期发现「声明与注入不一致」等配置/依赖异常时经此入平台遥测事件流
   * （type: "warn"）——不抛断、不阻塞装配，用户可在遥测面板看到告警。
   */
  getTools: (ctx: AppToolsContext) => {
    if (!ctx.storage) {
      ctx.warn?.(
        "template.storage-channel-missing",
        "manifest 已声明 app.storage 但本轮未注入 ctx.storage——请检查权限握手结果与宿主版本"
      );
    }
    // 返回的工具名必须逐个登记进下方 toolPermissions（未登记 = default deny 丢弃）
    // C1：defineTools 记录键级类型（恒等；产物兼容本接缝返回签名）
    // 工具单测示范（@ginkgolab/app-sdk/testing 桩——simulateToolGate 模拟宿主
    // default-deny 剥离语义，快速反馈；执法点在宿主，发布前仍须 ginkgo app
    // verify。用法示例见包内 testing.test.ts 与接入指南能力消费段）。
    // ⚠️ 本文件被 app verify 源码扫描（含注释内的 toolPermissions 字面量）——
    // 示例请勿写具体权限键值，避免与 manifest.permissions 一致性校验冲突。
    return defineTools({ notes_append: appendNoteTool });
  },

  /**
   * ② 工具 → 所需权限显式声明（权限模型 v2 · strict default-deny，指南 §4.9）。
   * 与 manifest.permissions 成对生效：宿主按此映射过滤工具集，未声明的工具
   * 一律丢弃（default deny）。所需权限必须 ⊆ manifest.permissions。
   */
  toolPermissions: {
    notes_append: "app.storage",
  } satisfies Record<string, AppPermission>,

  /**
   * ③ actionName → ExecutionPolicy 显式声明（RFC-2 F4.9；词汇镜像 toolPermissions）。
   * 未登记 action：Plan 档按 policy-missing 拒（fail-closed），Build 档按 grants 判定。
   * 读动作（ping）Plan/Build 双档放行；写动作（notes_clear）仅 Build——Plan 档
   * 命中会按 mode-not-allowed 拒并由 UI 引导切换 Build。
   */
  actionPolicies: {
    ping: PLAN_SAFE,
    notes_clear: BUILD_ONLY_MUTATING,
  },

  /**
   * 动作分发网关（RPC 通道）：工作台/设置面板发来的动作在这里分发，
   * 返回值直接 JSON 回包（宿主通用网关 /api/apps/<appId>/action 转发）。
   *
   * ctx.execution = 宿主 evaluator 决策（RFC-2 F4.6 应用侧唯一透出口）：
   * allowed=false 的调用在分发前置 gate 已被拒，应用侧不会收到本 ctx；
   * 需要审计时可消费 trustClass / grants。
   */
  async dispatchAction(action: string, payload: Record<string, unknown>, ctx: AppActionContext) {
    if (action === "ping") {
      return { ok: true, action, payload, mode: ctx.mode ?? "build" };
    }
    if (action === "notes_clear") {
      // 写类动作（BUILD_ONLY_MUTATING）：Plan 档在宿主 evaluator 处已被拒，
      // 到达此处即 Build 授权放行
      await notesCollection().set([]);
      return { ok: true };
    }
    return { ok: false, error: `unknown action: ${action}` };
  },

  /**
   * ④ 应用自有 HTTP 路由面：宿主单文件 catch-all（/api/apps/<appId>/<pattern>）
   * 做门禁与路由匹配后分发。每路由一份 policy（单一声明点，RFC-2 §10.2 样式）；
   * 旧 scope 字段已 deprecated——新声明一律写 policy。
   */
  httpHandlers: [
    {
      method: "GET",
      pattern: "notes",
      policy: { ...PLAN_SAFE, requiredPermissions: ["app.storage"] },
      handler: async () => {
        const notes = (await notesCollection().get()) ?? [];
        return Response.json({ ok: true, total: notes.length, notes });
      },
    } satisfies AppHttpHandler,
  ],
};

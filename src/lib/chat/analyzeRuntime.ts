import fs from "node:fs/promises";
import {
  buildGenericSummaryPrompt,
  createAnalyzeHandler,
  type AnalyzeHandlerOptions,
  type NormalizedTurn,
  type SessionContextMeta as LlmSessionContextMeta,
} from "@ginkgolab/llm";
import {
  probeV2,
  type AppServerContext,
  type AppSessionContextChannel,
  type AppSessionContextMeta,
  type AppSessionContextUpdateResult,
} from "@ginkgolab/app-sdk";
import { channelsFor, resolveMcpToolFace } from "@/lib/apps/appContextChannels";
import {
  compositeSink,
  createConsoleSink,
  createMetricsSink,
  ModelPricingTable,
} from "@ginkgolab/harness-core";
import { getMcpManager, loadMcpServers } from "@/lib/mcpStore";
import {
  partitionContextKeys,
  SESSION_HOST_CONTEXT_KEYS,
  sessionStore,
} from "@/lib/sessionStore";
import { appRegistry, DEFAULT_APP_ID } from "@/lib/apps/registry";
import { gateAppTools } from "@/lib/apps/permissionGate";
import { resolveRuntimeServer } from "@/lib/apps/runtimeServers";
import {
  resolveWorkspaceForSession,
  resolveSafeWorkspacePath,
} from "@/lib/workspaceResolver";
import {
  getModelPricingFile,
  getTokenizerConfigFile,
} from "@/lib/storagePaths";

/**
 * analyze 编排组合根（宿主胶水，唯一装配点）。
 *
 * 职责：把 `/api/analyze`、`/api/metrics`、`/api/usage` 三个薄壳路由共享的
 * **同一份** handler 实例与指标 sink 收敛到一处——此前 metrics/usage 路由横向
 * import analyze 路由的 POST（运行时出口挂载在 handler 函数对象上），兄弟路由
 * 互相耦合违反 API 薄壳化原则；现在路由只 import 本模块，横向依赖归零。
 *
 * llm 侧零改动：streamHub / costLedger / isSessionRunning / abortSession 仍由
 * attachRuntimeExports 挂载在返回的 handler 函数对象上（reshaping 归 llm 包另行排期）。
 */

/**
 * WS-10 鉴权接缝桩：当前应用无成熟认证体系，开发模式全部放行并归入匿名租户
 * "anon"（与包内未注入 authenticate 的缺省行为完全等价）；
 * 接入真实认证体系（API key 校验 / 会话 cookie）后替换此实现。
 * 注意：真实认证落地时 GET 探针与 /api/usage 需同步传入同一租户解析结果
 * （否则跨租户任务在探针上静默不可见）。
 */
console.warn(
  "[llm] authenticate 未接入真实认证体系：开发模式放行，全部请求归入匿名租户（进程级提示一次）"
);
const devModeAuthenticate = async () => ({ principal: "anon" });

// A3 工具面告警去重（进程级一次性：补授权后不再提示为已知取舍，见 analyzePOST 注释）
const mcpToolsStrippedApps = new Set<string>();

/** WS-13 Prometheus 指标聚合：进程内单例，/api/metrics 刮擦导出 */
export const analyzeMetrics = createMetricsSink();

/**
 * onTaskFinish 宿主转发段 outcome 遥测（TASK-124 · O5 等价 result contract）：
 * T0.4 F6——转发链 fire-and-forget 吞错，坏 hook 无法被发现。本段把「转发是否
 * 送达 + 应用钩子是否执行成功」以 `[hook-outcome]` 前缀结构化 JSON 落日志
 * （ok/ok:false 分别走 stdout/stderr，前缀同构可 grep）；hook 内部失败记录后
 * **重抛**，由 llm 段（finishPipeline，带 runId 的 HOOK_OUTCOME 遥测事件）接力
 * 记录链路终态——两段覆盖 finishPipeline→analyzeRuntime→resolveRuntimeServer
 * 全链，失败不再静默。fire-and-forget 语义保持：本段不阻塞流，异常最终由
 * finishPipeline 的 catch 收口。
 *
 * beforeTerminal/afterTerminal 拆分评估（O5）：当前消费者（analytics pendingPlan
 * 登记 + 组件使用遥测）全部是「流已终结后」的收尾动作，单钩子 + 本 outcome
 * result contract 已覆盖，不做双钩子拆分（D3 纪律，避免过度工程）。
 */
export type TaskFinishEvent = Parameters<
  NonNullable<AnalyzeHandlerOptions["onTaskFinish"]>
>[0];

export function createTaskFinishForwarder(): (
  event: TaskFinishEvent
) => Promise<void> {
  return async (event) => {
    const startedAt = Date.now();
    // runId 在宿主段不可得（AppTaskFinishEvent 契约不携带），以 sessionId/appId
    // 关联 llm 段遥测；契约补 runId 留待后续演进（见待裁决项）。
    const emitOutcome = (ok: boolean, extra: Record<string, unknown>): void => {
      const line = JSON.stringify({
        hook: "onTaskFinish",
        stage: "host-forward",
        appId: event.appId,
        sessionId: event.sessionId ?? null,
        ok,
        ...extra,
        durationMs: Date.now() - startedAt,
      });
      if (ok) console.log(`[hook-outcome] ${line}`);
      else console.warn(`[hook-outcome] ${line}`);
    };
    const appHook = resolveRuntimeServer(event.appId)?.onTaskFinish;
    if (!appHook) {
      // 配置事实留痕：应用未实现 onTaskFinish（如 general），转发正常完成
      emitOutcome(true, { handled: false });
      return;
    }
    try {
      await appHook({
        appId: event.appId,
        sessionId: event.sessionId,
        mode: event.mode,
        confirm: event.confirm,
        finalText: event.finalText,
        // 应用通道 appId 隔离（TASK-123）：转发给应用的 sessions 一律经
        // 收窄包装（apps[appId] 域读写隔离），与 prompt/tools 接缝同语义。
        sessions: event.sessions
          ? scopeAppSessionChannel(event.appId, event.sessions)
          : event.sessions,
      });
      emitOutcome(true, { handled: true });
    } catch (err) {
      emitOutcome(false, {
        handled: true,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  };
}

/**
 * [context-update] funnel 单点（TASK-124 C0-B / TASK-123 命名空间共用）：
 * sessions 通道的写入失败（宿主原始通道 + 应用收窄通道）统一经此处落结构化
 * 遥测（可 grep；ok:false 走 stderr），失败不再静默。channel 字段区分两条
 * 通道：host-raw = llm/客户端原始通道；app-scoped = 应用 appId 隔离通道。
 */
function emitContextUpdateLog(entry: {
  sessionId: string;
  appId: string | null;
  keys: string[];
  ok: boolean;
  reason?: string;
  channel?: "host-raw" | "app-scoped";
  deniedKeys?: string[];
}): void {
  console.warn(`[context-update] ${JSON.stringify(entry)}`);
}

/**
 * 应用通道的底层通道形状（结构化最小面）：宿主原始通道（llm 注入面）与
 * app-sdk AppSessionContextChannel 两条来源都满足。
 */
interface SessionChannelLike {
  getContext(sessionId: string): Promise<unknown>;
  updateContext(
    sessionId: string,
    patch: Record<string, unknown>
  ): Promise<AppSessionContextUpdateResult | void>;
}

/**
 * 应用通道 appId 隔离包装（TASK-123 · O5 键域执法，DEC-1798185079292 收口）：
 * T0.4 §2.2-1 —— 应用（含第三方安装应用）经共享通道今天就能覆写宿主治理键
 * （lastPromptTokens/summary…）冒充平台状态。包装后：
 * - getContext：只返回 context.apps[appId] 域键值（宿主治理键与其他应用域
 *   一律不可见；会话归属应用 ≠ 通道应用时整体不可见——跨 appId 隔离）；
 * - updateContext：patch 触碰宿主治理键 → 结构化拒绝（400 + reason，经
 *   [context-update] funnel 遥测）；其余键收窄落 apps[appId] 域（命名空间
 *   增量写，域内白名单与 64KB 总量预算由存储层执法）。
 * 装配点：resolveAppPrompt / resolveAppTools / onTaskFinish 转发三接缝——
 * llm 内部（turnAssembly/contextProjection/hitl/resumable）仍用原始通道。
 */
export function scopeAppSessionChannel(
  appId: string,
  channel: SessionChannelLike
): AppSessionContextChannel {
  const hostKeySet: ReadonlySet<string> = new Set(SESSION_HOST_CONTEXT_KEYS);
  return {
    async getContext(sessionId) {
      const flat = await channel.getContext(sessionId);
      if (!flat || typeof flat !== "object" || Array.isArray(flat)) {
        return undefined;
      }
      let owner: string | null = null;
      try {
        owner = (await sessionStore.get(sessionId))?.appId ?? null;
      } catch {
        owner = null; // 归属回查失败按隔离处理（fail-closed，不漏读）
      }
      if (owner !== null && owner !== appId) return undefined;
      const scoped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(flat)) {
        if (!hostKeySet.has(key)) scoped[key] = value;
      }
      if (Object.keys(scoped).length === 0) return undefined;
      return scoped as AppSessionContextMeta;
    },
    async updateContext(sessionId, patch) {
      const keys = Object.keys(patch);
      const { hostKeys } = partitionContextKeys(keys);
      if (hostKeys.length > 0) {
        const reason = `400: 应用通道（context.apps.${appId}）不得写宿主治理键（context.host 为平台独占域）: ${hostKeys.join(", ")}`;
        emitContextUpdateLog({
          sessionId,
          appId,
          keys,
          ok: false,
          reason,
          channel: "app-scoped",
          deniedKeys: hostKeys,
        });
        return { ok: false, reason };
      }
      // 非宿主键 → 收窄落本应用域（apps[appId] 子树浅合并）
      return await channel.updateContext(
        sessionId,
        { apps: { [appId]: patch } } as Record<string, unknown>
      );
    },
  };
}

/**
 * 薄壳装配：LLM 编排在 @ginkgolab/llm（领域中立），应用 prompt/工具全部经
 * resolveAppPrompt / resolveAppTools 接缝注入（无 appId 特判：general 的沙箱
 * 工具在应用包内消费 ginkgo-sandbox 能力包装配，宿主只按 needsWorkspace 声明
 * 注入会话沙箱）；analytics 的深度编排（schema 摘要、方法卡、认证口径、跨源
 * 工具）在应用包 server 契约内自治。
 * telemetry：NDJSON console（可 grep）+ 进程内指标聚合双写；接 OTel 时换
 * compositeSink(console, otelSink, analyzeMetrics.sink)。
 */
export const analyzePOST = createAnalyzeHandler({
  authenticate: devModeAuthenticate,
  defaultAppId: DEFAULT_APP_ID,
  mcp: {
    manager: getMcpManager(),
    // A3 工具面门控（详设 security-track-a-plan.md §3.3）：appId 随取数下行，
    // per-app 判定——trust 通道声明即挂载、third-party grants 权威。
    // legacy-warn 迁移档每应用一次性告警；strict 剥离也每应用一次性告警。
    getServers: async (appId: string) => {
      // A3 工具面门控（详设 §3.3 + 评审 C1/R5 修复）：per-app 判定——
      // 未注册 appId strict 剥离（防伪造旁路）；trust 声明即挂载；
      // third-party grants 权威（legacy-warn 迁移档已裁撤，见 decision）。
      // strict 剥离每应用一次性告警（进程级去重；补授权后不再提示为已知取舍）。
      const decision = await resolveMcpToolFace(appId);
      if (!decision.mounted) {
        if (!mcpToolsStrippedApps.has(appId)) {
          mcpToolsStrippedApps.add(appId);
          console.warn(
            `[mcp-tools] 应用 [${appId}] MCP 工具面未挂载（${decision.reason}）——声明/授权 mcp.tools 后启用`
          );
        }
        return [];
      }
      return loadMcpServers();
    },
  },
  // 工具面审批规则取数（A1-a 接线，详设 security-track-a-plan.md §1.4①）：
  // 与 action/HTTP 面（executionGate 调用点）同一取数表达式——审批规则单一
  // 事实来源在应用 client 声明，宿主只搬运不解释。A1-b 的工具审批门消费。
  resolveApprovalRules: (appId) => appRegistry.getEnabled(appId)?.client?.approvalRules,
  sessions: {
    async getContext(sessionId) {
      const record = await sessionStore.get(sessionId);
      // 投影面零改动（TASK-123）：record.context 是存储层的扁平合并投影
      // （host 键 + apps[record.appId] 键）。类型桥：宿主 pendingPlan 契约已
      // 同步 `| null`（DEC-1798185257155③ null=清除），llm 层同键一行同步属
      // 越界文件未动（待裁决项）——运行时形状一致，此处显式桥接。
      return record?.context as LlmSessionContextMeta | undefined;
    },
    async updateContext(sessionId, patch) {
      const keys = Object.keys(patch);
      const verdict = await sessionStore.update(sessionId, { context: patch });
      if (verdict.ok) return { ok: true };
      // C0-B verdict 透传（T0.4 F7 元失败点）：宿主校验拒绝（400 形态非法 /
      // 413 超限 / 404 会话不存在）此前被当成功吞掉——「静默丢键」的机制入口
      // 在此闭合。失败落 [context-update] 前缀结构化遥测后向调用方回传
      // verdict（llm 侧 fire-and-forget 调用方可安全忽略返回值，零破坏）。
      // appId 不在通道签名上（O5 命名空间迁移前保持），失败路径回查会话记录补齐。
      let appId: string | null = null;
      try {
        appId = (await sessionStore.get(sessionId))?.appId ?? null;
      } catch {
        // 回查失败不阻断遥测主字段
      }
      const reason = `${verdict.status}: ${verdict.errors.join("; ")}`;
      emitContextUpdateLog({
        sessionId,
        appId,
        keys,
        ok: false,
        reason,
        channel: "host-raw",
      });
      return { ok: false, reason };
    },
  },
  // 来源 C（会话态合议，F6.7 预留位落地，elevate-only）：请求侧档位丢失语义
  // （升级窗口的旧 bundle / 旧进程）时，以会话落盘档位为权威把 plan 提升为
  // build；合议方向由 llm 层 mergeAuthoritativeTurn 收口（只升不降）。
  // planMode 语义解释权在宿主（llm 只见中性「权威档位」）；档位漂移发
  // [mode-drift] 结构化审计（[plan-deny] 同款 console JSON，可 grep）。
  resolveAuthoritativeTurn: async ({ sessionId, request }) => {
    let planMode: unknown;
    try {
      planMode = (await sessionStore.get(sessionId))?.planMode;
    } catch {
      // 会话态读失败 = 无意见，按请求归一值继续（合议是增强不是前置）
      return undefined;
    }
    if (typeof planMode !== "boolean") return undefined; // 缺字段 = 客户端缺省 true（plan），无意见
    const authoritative: NormalizedTurn = {
      mode: planMode ? "plan" : "build",
      confirm: false,
    };
    if (authoritative.mode !== request.mode) {
      console.warn(
        `[mode-drift] ${JSON.stringify({
          sessionId,
          request: request.mode,
          authoritative: authoritative.mode,
          // downgrade 会被 llm 层 clamp 忽略（elevate-only），记录用于多标签漂移诊断
          direction: authoritative.mode === "build" ? "elevate" : "downgrade",
          ts: new Date().toISOString(),
        })}`,
      );
    }
    return authoritative;
  },
  // 计费口径与 tokenizer 映射随存储根解析（不再固定 cwd）：存储根外移后仍读同一份配置
  pricing: new ModelPricingTable(getModelPricingFile()),
  tokenizerConfigPath: getTokenizerConfigFile(),
  // 聊天附件供文接缝：图片落 <sandboxDir>/attachments/（上传见 POST /api/workspace），
  // 内联时按引用路径读沙箱文件换 dataUri。仅位图白名单——SVG 与 raw 分支同判（Stored-XSS 防线）
  resolveWorkspaceAttachment: async ({ appId, sessionId, filePath }) => {
    if (!filePath.startsWith("attachments/") || !/\.(png|jpe?g|webp|gif)$/i.test(filePath)) {
      return null;
    }
    try {
      const workspace = await resolveWorkspaceForSession(appId, sessionId);
      const safeFile = await resolveSafeWorkspacePath(workspace.sandboxDir, filePath);
      const buffer = await fs.readFile(safeFile);
      const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
      const mime: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
      };
      return {
        dataUri: `data:${mime[ext] ?? "application/octet-stream"};base64,${buffer.toString("base64")}`,
        bytes: buffer.byteLength,
      };
    } catch {
      return null;
    }
  },
  // 交付物契约声明式解析（多应用共享编排）：应用在 server 契约上自持 deliverable
  // （AppServerContract.deliverable），未声明的应用回落编排层中立缺省文案
  // （resolveAppDeliverable 内建）；宿主零应用静态导入。
  deliverable: (appId) => resolveRuntimeServer(appId)?.deliverable,
  // 降级文案/摘要构造器经应用 server 契约声明化供给（AppServerContract 可选字段）：
  // noApiKeyMessage 按请求的活跃应用解析（各应用声明各自领域文案，未声明回落中立）；
  // 摘要构造器按请求活跃应用解析（会话压缩的领域要素锚点），未声明回落通用摘要——
  // 宿主零应用静态导入，均惰性读取（bootstrap 完成后的注册表为事实来源）
  noApiKeyMessage: (appId) => resolveRuntimeServer(appId)?.noApiKeyMessage,
  summaryPromptBuilder: (opts) =>
    resolveRuntimeServer(opts.appId ?? DEFAULT_APP_ID)?.summaryPromptBuilder?.(
      opts
    ) ?? buildGenericSummaryPrompt(opts),
  resolveAppPrompt: async (appId, ctx) => {
    const server = resolveRuntimeServer(appId);
    if (!server?.buildSystemPrompt) {
      // 已停用/未注册应用：调用方应回落默认应用；此处显式记录，避免"没工具"没人知道为什么
      if (!appRegistry.isAppEnabled(appId)) {
        console.warn(`[analyze] 应用 [${appId}] 未启用，跳过其系统提示注入`);
      }
      return undefined;
    }
    const workspace = server.needsWorkspace
      ? await resolveWorkspaceForSession(appId, ctx.sessionId)
      : undefined;
    // S2/S5 通道注入（strict default deny，按 grants/trust 裁决）：storage / mcp 只读目录
    const channels = await channelsFor(appId);
    const appCtx: AppServerContext = {
      appId,
      sessionId: ctx.sessionId,
      ...(workspace ? { workspace } : {}),
      ...channels,
      mode: ctx.mode,
      confirm: ctx.confirm,
      ...(ctx.actionPayload ? { actionPayload: ctx.actionPayload } : {}),
      messages: ctx.messages,
      userQuery: ctx.userQuery,
      enabledSources: ctx.enabledSources,
      activeSources: ctx.activeSources,
      ...(ctx.locale ? { locale: ctx.locale } : {}),
      ...(ctx.outputLocale ? { outputLocale: ctx.outputLocale } : {}),
      // 应用通道 appId 隔离（TASK-123 · O5 / DEC-1798185079292）：应用只见
      // apps[appId] 域，宿主治理键写被结构化拒绝；llm 内部仍用原始通道。
      // （原「sessions 结构失配窄化断言」随 124 verdict 契约对齐 + 本包装
      // 类型归位一并移除。）
      sessions: ctx.sessions
        ? scopeAppSessionChannel(appId, ctx.sessions)
        : ctx.sessions,
    };
    // TASK-122 试点（单行探针）：装配点同步 toV2 投影——在真实装配形态上验证 V2
    // 分区可无损投影，新增平铺字段未归组在此即抛（静默漂移 → 装配期显式失败）。
    // 宿主消费面零切换（返回原 ctx 引用，应用自愿迁移 V2，宿主暂仍产旧形态）；
    // 逐字段无损断言见本目录 analyzeRuntime.contextv2.test.ts 与 app-sdk
    // contracts/context.test.ts。
    return server.buildSystemPrompt(probeV2(appCtx));
  },
  resolveAppTools: async (appId, ctx) => {
    const server = resolveRuntimeServer(appId);
    if (!server?.getTools) {
      if (!appRegistry.isAppEnabled(appId)) {
        console.warn(`[analyze] 应用 [${appId}] 未启用，跳过其工具装配`);
      }
      return undefined;
    }
    const workspace = server.needsWorkspace
      ? await resolveWorkspaceForSession(appId, ctx.sessionId)
      : undefined;
    const channels = await channelsFor(appId);
    const tools = await server.getTools({
      appId,
      sessionId: ctx.sessionId,
      ...(workspace ? { workspace } : {}),
      ...channels,
      mode: ctx.mode,
      confirm: ctx.confirm,
      ...(ctx.actionPayload ? { actionPayload: ctx.actionPayload } : {}),
      messages: ctx.messages,
      userQuery: ctx.userQuery,
      enabledSources: ctx.enabledSources,
      activeSources: ctx.activeSources,
      // 应用通道 appId 隔离（与 resolveAppPrompt 同一包装，两接缝语义不漂移）
      sessions: ctx.sessions
        ? scopeAppSessionChannel(appId, ctx.sessions)
        : ctx.sessions,
      ...(ctx.warn ? { warn: ctx.warn } : {}),
    });

    // 权限门禁（strict default-deny，TASK-116）：third-party 按 apps-state grants
    // 权威判定，trust 通道（种子/dev）豁免剥离；剥离遥测（[permissions] 结构化
    // 字段）由 gateAppTools 统一发出，此处不再重复打印。
    const gated = await gateAppTools(appId, server.toolPermissions, tools);

    return gated.tools as Record<string, never>;
  },
  onTaskFinish: createTaskFinishForwarder(),
  telemetry: compositeSink(createConsoleSink(), analyzeMetrics.sink),
});

/**
 * 批量收集运行中的会话 ID（保持入参顺序）。
 * 抽成纯函数便于单测覆盖过滤正路径（真实 running 态需驱动完整编排，测试基建不经济）。
 */
export async function collectRunningIds(
  ids: readonly string[],
  isRunning: (id: string) => Promise<boolean>
): Promise<string[]> {
  const states = await Promise.all(
    ids.map(async (id) => ({ id, running: await isRunning(id) }))
  );
  return states.filter((s) => s.running).map((s) => s.id);
}

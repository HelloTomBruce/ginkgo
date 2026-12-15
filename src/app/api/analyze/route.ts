import fs from "node:fs/promises";
import { buildGenericSummaryPrompt, createAnalyzeHandler } from "@ginkgolab/llm";
import {
  compositeSink,
  createConsoleSink,
  createMetricsSink,
  ModelPricingTable,
} from "@ginkgolab/harness-core";
import { getMcpManager, loadMcpServers } from "@/lib/mcpStore";
import { sessionStore } from "@/lib/sessionStore";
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

/** WS-13 Prometheus 指标聚合：进程内单例，/api/metrics 刮擦导出 */
export const metrics = createMetricsSink();

/**
 * 薄壳：LLM 编排在 @ginkgolab/llm（领域中立），应用 prompt/工具全部经
 * resolveAppPrompt / resolveAppTools 接缝注入（无 appId 特判：general 的沙箱
 * 工具在应用包内消费 ginkgo-sandbox 能力包装配，宿主只按 needsWorkspace 声明
 * 注入会话沙箱）；analytics 的深度编排（schema 摘要、方法卡、认证口径、跨源
 * 工具）在应用包 server 契约内自治。
 * telemetry：NDJSON console（可 grep）+ 进程内指标聚合双写；接 OTel 时换
 * compositeSink(console, otelSink, metrics.sink)。
 */
export const POST = createAnalyzeHandler({
  authenticate: devModeAuthenticate,
  defaultAppId: DEFAULT_APP_ID,
  mcp: {
    manager: getMcpManager(),
    getServers: () => loadMcpServers(),
  },
  sessions: {
    async getContext(sessionId) {
      const record = await sessionStore.get(sessionId);
      return record?.context;
    },
    async updateContext(sessionId, patch) {
      await sessionStore.update(sessionId, { context: patch });
    },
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
      const safeFile = resolveSafeWorkspacePath(workspace.sandboxDir, filePath);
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
  // （AppServerContract.deliverable，如 app-ppt / analytics），未声明的应用回落
  // 编排层中立缺省文案（resolveAppDeliverable 内建）；宿主零应用静态导入。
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
    return server.buildSystemPrompt({
      appId,
      sessionId: ctx.sessionId,
      ...(workspace ? { workspace } : {}),
      mode: ctx.mode,
      confirm: ctx.confirm,
      ...(ctx.actionPayload ? { actionPayload: ctx.actionPayload } : {}),
      messages: ctx.messages,
      userQuery: ctx.userQuery,
      enabledSources: ctx.enabledSources,
      activeSources: ctx.activeSources,
      ...(ctx.locale ? { locale: ctx.locale } : {}),
      ...(ctx.outputLocale ? { outputLocale: ctx.outputLocale } : {}),
      sessions: ctx.sessions,
    });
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
    const tools = await server.getTools({
      appId,
      sessionId: ctx.sessionId,
      ...(workspace ? { workspace } : {}),
      mode: ctx.mode,
      confirm: ctx.confirm,
      ...(ctx.actionPayload ? { actionPayload: ctx.actionPayload } : {}),
      messages: ctx.messages,
      userQuery: ctx.userQuery,
      enabledSources: ctx.enabledSources,
      activeSources: ctx.activeSources,
      sessions: ctx.sessions,
      ...(ctx.warn ? { warn: ctx.warn } : {}),
    });

    // 权限门禁（模型 v1）：声明了 manifest.permissions 的应用按 toolPermissions
    // 白名单过滤，未映射的工具一律丢弃；内置应用（未声明）不受影响。
    const gated = gateAppTools(appId, server.toolPermissions, tools);
    if (Object.keys(gated.stripped).length > 0) {
      console.warn(
        `[analyze] 应用 [${appId}] 有 ${Object.keys(gated.stripped).length} 个工具因权限被剥离:`,
        gated.stripped
      );
    }

    return gated.tools as Record<string, never>;
  },
  onTaskFinish: (event) =>
    resolveRuntimeServer(event.appId)?.onTaskFinish?.({
      appId: event.appId,
      sessionId: event.sessionId,
      mode: event.mode,
      confirm: event.confirm,
      finalText: event.finalText,
      sessions: event.sessions,
    }),
  telemetry: compositeSink(createConsoleSink(), metrics.sink),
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

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const sessionIdsParam = searchParams.get("sessionIds");
  if (sessionIdsParam !== null) {
    const ids = sessionIdsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 50);
    const runningIds = await collectRunningIds(ids, (id) =>
      POST.isSessionRunning(id)
    );
    return Response.json({ runningIds });
  }
  const sessionId = searchParams.get("sessionId");
  if (!sessionId) {
    return Response.json({ running: false });
  }
  // hasTask：任务存在（含 running 与终态保留 30s 的 completed/error）。
  // 客户端脱钩切换期间任务可能在后台跑完——此时 running=false 但仍有未落盘内容，
  // 探测须按 hasTask 触发重连重放收尾，否则尾巴内容随 30s 清理永久丢失
  const [running, hasTask] = await Promise.all([
    POST.isSessionRunning(sessionId),
    POST.streamHub.hasTask(sessionId),
  ]);
  return Response.json({ running, hasTask });
}

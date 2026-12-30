import type { LlmTool } from "./ai";
import {
  getPlatformBasePrompt,
  humanInputPendingSection,
  interactionReplySection,
  mcpSourcesSection,
  resolveHostTimeZone,
  resumedRunSection,
  runtimeEnvironmentSection,
  toolApprovalVerdictSection,
  withPlatformGuardrails,
} from "./platformPrompt";
import type {
  AnalyzeHandlerOptions,
  AppResolutionContext,
  AppSourceSummary,
  InteractionReply,
  SessionContextMeta,
  SessionContextStore,
} from "./contracts";
import type { NormalizedTurn } from "./turnMode";
import { getCoreToolsFromMcp, type RunId, type TelemetrySink } from "@ginkgolab/harness-core";
import { instrumentTools, mergeToolSets } from "./toolCapability";
import {
  type ToolApprovalDecisionPayload,
  type ToolApprovalHandoff,
  type ToolApprovalSlot,
} from "./toolApproval";

/** 提取对话历史中最后一条用户提问文本（语义召回/口径匹配提示） */
function extractLatestUserQuery(messages: unknown[]): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; content?: unknown } | null;
    if (m && m.role === "user") {
      if (typeof m.content === "string") return m.content;
      if (Array.isArray(m.content)) {
        return m.content
          .map((p) =>
            typeof p === "object" && p && "text" in p ? String(p.text) : ""
          )
          .join(" ");
      }
    }
  }
  return undefined;
}


/** 本轮装配结果：工具表、最终系统提示词与会话上下文（续跑语义归收尾阶段） */
export interface AssembledTurn {
  loadedTools: Record<string, LlmTool>;
  systemPrompt: string;
  sessionCtx?: SessionContextMeta;
  /** A1 工具审批恢复交接物（approved 白名单交给审批门即焚执行；详设 §1.4⑤） */
  approvalHandoff?: ToolApprovalHandoff;
}

export interface AssembleTurnDeps {
  opts: Pick<AnalyzeHandlerOptions, "mcp" | "resolveAppTools" | "resolveAppPrompt">;
  sessions?: SessionContextStore;
  runId: RunId;
  telemetry: TelemetrySink;
  sessionIdForEvents?: string;
  clientSessionId?: string;
  clientAppId: string;
  clientSources?: unknown;
  /** 界面语言（BCP-47，可选透传，docs/i18n-plan.md §5） */
  clientLocale?: string;
  /** AI 输出语言覆盖（可选；携带时应用优先于 locale 消费） */
  clientOutputLocale?: string;
  mode: NormalizedTurn["mode"];
  confirm: boolean;
  actionPayload?: Record<string, unknown>;
  messages: unknown[];
  clientResume?: boolean;
  /** 工具执行统一超时兜底（毫秒；T2：自带超时的工具跳过该切面） */
  toolTimeoutMs?: number;
  /** A1 工具审批门槽位（handler 创建传入；透传给两处 instrumentTools 调用） */
  toolApprovalSlot?: ToolApprovalSlot;
  /** 工具审批裁决（请求体上行；与 pendingToolApproval 按 id 配对消费） */
  toolApprovalDecision?: ToolApprovalDecisionPayload;
  /** 交互卡回复（请求体上行；与 pendingInteraction 按 id 配对消费） */
  interactionReply?: InteractionReply;
}

/**
 * 装配本轮执行环境（编排前一次性）：
 * MCP 工具装载 → 应用工具装配 → 会话上下文读取 → 应用/平台提示词合成
 * （运行环境段、续跑段、HITL 待回应段）→ 断点续跑写入器。
 */
export async function assembleTurn(deps: AssembleTurnDeps): Promise<AssembledTurn> {
  const {
    opts,
    sessions,
    runId,
    telemetry,
    sessionIdForEvents,
    clientSessionId,
    clientAppId,
    clientSources,
    clientLocale,
    clientOutputLocale,
    mode,
    confirm,
    actionPayload,
    messages,
    clientResume,
    toolTimeoutMs,
    toolApprovalSlot,
    toolApprovalDecision,
    interactionReply,
  } = deps;

  const loadedTools: Record<string, LlmTool> = {};
  /** 平台装载的源摘要（MCP 源；应用自有数据源摘要由应用自行装配） */
  const mcpSummaries: AppSourceSummary[] = [];

  // 装配已启用的 MCP 扩展工具集（平台级数据面，应用无关）
  if (opts.mcp) {
    try {
      // A3：appId 随取数下行——宿主闭包内做工具面门控（未授权应用返回 []，
      // 走既有的 targetServers 空集路径自然跳过挂载与 MCP 源摘要段）
      const mcpConfigs = await opts.mcp.getServers(clientAppId);
      const allEnabled = (
        Array.isArray(mcpConfigs) ? mcpConfigs : []
      ).filter((s) => s.enabled !== false);
      // 源选择域消歧（评审 R1）：缺省（字段缺省）= 未限定 → 全量装载已启用的
      // MCP；`[]` = 客户端显式清空（有输入插槽应用取消全部勾选）→ 不挂载；
      // 非空 = 按 id 过滤。**不得把空数组当 truthy 一刀切**——通用助手恒发
      // 缺省值，而显式清空是用户意图，两种状态必须可区分。
      const targetServers = Array.isArray(clientSources)
        ? allEnabled.filter((s) => (clientSources as string[]).includes(s.id))
        : allEnabled;

      if (targetServers.length > 0) {
        opts.mcp.manager.registerServers(targetServers);

        for (const server of targetServers) {
          try {
            const serverTools = await getCoreToolsFromMcp(
              opts.mcp.manager,
              [server]
            );
            const toolNames = Object.keys(serverTools);
            if (toolNames.length > 0) {
              mergeToolSets(
                loadedTools,
                instrumentTools(serverTools, {
                  runId,
                  sessionId: sessionIdForEvents,
                  sourceId: server.id,
                  telemetry,
                  mode,
                  ...(toolTimeoutMs !== undefined ? { toolTimeoutMs } : {}),
                  ...(toolApprovalSlot ? { approvalSlot: toolApprovalSlot } : {}),
                }),
                server.id
              );
              // server 级介绍（协议 instructions 字段）：连接状态捕获，
              // 有值才带——系统提示「MCP 源清单」段的数据源
              const status = opts.mcp.manager.getStatus(server.id);
              mcpSummaries.push({
                id: server.id,
                name: server.name || server.id,
                kind: "mcp",
                tools: toolNames,
                ...(status?.instructions ? { instructions: status.instructions } : {}),
              });
            } else {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "MCP_SERVER_LOAD_FAILED",
                detail: `MCP 服务 [${server.id}] 未发现可用工具或连接失败，降级跳过`,
              });
            }
          } catch (serverErr) {
            telemetry.emit({
              type: "warn",
              runId,
              sessionId: sessionIdForEvents,
              code: "MCP_SERVER_LOAD_FAILED",
              detail: `MCP 服务 [${server.id}] 工具装配失败，降级跳过: ${
                serverErr instanceof Error
                  ? serverErr.message
                  : String(serverErr)
              }`,
            });
          }
        }
      }
    } catch (mcpErr) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "MCP_CONFIG_LOAD_FAILED",
        detail: `MCP 配置加载失败: ${
          mcpErr instanceof Error ? mcpErr.message : String(mcpErr)
        }`,
      });
    }
  }

  // 应用解析上下文（平台向应用开放的请求级信息）
  const appCtx: AppResolutionContext = {
    mode,
    confirm,
    ...(actionPayload ? { actionPayload } : {}),
    sessionId: typeof clientSessionId === "string" && clientSessionId ? clientSessionId : undefined,
    messages,
    userQuery: extractLatestUserQuery(messages),
    enabledSources: Array.isArray(clientSources) ? (clientSources as string[]) : undefined,
    activeSources: mcpSummaries,
    ...(clientLocale ? { locale: clientLocale } : {}),
    ...(clientOutputLocale ? { outputLocale: clientOutputLocale } : {}),
    sessions,
    warn: (code, detail) => {
      telemetry.emit({ type: "warn", runId, sessionId: sessionIdForEvents, code, detail });
    },
  };

  // 装配应用自治工具集（数据源工具 / 文件与命令行工具等，全部由应用声明）
  if (opts.resolveAppTools) {
    try {
      const appTools = await opts.resolveAppTools(clientAppId, appCtx);
      if (appTools && Object.keys(appTools).length > 0) {
        mergeToolSets(
          loadedTools,
          instrumentTools(appTools, {
            runId,
            sessionId: sessionIdForEvents,
            sourceId: `app:${clientAppId}`,
            telemetry,
            mode,
            ...(toolTimeoutMs !== undefined ? { toolTimeoutMs } : {}),
            ...(toolApprovalSlot ? { approvalSlot: toolApprovalSlot } : {}),
          }),
          `app:${clientAppId}`
        );
      }
    } catch (appToolErr) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "APP_TOOLS_LOAD_FAILED",
        detail: `应用 [${clientAppId}] 自治工具装配失败，降级跳过: ${
          appToolErr instanceof Error ? appToolErr.message : String(appToolErr)
        }`,
      });
    }
  }

  // 会话上下文元数据提前读取:投影锚点（token 锚点/摘要缓存）用;
  // 读取失败静默降级（仅当次启发式，不阻塞分析）
  const sessionCtx =
    sessions && typeof clientSessionId === "string" && clientSessionId
      ? await sessions.getContext(clientSessionId).catch(() => undefined)
      : undefined;

  // 应用自治提示词优先：应用未提供时回退平台中立兜底；
  // 平台注入防御纪律段对所有 prompt 强制生效（已包含时不重复追加）
  const appCustomPrompt = opts.resolveAppPrompt
    ? await opts.resolveAppPrompt(clientAppId, appCtx)
    : undefined;
  const baseSystem = withPlatformGuardrails(
    appCustomPrompt && appCustomPrompt.trim() ? appCustomPrompt : getPlatformBasePrompt()
  );

  // 平台运行环境段（应用无关）：当前时间/时区、宿主 OS、文件工作区相对路径约定。
  // 内容随请求变化（时间），不进 withPlatformGuardrails 幂等 marker 体系；追加在
  // 应用 prompt 之后不破坏应用段确定性。工作区行的信号 = read_file 是否装配
  // （sandbox 能力包恒装配键，纯结构判定、零应用语义）。
  const systemWithEnv = `${baseSystem}${runtimeEnvironmentSection({
    now: new Date(),
    timeZone: resolveHostTimeZone(),
    platform: process.platform,
    hasFileWorkspace: loadedTools.read_file !== undefined,
  })}${clientResume ? resumedRunSection() : ""}`;

  // 交互卡挂起消费（InteractionSpec，docs/interaction-spec-plan.md §2.2）：
  // - interactionReply 按 id 配对 → 消费 + 结构化回执段（password REDACTED）；
  // - 无显式回复但本轮存在用户轮次 → 兜底消费 + 「自由回复」回执段；
  // - 都无（陈旧残留）→ 不注入、**不清除**（修复旧「存在即消费」语义：
  //   无关轮次不再错误清掉挂起态）。
  // 旧 pendingHumanInput 槽位保持原语义无条件消费（只读兼容，过渡期）。
  const pendingInteraction = sessionCtx?.pendingInteraction;
  let interactionSection = "";
  if (pendingInteraction) {
    const matchedReply =
      interactionReply && interactionReply.id === pendingInteraction.id
        ? interactionReply
        : undefined;
    const hasUserTurn = messages.some(
      (m) => (m as { role?: unknown } | null)?.role === "user"
    );
    if (matchedReply || hasUserTurn) {
      if (sessions && typeof clientSessionId === "string" && clientSessionId) {
        void sessions
          .updateContext(clientSessionId, { pendingInteraction: null })
          .catch(() => {});
      }
      interactionSection = interactionReplySection({
        title: pendingInteraction.title,
        kind: pendingInteraction.kind,
        askedAt: pendingInteraction.askedAt,
        controls: pendingInteraction.controls,
        ...(matchedReply
          ? {
              reply: {
                action: matchedReply.action,
                ...(matchedReply.values ? { values: matchedReply.values } : {}),
                ...(matchedReply.note ? { note: matchedReply.note } : {}),
              },
            }
          : { freeReply: true }),
      });
    }
  }
  const pendingHuman = sessionCtx?.pendingHumanInput;
  if (pendingHuman) {
    if (sessions && typeof clientSessionId === "string" && clientSessionId) {
      void sessions
        .updateContext(clientSessionId, { pendingHumanInput: null })
        .catch(() => {});
    }
  }

  // A1 工具审批恢复：pendingToolApproval + 显式裁决（toolApprovalDecision）按 id
  // 配对 → verdict 段 + 放行白名单（详设 §1.4⑤）。语义差异：无显式裁决（用户
  // 直接打字）时 pending **保留**并注入等待段——审批必须显式裁决，不像
  // pendingHumanInput 那样「任意回复即消费」。
  const pendingToolApproval = sessionCtx?.pendingToolApproval;
  let approvalHandoff: ToolApprovalHandoff | undefined;
  if (pendingToolApproval) {
    const decisionMatches =
      toolApprovalDecision && toolApprovalDecision.id === pendingToolApproval.id;
    if (decisionMatches) {
      if (sessions && typeof clientSessionId === "string" && clientSessionId) {
        void sessions
          .updateContext(clientSessionId, { pendingToolApproval: null })
          .catch(() => {});
      }
      approvalHandoff =
        toolApprovalDecision.decision === "approved"
          ? {
              kind: "approved",
              toolName: pendingToolApproval.toolName,
              // C2：白名单基准 = 挂起时对全量 args 算好的存储签名（持久化侧
              // 只存签名+预览，重算会因截断/序列化漂移永不匹配）
              allowSignatures: new Set([pendingToolApproval.argsSignature]),
            }
          : {
              kind: "rejected",
              toolName: pendingToolApproval.toolName,
              ...(toolApprovalDecision.feedback ? { feedback: toolApprovalDecision.feedback } : {}),
            };
    } else {
      if (toolApprovalDecision) {
        // 陈旧裁决（旧卡 id 不配对）：忽略裁决、pending 保留
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "TOOL_APPROVAL_DECISION_STALE",
          detail: "decision.id 与 pending.id 不配对，裁决忽略",
        });
      }
      // R1：awaiting 交接携带 pending 本体——handler 重发刷新卡，
      // 解「打字回复关卡但服务端 pending 永存」的死锁
      approvalHandoff = {
        kind: "awaiting",
        toolName: pendingToolApproval.toolName,
        pending: {
          id: pendingToolApproval.id,
          toolName: pendingToolApproval.toolName,
          ...(pendingToolApproval.argsPreview ? { argsPreview: pendingToolApproval.argsPreview } : {}),
          ...(pendingToolApproval.ruleId ? { ruleId: pendingToolApproval.ruleId } : {}),
          ...(pendingToolApproval.riskLevel ? { riskLevel: pendingToolApproval.riskLevel } : {}),
          askedAt: pendingToolApproval.askedAt,
        },
      };
    }
  }
  // MCP 源清单 + 使用说明段（应用无关）：清单回答「当前有哪些 MCP、各自能做
  // 什么」（此前只存在于工具表前缀里，模型无从知晓）；说明为协议 instructions
  // 字段，有才带。无源时返回空串零开销；截断上限见 platformPrompt 常量。
  const systemFinal = `${systemWithEnv}${mcpSourcesSection(mcpSummaries)}${
    interactionSection
  }${
    pendingHuman
      ? humanInputPendingSection({
          purpose: pendingHuman.purpose,
          instruction: pendingHuman.instruction,
          askedAt: pendingHuman.askedAt,
        })
      : ""
  }${
    approvalHandoff
      ? toolApprovalVerdictSection({
          kind: approvalHandoff.kind,
          toolName: approvalHandoff.toolName,
          ...(approvalHandoff.kind === "rejected" && approvalHandoff.feedback
            ? { feedback: approvalHandoff.feedback }
            : {}),
        })
      : ""
  }`;

  return {
    loadedTools,
    systemPrompt: systemFinal,
    sessionCtx,
    ...(approvalHandoff ? { approvalHandoff } : {}),
  };
}

import {
  DEFAULT_QUOTA_WINDOW_MS,
  DEFAULT_TENANT_ID,
  type CostLedger,
  type QuotaPolicy,
  type RunId,
  type SessionStreamHub,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import type {
  AnalyzeHandlerOptions,
  AnalyzeRequestBody,
  AuthContext,
} from "./contracts";
import type { AdmissionGate, AdmissionLease } from "./admission";
import { resolveAppDeliverable } from "./deliverable";
import { sanitizeUiMessages } from "./toolHistorySanitize";

/**
 * 请求准备结果：要么直接返回响应（401 / 停止 / 429 / 重连），要么进入本轮编排。
 *
 * 用判别联合而不是异常表达早返回——准入与鉴权是正常控制流，不是错误。
 */
export type PrepareTurnResult =
  | { kind: "response"; response: Response }
  | { kind: "turn"; turn: PreparedTurn };

/** 本轮已归一、可直接进入编排的请求信息 */
export interface PreparedTurn {
  rawBody: AnalyzeRequestBody;
  auth: AuthContext | null;
  tenantId: string;
  clientAppId: string;
  deliverable: ReturnType<typeof resolveAppDeliverable>;
  /** 已做悬空工具调用净化的消息（provider 边界要求） */
  messages: unknown[];
  /** 遥测用的会话 id（缺省 undefined） */
  sessionIdForEvents?: string;
  isReconnect: boolean;
  /**
   * 并发名额租约：非空表示本请求已占位，调用方须在任务注册成功后（或异常时）
   * 调用 `lease.release()`；租约幂等，重复释放无副作用。
   */
  lease: AdmissionLease | null;
}

export interface PrepareTurnDeps {
  req: Request;
  opts: Pick<AnalyzeHandlerOptions, "authenticate" | "defaultAppId" | "deliverable">;
  telemetry: TelemetrySink;
  runId: RunId;
  streamHub: SessionStreamHub;
  maxConcurrentTasks: number;
  /** 进程级并发闸门（把「查计数 + 占位」变成原子操作） */
  admission: AdmissionGate;
  quota?: QuotaPolicy;
  costLedger?: CostLedger;
}

/**
 * 请求准备与准入（编排前唯一入口）：
 * 鉴权 → 停止指令 → 消息净化 → 应用/交付物解析 → 租户配额 → 重连接入 → 并发准入。
 *
 * 顺序即语义：鉴权先于读 body；停止指令先于一切排队；重连不占并发/配额名额；
 * 并发准入放在最后——占位之后只剩构造返回值，不存在会吃掉名额的早返回。
 */
export async function prepareTurn(deps: PrepareTurnDeps): Promise<PrepareTurnResult> {
  const {
    req,
    opts,
    telemetry,
    runId,
    streamHub,
    maxConcurrentTasks,
    admission,
    quota,
    costLedger,
  } = deps;

  // WS-10 鉴权接缝：注入 authenticate 时先行鉴权（null/undefined → 401）；
  // 未注入时所有请求视为匿名租户 "anon"，行为与今天完全一致。
  // 租户解析唯一入口：下游所有 hub 调用只透传 tenantId，不各自拼 sessionKey。
  const auth = opts.authenticate ? await opts.authenticate(req) : null;
  if (opts.authenticate && !auth) {
    telemetry.emit({
      type: "warn",
      runId,
      code: "AUTH_REJECTED",
      detail: "authenticate 返回 null，拒绝请求",
    });
    return { kind: "response", response: Response.json({ error: "未授权" }, { status: 401 }) };
  }
  const tenantId = auth ? (auth.tenantId ?? auth.principal) : DEFAULT_TENANT_ID;

  const rawBody = (await req.json()) as AnalyzeRequestBody;
  if (rawBody && typeof rawBody === "object" && rawBody.action === "stop") {
    const sid = rawBody.sessionId;
    if (sid) {
      // 跨租户防护：只命中同租户的任务，他人 sessionId 按无任务处理
      await streamHub.abortTask(sid, "user", tenantId);
    }
    return { kind: "response", response: Response.json({ ok: true, stopped: true }) };
  }

  const { messages: rawMessages = [] } = rawBody;

  // 韧性净化（provider 边界）：悬空工具调用（上轮任务中止遗留的 state:"call"）
  // 合成已中止结果——否则 AI SDK 拒绝历史转换，整条会话被永久锁死
  const sanitized = sanitizeUiMessages(rawMessages);
  // 剥离客户端注入的 system 角色消息（v5 允许 messages 里带 system 但仅告警）：
  // 客户端消息不能覆盖/追加服务端系统提示词（prompt injection 面）
  const clientSafeMessages = Array.isArray(sanitized)
    ? (sanitized as unknown[]).filter(
        (m) => !(typeof m === "object" && m !== null && (m as { role?: unknown }).role === "system")
      )
    : sanitized;

  const clientAppId =
    typeof rawBody.appId === "string" && rawBody.appId.trim()
      ? rawBody.appId.trim()
      : (opts.defaultAppId ?? "app");

  // 应用交付物契约：按请求的 appId 解析（静态契约与解析器函数两种形态），缺失字段回落中立缺省
  const deliverable = resolveAppDeliverable(opts.deliverable, clientAppId);

  // 遥测用的会话 id(缺省 undefined,贯穿全事件)
  const sessionIdForEvents =
    typeof rawBody.sessionId === "string" && rawBody.sessionId ? rawBody.sessionId : undefined;
  const clientSessionId = sessionIdForEvents;

  // 检查是否为流重连请求（如页面刷新后客户端发起无缝续接）：
  // 若带有 reconnect 标记且服务端保留有该会话在途或刚完成的流任务，直接返回重连流
  const isReconnect = Boolean(rawBody && typeof rawBody === "object" && rawBody.reconnect);
  // WS-11 租户配额准入：仅约束新任务（重连是接入既有任务，不产生新的模型开销）。
  // 滚动窗累计 >= 上限即 429。
  // 注意：这是**软上限**——用量在任务收尾时才记账，所以在途任务不可见；同一瞬间
  // 的多个新任务可能同时通过。真正的硬配额需要台账侧「预留 + 结算」语义。
  if (quota?.tenantTokenLimit && !isReconnect) {
    const windowUsage = await costLedger!.sumUsage(
      tenantId,
      quota.windowMs ?? DEFAULT_QUOTA_WINDOW_MS
    );
    if (windowUsage.tokens >= quota.tenantTokenLimit) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "QUOTA_EXCEEDED",
        detail: `租户 ${tenantId} 滚动窗累计 ${windowUsage.tokens} tokens 已达上限 ${quota.tenantTokenLimit},拒绝新任务`,
      });
      return {
        kind: "response",
        response: Response.json({ error: "租户额度已用尽，请稍后重试" }, { status: 429 }),
      };
    }
  }
  if (clientSessionId && isReconnect && (await streamHub.hasTask(clientSessionId, tenantId))) {
    const task = await streamHub.getTask(clientSessionId, tenantId);
    telemetry.emit({
      type: "reconnect",
      runId,
      sessionId: clientSessionId,
      replayedChunks: task?.chunks.length ?? 0,
    });
    // 跨租户防护：只接入同租户的任务
    const reconnResp = await streamHub.createResponse(clientSessionId, tenantId);
    if (reconnResp) return { kind: "response", response: reconnResp };
  }

  // 并发准入：仅约束新任务（重连属于接入既有任务，不占名额；无 sessionId 的请求
  // 不经 hub 追踪，无法可靠计数）。放在配额/重连之后，确保占位之后不存在任何
  // 早返回路径——否则"配额 429"会把名额永久吃掉。
  // 闸门内完成「读 runningCount + 占位」，占位持有到 registerAndConsume 成功
  // （此后计数已包含本任务），消除 check-then-act 竞态。
  let lease: AdmissionLease | null = null;
  if (!isReconnect && clientSessionId) {
    lease = await admission.tryAcquire();
    if (!lease) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "CONCURRENCY_REJECTED",
        detail: `running 任务数已达上限 ${maxConcurrentTasks},拒绝新任务`,
      });
      return {
        kind: "response",
        response: Response.json(
          { error: "服务端分析任务并发已达上限，请稍后重试" },
          { status: 429 }
        ),
      };
    }
  }

  return {
    kind: "turn",
    turn: {
      rawBody,
      auth,
      tenantId,
      clientAppId,
      deliverable,
      messages: clientSafeMessages,
      sessionIdForEvents,
      isReconnect,
      lease,
    },
  };
}

import {
  isReasoningModel,
  isVisionModel,
  loadHarnessConfigFromEnv,
  resolveResiliencePolicy,
  resolveSessionHeaderPlaceholders,
  type ResolvedModelSpec,
  type ResiliencePolicy,
  type RunId,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import { readActionParams } from "@ginkgolab/app-sdk";
import type { LlmJsonValue } from "./ai";
import { UI_STREAM_HEADERS } from "./streamWriter";
import type {
  AnalyzeHandlerOptions,
  AnalyzeRequestBody,
  AuthContext,
} from "./contracts";
// S3：ModelCatalog 经 harness-core 现成 re-export 取（内核链 llm→harness-core
// →models 既有声明边），不新增 llm→models 发布依赖
import type { ModelCatalog } from "@ginkgolab/harness-core";
import { normalizeCustomHeaders } from "./customHeaders";
import { mergeAuthoritativeTurn, normalizeTurn, type NormalizedTurn } from "./turnMode";
import { inlineChatAttachments } from "./attachments";

/** 无 API Key 降级流的中立缺省文案（应用未声明 noApiKeyMessage 时回落） */
const DEFAULT_NO_API_KEY_MESSAGE =
  "⚠️ 请先在右上角「设置」中配置您的 API Key 后再开始对话。";


/** 协议级 providerOptions 形状（与 streamText 的 providerOptions 兼容） */
export type ProviderOptionsMap = Record<string, Record<string, LlmJsonValue>>;

/** 工具统一执行超时兜底缺省值（毫秒；与文档 LLM_TOOL_TIMEOUT_MS 缺省一致，改值单点在此） */
const DEFAULT_TOOL_TIMEOUT_MS = 90_000;

/**
 * B3-2 缺省任务 token 预算的窗口倍率：缺省 = 模型上下文窗口 × 2。
 * 依据：单步输入受投影治理压制在窗口内，2× 允许约两倍窗口的净累积输出与
 * 工具消耗；过紧会误杀合法长任务（系数决策 DEC-1798536845885，可检索副本
 * 同步在 docs/track-b-plan.md §3.2 与任务板 TASK-166 决策记录）。
 */
export const TASK_TOKEN_BUDGET_WINDOW_FACTOR = 2;

/** 本轮模型参数与模型链（凭证、能力判定、预算、韧性、链） */
export interface TurnParams {

  messages: unknown[];
  model: string;
  temperature: number | undefined;
  reasoningEffort: "low" | "medium" | "high" | undefined;
  openaiProviderOptions: ProviderOptionsMap | undefined;
  anthropicProviderOptions: ProviderOptionsMap | undefined;
  maxOutputTokens: number;
  anthropicMaxTokens: number;
  mode: NormalizedTurn["mode"];
  confirm: boolean;
  actionPayload: Record<string, unknown> | undefined;
  maxSteps: number;
  taskTokenBudget: number | null;
  /** 工具执行统一超时兜底（毫秒；T2：自带超时的工具跳过该切面） */
  toolTimeoutMs: number;
  /** A1 工具审批门执法档（env 逃生舱；"off" 时门旁路，详设 security-track-a-plan.md §1.7） */
  toolApprovalEnforcement: "enforce" | "off";
  resiliencePolicy: ResiliencePolicy;
  modelChain: ResolvedModelSpec[];
}

export type TurnParamsResult =
  | { kind: "response"; response: Response }
  | { kind: "params"; params: TurnParams };

export interface ResolveTurnParamsDeps {
  rawBody: AnalyzeRequestBody;
  auth: AuthContext | null;
  /** 已净化的消息（附件内联前） */
  sanitizedMessages: unknown[];
  clientAppId: string;
  /** 请求未携带 appId 时的归一目标（noApiKeyMessage 解析回退锚点） */
  defaultAppId: string;
  clientSessionId?: string;
  sessionIdForEvents?: string;
  noApiKeyMessage?: string | ((appId: string) => string | undefined);
  resolveWorkspaceAttachment?: AnalyzeHandlerOptions["resolveWorkspaceAttachment"];
  /** 来源 C（会话态合议，可选注入）：宿主权威轮次档位解析器（elevate-only，见 mergeAuthoritativeTurn） */
  resolveAuthoritativeTurn?: AnalyzeHandlerOptions["resolveAuthoritativeTurn"];
  /** 模型元数据注册表（B3-2 缺省预算的窗口来源；handler 必有实例） */
  modelCatalog: ModelCatalog;
  telemetry: TelemetrySink;
  runId: RunId;
}

/**
 * 解析本轮模型参数：凭证优先级、能力判定、温度/推理档、附件内联、输出与预算钳制、
 * 韧性策略与模型链，以及凭证护栏（400 / 无 Key 降级流）。
 */
export async function resolveTurnParams(deps: ResolveTurnParamsDeps): Promise<TurnParamsResult> {
  const {
    rawBody,
    auth,
    sanitizedMessages,
    clientAppId,
    defaultAppId,
    clientSessionId,
    sessionIdForEvents,
    noApiKeyMessage,
    resolveWorkspaceAttachment,
    modelCatalog,
    telemetry,
    runId,
  } = deps;
  const {
    apiKey: clientKey,
    baseURL: clientBaseURL,
    model: clientModel,
    temperature: clientTemperature,
    reasoningEffort: clientReasoningEffort,
    supportsReasoning: clientSupportsReasoning,
    supportsVision: clientSupportsVision,
    maxTokens: clientMaxTokens,
    protocol: clientProtocol,
    headers: rawClientHeaders,
    mode: clientMode,
    confirm: clientConfirm,
    actionPayload: clientActionPayload,
    maxSteps: clientMaxSteps,
    budgetTokens: clientBudgetTokens,
    toolTimeoutMs: clientToolTimeoutMs,
  } = rawBody;

  // WS-10 多租户凭证隔离：claims.allowEnvCredentials === false 时跳过 env 凭证回退
  // （多租户 SaaS 形态下环境凭证属于平台，不被租户借用）
  const allowEnvCredentials = auth?.claims?.allowEnvCredentials !== false;
  const apiKey =
    clientKey ||
    (allowEnvCredentials ? process.env.OPENAI_API_KEY || process.env.LLM_API_KEY : undefined);
  const baseURL =
    clientBaseURL ||
    (allowEnvCredentials ? process.env.OPENAI_BASE_URL || process.env.LLM_BASE_URL : undefined) ||
    "https://api.openai.com/v1";
  const model = clientModel || process.env.OPENAI_MODEL || process.env.LLM_MODEL || "gpt-4o-mini";
  const isReasoning =
    typeof clientSupportsReasoning === "boolean"
      ? clientSupportsReasoning
      : isReasoningModel(model);
  // 视觉输入生效判定（同构 isReasoning）：显式声明优先，否则按模型名保守推断
  const isVision =
    typeof clientSupportsVision === "boolean"
      ? clientSupportsVision
      : isVisionModel(model);
  // 温度设置项已移除（2026-12-22）：缺省**不传**（交给 provider 自身默认）；
  // 仅当调用方显式携带时透传并钳制在 0–2；思考模型（o1, o3, R1）始终锁定温度
  const parsedTemp = Number(clientTemperature);
  const temperature = isReasoning
    ? undefined
    : Number.isFinite(parsedTemp) && clientTemperature !== undefined && clientTemperature !== ""
    ? Math.min(Math.max(parsedTemp, 0), 2)
    : undefined;
  const reasoningEffort = isReasoning
    ? ["low", "medium", "high"].includes(String(clientReasoningEffort))
      ? (clientReasoningEffort as "low" | "medium" | "high")
      : "medium"
    : undefined;

  // 聊天附件内联（引用 URL → dataUri；非视觉/无接缝/超限剥图并注记）。
  // 必须在投影之前：投影/裁剪只认识文本语义，图片附件在此处定形后随消息进投影。
  const messages = await inlineChatAttachments(sanitizedMessages, {
    appId: clientAppId,
    sessionId: clientSessionId ?? "",
    resolveWorkspaceAttachment,
    supportsVision: isVision,
  });

  // Anthropic Extended Thinking 思考预算：effort 三档 → budget_tokens 映射
  // （low=1024 / medium=4096 / high=16384，对齐 Anthropic 混合推理分档）。
  // 仅在模型链的 anthropic 协议分支经 providerOptions.anthropic.thinking 下发；
  // openai 协议仍走 reasoningEffort，语义不变。
  const ANTHROPIC_THINKING_BUDGET: Record<"low" | "medium" | "high", number> = {
    low: 1024,
    medium: 4096,
    high: 16384,
  };
  // 循环外按协议预构造推理参数（模型链循环内按当前 spec.protocol 选用，
  // fallback 跨协议切换时不丢参数）；reasoningEffort 收窄保证 budget 恒为 number
  const openaiProviderOptions: ProviderOptionsMap | undefined = reasoningEffort
    ? { openai: { reasoningEffort } }
    : undefined;
  const anthropicProviderOptions: ProviderOptionsMap | undefined = reasoningEffort
    ? {
        anthropic: {
          thinking: {
            type: "enabled" as const,
            budgetTokens: ANTHROPIC_THINKING_BUDGET[reasoningEffort],
          },
        },
      }
    : undefined;

  // 输出 token 上限：请求体 maxTokens 优先，其次 LLM_MAX_OUTPUT_TOKENS，缺省 16384；
  // 钳制 1024–1,000,000（旧上限 65536 已跟不上 128k/256k 输出档模型；默认仍保守 16384）
  const envMaxTokens = Number(process.env.LLM_MAX_OUTPUT_TOKENS);
  const parsedMaxTokens = Number(clientMaxTokens);
  const maxOutputTokensBase =
    Number.isFinite(parsedMaxTokens) && clientMaxTokens !== undefined && clientMaxTokens !== ""
      ? parsedMaxTokens
      : Number.isFinite(envMaxTokens) && process.env.LLM_MAX_OUTPUT_TOKENS !== undefined
        ? envMaxTokens
        : 16384;
  const MAX_OUTPUT_TOKENS_LIMIT = 1_000_000;
  const maxOutputTokens = Math.min(
    Math.max(Math.round(maxOutputTokensBase), 1024),
    MAX_OUTPUT_TOKENS_LIMIT
  );
  // Anthropic 协议要求 max_tokens 严格大于 thinking.budget_tokens，否则 400；
  // 需要时抬升输出上限（+2048 余量容纳思考后的正文），仍钳制在 1,000,000 内。
  // 仅 anthropic 分支消费抬升值——openai 端点保持原 maxTokens 语义不变。
  const anthropicMaxTokens = reasoningEffort
    ? Math.min(
        Math.max(maxOutputTokens, ANTHROPIC_THINKING_BUDGET[reasoningEffort] + 2048),
        MAX_OUTPUT_TOKENS_LIMIT
      )
    : maxOutputTokens;

  // 轮次语义归一化（单点）：plan | build + confirm；旧值 direct/execute 在此收敛
  const requestTurn = normalizeTurn(clientMode, clientConfirm);
  // 来源 C 合议（F6.7 预留位，可选注入）：会话权威档位合议进归一产物，方向收口
  // 在 mergeAuthoritativeTurn（elevate-only：只升不降）。会话 id 与 sessions 通道
  // 同源（clientSessionId）；无会话 id / 未注入 hook = 现状不变；hook 抛错视同
  // 无意见（合议是增强不是前置，不阻断轮次，失败落遥测）。confirm 轮跳过合议
  // （normalizeTurn 已定 build，merge 恒为 no-op；顺带规避批准路径切档 PUT 在途
  // 误读旧档位产生的伪 [mode-drift] 噪声）。
  let effectiveTurn = requestTurn;
  if (
    typeof clientSessionId === "string" &&
    clientSessionId &&
    deps.resolveAuthoritativeTurn &&
    !requestTurn.confirm
  ) {
    let authoritative: NormalizedTurn | undefined;
    try {
      authoritative = await deps.resolveAuthoritativeTurn({
        sessionId: clientSessionId,
        request: requestTurn,
      });
    } catch (err) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "AUTHORITATIVE_TURN_HOOK_FAILED",
        detail: `会话权威档位解析失败，按请求归一值继续: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
    effectiveTurn = mergeAuthoritativeTurn(requestTurn, authoritative);
  }
  const { mode, confirm } = effectiveTurn;
  // 结构化动作载荷：只接受普通对象且 ≤32KB（校验在协议层，与客户端同源）
  const actionPayload = readActionParams(clientActionPayload);

  // A1 工具审批门执法档（env 逃生舱，详设 §1.7）：显式 "off"（大小写不敏感）
  // 关闭——本地开发摩擦开关；其余值/未设置 = enforce。安全执法面只读 env，
  // 不开客户端透传（对比 toolTimeoutMs 的客户端优先——那是体验面）。
  // 别名族：LLM_TOOL_APPROVAL（llm 家族惯例）‖ HARNESS_TOOL_APPROVAL（底座家族）。
  const rawToolApprovalEnv =
    process.env.LLM_TOOL_APPROVAL ?? process.env.HARNESS_TOOL_APPROVAL;
  const toolApprovalEnforcement: "enforce" | "off" =
    rawToolApprovalEnv?.trim().toLowerCase() === "off" ? "off" : "enforce";

  // 步数预算（maxSteps 熔断上限）：客户端透传优先，其次环境变量 LLM_PLAN_MAX_STEPS / LLM_BUILD_MAX_STEPS / LLM_MAX_STEPS，
  // 缺省时默认：build 为 50 步，plan 为 25 步（防死循环熔断上限；双重终态机制保证模型在目标达成时通过 finish_task 或自然 stop 主动提前结束）
  const parsedClientMaxSteps = Number(clientMaxSteps);
  const envMaxSteps = Number(process.env.LLM_MAX_STEPS);
  const envPlanMaxSteps = Number(process.env.LLM_PLAN_MAX_STEPS);
  const envBuildMaxSteps = Number(
    process.env.LLM_BUILD_MAX_STEPS ?? process.env.LLM_EXECUTE_MAX_STEPS
  );

  const defaultMaxSteps =
    mode === "plan"
      ? Number.isFinite(envPlanMaxSteps) && envPlanMaxSteps > 0
        ? envPlanMaxSteps
        : Number.isFinite(envMaxSteps) && envMaxSteps > 0
          ? envMaxSteps
          : 25
      : Number.isFinite(envBuildMaxSteps) && envBuildMaxSteps > 0
        ? envBuildMaxSteps
        : Number.isFinite(envMaxSteps) && envMaxSteps > 0
          ? envMaxSteps
          : 50;

  const rawMaxSteps =
    Number.isFinite(parsedClientMaxSteps) && parsedClientMaxSteps > 0
      ? parsedClientMaxSteps
      : defaultMaxSteps;
  const maxSteps = Math.min(Math.max(Math.round(rawMaxSteps), 1), 150);

  // WS-3 任务累计 token 预算(prompt+completion 总和)：B3-2 起**缺省开启宽预算**
  // = 模型上下文窗口 × 2（详设 track-b-plan.md §3.2——覆盖多步任务的累积输入，
  // catalog 兜底默认窗口保证预算永可知）。优先级：客户端 budgetTokens 显式 >
  // env LLM_TASK_TOKEN_BUDGET 显式 > 缺省宽预算；**显式 ≤0 = 关闭**（逃生舱保留，
  // 行为同现状的不限制）。启用值钳 10k–5M，超限即终态+中止（resumable 可恢复）。
  // ⚠️ 语义口径（评审 C4 如实化）：计数是 **per-run**（finishStage 闭包局部），
  // resumable 恢复 run 从 0 重算（= 每次人工续跑获得一份新预算）——「单任务
  // 累计」的跨 run 语义需 taskStore 级状态，登记为后续项。clientHint 有意
  // 不传入（S1）：预算是服务端护栏，不信任客户端可自抬的窗口声明。
  const envTokenBudgetRaw = process.env.LLM_TASK_TOKEN_BUDGET;
  const envTokenBudget = Number(envTokenBudgetRaw);
  const parsedTokenBudget = Number(clientBudgetTokens);
  const explicitBudget =
    Number.isFinite(parsedTokenBudget) && clientBudgetTokens !== undefined && clientBudgetTokens !== ""
      ? parsedTokenBudget
      : envTokenBudgetRaw !== undefined && Number.isFinite(envTokenBudget)
        ? envTokenBudget
        : undefined;
  const clampTokenBudget = (v: number): number =>
    Math.min(Math.max(Math.round(v), 10_000), 5_000_000);
  const taskTokenBudget =
    explicitBudget !== undefined
      ? explicitBudget > 0
        ? clampTokenBudget(explicitBudget)
        : null // 显式 ≤0 = 关闭（逃生舱）
      : // S2 缺省分支下限放宽为窗口本身（10k 绝对下限会把合法小窗模型钳到
        // 数倍窗口的预算=误杀；2× 与窗口取大者）
        Math.min(
          Math.max(
            Math.round(modelCatalog.resolveContextWindow(model) * TASK_TOKEN_BUDGET_WINDOW_FACTOR),
            Math.round(modelCatalog.resolveContextWindow(model))
          ),
          5_000_000
        );

  // 工具执行统一超时兜底（T2）：客户端 toolTimeoutMs 优先，其次 LLM_TOOL_TIMEOUT_MS，
  // 缺省 90000ms（钳 5s–10min）。仅作用于**未声明 hasOwnTimeout 的工具**——
  // 自带超时的工具（run_command / browser / web / diagram / MCP）跳过本切面，
  // 避免统一上限小于工具自身超时值把合法长任务误杀（设计见 §R1/T2）。
  const parsedToolTimeout = Number(clientToolTimeoutMs);
  const envToolTimeout = Number(process.env.LLM_TOOL_TIMEOUT_MS);
  const rawToolTimeout =
    Number.isFinite(parsedToolTimeout) &&
    clientToolTimeoutMs !== undefined &&
    clientToolTimeoutMs !== ""
      ? parsedToolTimeout
      : Number.isFinite(envToolTimeout) && envToolTimeout > 0
        ? envToolTimeout
        : DEFAULT_TOOL_TIMEOUT_MS;
  const toolTimeoutMs =
    Number.isFinite(rawToolTimeout) && rawToolTimeout > 0
      ? Math.min(Math.max(Math.round(rawToolTimeout), 5_000), 600_000)
      : DEFAULT_TOOL_TIMEOUT_MS;

  // 安全约束：客户端自带 baseURL 时必须同时自带 apiKey。
  // 否则服务端会拿着 env 中的真实 Key 去请求客户端指定的任意 URL —— 凭证外泄通道。
  if (clientBaseURL && !clientKey) {
    telemetry.emit({
      type: "warn",
      runId,
      sessionId: sessionIdForEvents,
      code: "CRED_GUARD_REJECTED",
      detail: "自定义 baseURL 时未提供 apiKey，拒绝以环境凭证请求任意 URL",
    });
    return {
      kind: "response",
      response: Response.json(
      { error: "自定义 baseURL 时必须同时提供 apiKey（不允许与服务端环境凭证混用）" },
      { status: 400 }
    ),
    };
  }

  // 当未配置 Key 时，返回合规的 Data Stream 协议响应
  if (!apiKey) {
    telemetry.emit({
      type: "warn",
      runId,
      sessionId: sessionIdForEvents,
      code: "NO_API_KEY",
      detail: "请求缺apiKey且服务端无环境凭证，返回设置引导降级流",
    });
    // 按请求的活跃应用解析领域降级文案（静态串直用；解析函数 undefined 回落中立缺省）
    const msg =
      typeof noApiKeyMessage === "function"
        ? (noApiKeyMessage(clientAppId || defaultAppId) ??
          DEFAULT_NO_API_KEY_MESSAGE)
        : (noApiKeyMessage ?? DEFAULT_NO_API_KEY_MESSAGE);
    // ai@5：UI message stream（SSE 包裹 NDJSON chunk），v4 的 "0:"/"d:" 手拼已废弃；
    // 最小完整序列 start → text 三段 → finish → [DONE]，客户端 useChat v2 可直接消费
    const sseChunk = (obj: Record<string, unknown>) => `data: ${JSON.stringify(obj)}\n\n`;
    // 不写死 messageId：v5 客户端把 start.messageId 当消息 id，固定值会让多条
    // 无 Key 消息 id 冲突（upsert 误覆盖）；缺省时由 useChat 生成唯一 id
    const streamBody = [
      sseChunk({ type: "start" }),
      sseChunk({ type: "text-start", id: "t" }),
      sseChunk({ type: "text-delta", id: "t", delta: msg }),
      sseChunk({ type: "text-end", id: "t" }),
      sseChunk({ type: "finish", finishReason: "stop" }),
      "data: [DONE]\n\n",
    ].join("");

    return {
      kind: "response",
      response: new Response(streamBody, {
        status: 200,
        headers: UI_STREAM_HEADERS,
      }),
    };
  }

  // WS-9 韧性策略解析：请求体 resilience ＞ config（config.resilience，经
  // harness-core 的 loadHarnessConfigFromEnv 既有加载入口，envLoader 已把
  // HARNESS_RESILIENCE_* 正名收编）＞ 旧环境变量（LLM_MAX_RETRIES 等）＞ 缺省。
  // 第二形参接线：不传则 config 层失效，请求体永远直落 env/缺省。
  const resiliencePolicy = resolveResiliencePolicy(
    rawBody.resilience,
    loadHarnessConfigFromEnv().resilience
  );

  // 凭证护栏（沿用 CRED_GUARD 原则）：fallback 指向新 baseURL 时必须自带 apiKey，
  // 不允许把主请求（可能是环境）凭证带到请求体未授权的 URL
  const normalizedPrimaryBase = baseURL.replace(/\/+$/, "");
  for (const fb of resiliencePolicy.fallbacks) {
    const effectiveBase = (fb.baseURL ?? baseURL).replace(/\/+$/, "");
    if (effectiveBase !== normalizedPrimaryBase && !fb.apiKey) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "CRED_GUARD_REJECTED",
        detail: `fallback 模型 ${fb.model} 指向新 baseURL 但未提供 apiKey，拒绝以主请求凭证请求`,
      });
      return {
        kind: "response",
        response: Response.json(
        { error: "fallback 模型指向新 baseURL 时必须自带 apiKey（不允许与服务端环境凭证混用）" },
        { status: 400 }
      ),
      };
    }
  }

  // WS-9 模型链：主模型在前，fallback ModelSpec 按序随后
  // （缺省无 fallback 时单元素链，语义与现状一致）
  const primaryProtocol = clientProtocol === "anthropic" ? "anthropic" : "openai";
  // Provider 级自定义头只作用于主请求：fallback 可能指向另一个端点，
  // 把 A 的头带过去既无意义也可能泄露会话标识
  const customHeaders = normalizeCustomHeaders(rawClientHeaders);
  // {{sessionId}} 占位符替换（真实实现在 @ginkgolab/models，测试直接测它）
  const resolvedCustomHeaders = customHeaders
    ? resolveSessionHeaderPlaceholders(customHeaders, sessionIdForEvents)
    : undefined;
  const modelChain: ResolvedModelSpec[] = [
    {
      model,
      apiKey,
      baseURL,
      protocol: primaryProtocol,
      // 会话 id 供身份层注入（如 opencode 的 x-opencode-session）
      ...(sessionIdForEvents ? { sessionId: sessionIdForEvents } : {}),
      ...(resolvedCustomHeaders ? { headers: resolvedCustomHeaders } : {}),
    },
    ...resiliencePolicy.fallbacks.map((fb) => ({
      model: fb.model,
      apiKey: fb.apiKey ?? apiKey,
      baseURL: fb.baseURL ?? baseURL,
      protocol: fb.protocol ?? primaryProtocol,
    })),
  ];

  return {
    kind: "params",
    params: {
      messages,
      model,
      temperature,
      reasoningEffort,
      openaiProviderOptions,
      anthropicProviderOptions,
      maxOutputTokens,
      anthropicMaxTokens,
      mode,
      confirm,
      actionPayload,
      maxSteps,
      taskTokenBudget,
      toolTimeoutMs,
      toolApprovalEnforcement,
      resiliencePolicy,
      modelChain,
    },
  };
}

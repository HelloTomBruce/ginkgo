import { streamText, generateText, createUIMessageStream, createUIMessageStreamResponse, stepCountIs, convertToModelMessages, type LlmMessage, type LlmTool, type LlmLanguageModel } from "./ai";
import {
  uiStreamErrorResponse,
  writeTransientPayload,
} from "./streamWriter";
import { isRecord } from "./toolHistorySanitize";
import { computeBudget, estimateTextTokens, projectMessages, resolveContextWindow, trimAfterSummaryCut, buildGenericSummaryPrompt, SUMMARY_MAX_TOKENS } from "./context";
import { withDeadlockGuard, createToolDeadlockState } from "./deadlockGuard";
import { withCacheBreakpointWrapper } from "./cacheBreakpoints";
import { buildLanguageModel as createConfiguredModel, defaultModelCatalog, SessionStreamHub, defaultStreamHub, FileTaskStore, RedisTaskStore, type TaskStore, type ResolvedModelSpec, DEFAULT_QUOTA_WINDOW_MS, InMemoryCostLedger, ModelPricingTable, createConsoleSink, newRunId } from "@ginkgolab/harness-core";
import { createAdmissionGate } from "./admission";
import { createResumableWriter } from "./resumable";
import { prepareTurn } from "./requestPrep";
import { resolveTurnParams } from "./modelParams";
import { assembleTurn } from "./turnAssembly";
import { sanitizeLocaleTag } from "./localeTag";
import { createFinishStage } from "./finishPipeline";
import { createHumanInputTool } from "./hitl";
import { handleAttemptFailure, pumpDataStream } from "./streamPipeline";
import { type AnalyzeHandler, type AnalyzeHandlerOptions } from "./contracts";
import { repairToolCallToFeedback, toolCallFeedbackTool, TOOL_CALL_FEEDBACK_NAME } from "./toolFeedback";
// 公共 API 面保持不变：既有 `from "./handler"` 的导入（index.ts / 测试）继续可用
export type {
  AnalyzeHandler,
  AnalyzeHandlerOptions,
  AnalyzeRequestBody,
  AppResolutionContext,
  AppSourceSummary,
  AuthContext,
  McpOptions,
  SessionContextMeta,
  SessionContextStore,
} from "./contracts";
export { resolveAppDeliverable } from "./deliverable";
export { normalizeCustomHeaders } from "./customHeaders";
export { normalizeTurn, type NormalizedTurn } from "./turnMode";
export { repairToolCallToFeedback } from "./toolFeedback";

/**
 * env → TaskStore（显式注入 opts.taskStore 时本函数不被调用——注入优先于 env，
 * 非法 env 值不影响注入方）。redis 模式为多副本后端，要求 REDIS_URL。
 */
function resolveTaskStoreFromEnv(): TaskStore | undefined {
  const storeKind = process.env.LLM_TASK_STORE ?? "memory";
  if (storeKind === "memory") return undefined;
  if (storeKind === "file") {
    return new FileTaskStore({ dir: process.env.LLM_TASK_STORE_DIR ?? "data/stream-tasks" });
  }
  if (storeKind === "redis") {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error(
        "LLM_TASK_STORE=redis 需要 REDIS_URL（如 redis://localhost:6379）；单进程部署请改用 memory 或 file。"
      );
    }
    return new RedisTaskStore({ url });
  }
  throw new Error(`不支持的 LLM_TASK_STORE=${storeKind}（可选 memory/file/redis）`);
}

/** 读正整数 env（缺省/非法返回 undefined，由选项缺省值接管） */
function envPositiveNumber(name: string): number | undefined {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * WS-12 请求级 tokenizer 解析：注入优先；env LLM_TOKENIZER=tiktoken 时
 * 按 config/model-tokenizer.json 映射动态加载（每请求解析 encoding，
 * 实例在 @ginkgolab/harness-core 内按 encoding 缓存）。未安装/未启用回退启发式。
 */
async function resolveRequestTokenizer(
  injected: { encode(text: string): number } | undefined,
  model: string,
  configPath: string
): Promise<{ encode(text: string): number } | undefined> {
  if (injected) return injected;
  if (process.env.LLM_TOKENIZER !== "tiktoken") return undefined;
  const { createTiktokenEstimator, resolveEncodingForModel } = await import(
    "@ginkgolab/harness-core"
  );
  const encoding = resolveEncodingForModel(model, configPath);
  return createTiktokenEstimator(encoding);
}

/** 组合多个 abort signal:任一触发即触发(Node 原生 AbortSignal.any 的类型安全替代) */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const combined = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      combined.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => combined.abort(s.reason), { once: true });
  }
  return combined.signal;
}

/**
 * LLM 编排门面（领域中立）：注入平台设施与应用接缝，返回可直接作为 Next POST
 * 路由的处理函数。应用领域逻辑（prompt/工具装配/交付物语义）全部经
 * resolveAppPrompt / resolveAppTools / deliverable / onTaskFinish 注入。
 */
/**
 * provider 边界的消息形状分流（v5 严格校验适配）：
 * - UIMessage 形状（parts 数组）→ convertToModelMessages 逐条转换
 *   （单条转换无跨消息依赖：assistant 工具 part 自包含展开为 assistant+tool 两条）；
 * - ModelMessage 兼容形状（content 字符串/数组，内部构造历史与重放）→ 原样直传
 *   （v5 streamText 接受；整体 convert 会因 tool role 无 parts 抛错）。
 */
/** v4 形态工具调用（顶层 toolInvocations / parts 内 tool-invocation 包裹）→ v5 扁平 tool part */
function legacyToolInvocationToPart(inv: Record<string, unknown>): Record<string, unknown> {
  const toolName = typeof inv.toolName === "string" ? inv.toolName : "tool";
  const state = typeof inv.state === "string" ? inv.state : "";
  const hasResult = "result" in inv || "output" in inv;
  const v5State =
    state === "partial-call"
      ? "input-streaming"
      : state === "call" || !hasResult
        ? "input-available"
        : "output-available";
  const input = inv.args ?? inv.input;
  const output = inv.output ?? inv.result;
  return {
    type: `tool-${toolName}`,
    toolCallId: typeof inv.toolCallId === "string" ? inv.toolCallId : "",
    toolName,
    state: v5State,
    ...(input !== undefined ? { input } : {}),
    ...(v5State === "output-available" ? { output } : {}),
  };
}

/** 服务端侧 legacy UI 消息（v4 形状）→ canonical v5 parts（convertToModelMessages 只认 v5 part） */
function normalizeLegacyUiParts(m: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (Array.isArray(m.parts)) {
    for (const part of m.parts) {
      if (!isRecord(part)) continue;
      if (part.type === "tool-invocation" && isRecord(part.toolInvocation)) {
        out.push(legacyToolInvocationToPart(part.toolInvocation));
      } else if (
        part.type === "reasoning" &&
        typeof part.text !== "string" &&
        typeof part.reasoning === "string"
      ) {
        const { reasoning: _legacy, ...rest } = part;
        void _legacy;
        out.push({ ...rest, type: "reasoning", text: part.reasoning });
      } else {
        out.push(part);
      }
    }
  }
  if (Array.isArray(m.toolInvocations)) {
    for (const inv of m.toolInvocations) {
      if (isRecord(inv)) out.push(legacyToolInvocationToPart(inv));
    }
  }
  if (typeof m.content === "string" && m.content && !out.some((p) => p.type === "text")) {
    out.unshift({ type: "text", text: m.content });
  }
  return out;
}

function toProviderMessages(
  messages: unknown[],
  onDowngrade?: (detail: string) => void
): unknown[] {
  return messages.flatMap((m) => {
    if (!isRecord(m)) return [m];
    // 无 parts / toolInvocations 的 ModelMessage 兼容形状原样直传
    if (!Array.isArray(m.parts) && !Array.isArray(m.toolInvocations)) return [m];
    const rawParts = Array.isArray(m.parts) ? (m.parts as unknown[]) : [];
    const needsLegacyNormalize =
      Array.isArray(m.toolInvocations) ||
      rawParts.some(
        (p) =>
          !isRecord(p) ||
          (p.type === "tool-invocation" && isRecord(p.toolInvocation)) ||
          (p.type === "reasoning" && typeof p.text !== "string" && typeof p.reasoning === "string")
      );
    const parts = needsLegacyNormalize
      ? normalizeLegacyUiParts(m)
      : (rawParts as Array<Record<string, unknown>>);
    if (!parts.length) return [];
    try {
      return convertToModelMessages([{ ...m, parts } as never], {
        ignoreIncompleteToolCalls: true,
      }) as unknown[];
    } catch (err) {
      // 单条不合规（畸形历史）不拖垮整轮：降级为纯文本 ModelMessage。
      // 绝不能原样返回 UIMessage——那会让整条 prompt 被 v5 校验拒绝。
      const role = m.role === "user" ? "user" : "assistant";
      const textParts = parts
        .filter((p): p is { type: string; text?: unknown } => isRecord(p) && p.type === "text")
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("");
      onDowngrade?.(
        `${String(m.role)} UIMessage 转换失败，降级为纯文本并丢弃非文本 part：${err instanceof Error ? err.message : String(err)}`
      );
      if (!textParts) return [];
      return [{ role, content: textParts }];
    }
  });
}

export function createAnalyzeHandler(
  opts: AnalyzeHandlerOptions
  // 显式返回类型：避免 dts 推断穿透到 undici-types（@types/node 的 fetch 类型族），
  // 导致发布产物类型声明不可移植（TS2742）。接口在下方 AnalyzeHandler 定义。
): AnalyzeHandler {
  const { sessions } = opts;
  // 注入替换缺省(需要 console+OTel 双写时由 app 侧传 compositeSink(consoleSink, otelSink))
  const telemetry = opts.telemetry ?? createConsoleSink();

  // env 解析集中在 handler 工厂；hub 只接收 TaskStore 接口，defaultStreamHub 永远保持内存缺省。
  // 显式注入 streamHub/taskStore 时跳过 env store 解析与校验（注入优先于 env）。
  const taskStore = opts.streamHub ? undefined : (opts.taskStore ?? resolveTaskStoreFromEnv());
  const streamHub =
    opts.streamHub ??
    (taskStore || opts.instanceId
      ? new SessionStreamHub({
          store: taskStore,
          instanceId: opts.instanceId,
          sink: telemetry,
          leaseTtlMs: envPositiveNumber("LLM_LEASE_TTL_MS"),
          sweepIntervalMs: envPositiveNumber("LLM_SWEEP_INTERVAL_MS"),
        })
      : defaultStreamHub);

  // WS-3 进程级并发准入上限:同时 running 的会话任务数超限即拒绝新任务(reconnect 不占名额)
  const envConcurrent = Number(process.env.LLM_MAX_CONCURRENT_TASKS);
  const maxConcurrentTasks = Math.min(
    Math.max(Number.isFinite(envConcurrent) && envConcurrent > 0 ? envConcurrent : 8, 1),
    64
  );
  // 进程级准入闸门：把「查 runningCount + 占位」收敛为原子操作（占位持有到任务注册成功）
  const admission = createAdmissionGate({
    limit: maxConcurrentTasks,
    runningCount: () => streamHub.runningCount(),
  });

  // WS-11 成本台账与配额：env 兜底（注入优先）。未配置配额且未注入台账时不建台账，
  // 记账与准入零行为变化；配置了配额但未注入台账则缺省内存台账（多副本部署必须
  // 显式注入 RedisCostLedger，进程内额度跨实例不可见——见 docs/llm-harness-multi-instance.md）。
  const envTenantTokenLimit = Number(process.env.LLM_TENANT_TOKEN_LIMIT);
  const quota =
    opts.quota ??
    (Number.isFinite(envTenantTokenLimit) && envTenantTokenLimit > 0
      ? {
          tenantTokenLimit: envTenantTokenLimit,
          windowMs: envPositiveNumber("LLM_QUOTA_WINDOW_MS") ?? DEFAULT_QUOTA_WINDOW_MS,
        }
      : undefined);
  const costLedger = opts.costLedger ?? (quota ? new InMemoryCostLedger() : undefined);
  const pricingTable = opts.pricing ?? new ModelPricingTable();
  const modelCatalog = opts.modelCatalog ?? defaultModelCatalog;

  // noApiKeyMessage 透传原始形态（静态串 | 按应用解析函数），中性缺省在
  // resolveTurnParams 决议——按请求的活跃应用取值（应用各自声明领域文案）
  const noApiKeyMessage = opts.noApiKeyMessage;
  const buildSummaryPrompt = opts.summaryPromptBuilder ?? buildGenericSummaryPrompt;

  const POST = async function (req: Request) {
    const runId = newRunId();
    let releaseAdmission: (() => void) | undefined;
    /** 本轮是否因 HITL 挂起而收尾（跨 createDataStreamResponse 作用域传递） */
    let suspendedThisRun = false;
    try {
      const prepared = await prepareTurn({
        req,
        opts,
        telemetry,
        runId,
        streamHub,
        maxConcurrentTasks,
        admission,
        quota,
        costLedger,
      });
      if (prepared.kind === "response") return prepared.response;
      if (prepared.turn.lease) {
        const lease = prepared.turn.lease;
        releaseAdmission = () => lease.release();
      }
      const {
        rawBody,
        auth,
        tenantId,
        clientAppId,
        deliverable,
        messages: sanitized,
        sessionIdForEvents,
      } = prepared.turn;

      const {
        sources: clientSources,
        sessionId: clientSessionId,
        contextWindow: clientContextWindow,
        resume: clientResume,
        locale: rawLocale,
        outputLocale: rawOutputLocale,
      } = rawBody;
      // 边界归一化：这两个值会内插进系统提示词（见 localeTag.ts 的注释）
      const clientLocale = sanitizeLocaleTag(rawLocale);
      const clientOutputLocale = sanitizeLocaleTag(rawOutputLocale);

      const paramsResult = await resolveTurnParams({
        rawBody,
        auth,
        sanitizedMessages: sanitized,
        clientAppId,
        defaultAppId: opts.defaultAppId ?? "app",
        clientSessionId,
        sessionIdForEvents,
        noApiKeyMessage,
        resolveWorkspaceAttachment: opts.resolveWorkspaceAttachment,
        telemetry,
        runId,
      });
      if (paramsResult.kind === "response") return paramsResult.response;
      const {
        messages,
        model,
        temperature,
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
        resiliencePolicy,
        modelChain,
      } = paramsResult.params;

      // run_start:守卫(凭证/Key)全部通过,分析真正开始
      telemetry.emit({
        type: "run_start",
        runId,
        sessionId: sessionIdForEvents,
        mode,
        model,
        maxSteps,
        // 注入 authenticate 时透传鉴权上下文（未注入时字段缺省，行为与现状一致）
        ...(auth ? { principal: auth.principal, tenantId } : {}),
      });

      /**
       * 按模型链上的某个 ModelSpec 装配 languageModel（委托 providers/factory 装配）。
       * anthropic 协议叠加 Prompt Caching 滑动断点中间件（openai 走自动前缀缓存不包装）
       */
      const buildLanguageModel = (spec: ResolvedModelSpec): LlmLanguageModel => {
        const base = createConfiguredModel(spec, {
          resiliencePolicy,
          telemetryHooks: {
            onRetry: (info) => {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "PROVIDER_RETRY",
                detail: `第 ${info.attempt} 次重试(${info.errorClass})，等待 ${info.delayMs}ms：${info.reason}`,
              });
            },
            onCircuitBreak: (info) => {
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "REPETITION_CIRCUIT",
                detail: `输出重复循环已熔断:连续 ${info.repeats} 行相同,已产出 ${info.totalChars} 字符`,
              });
            },
          },
        });
        // anthropic 协议叠加缓存断点中间件（transformParams 每次调用前改写
        // 最终 prompt——覆盖多步循环中 SDK 流内追加的 responseMessages）
        return withCacheBreakpointWrapper(spec, base);
      };

      const languageModel = buildLanguageModel(modelChain[0]);

      const { loadedTools, systemPrompt: systemFinal, sessionCtx } = await assembleTurn({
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
        });

      // 断点续跑写入器：归属终态语义（finishPipeline 判定 termination 后调用；
      // onError 的 aborted 兜底也用它），不再由装配阶段持有。
      const persistResumable = createResumableWriter({
        sessions,
        sessionId: typeof clientSessionId === "string" ? clientSessionId : undefined,
        runId,
      });

      // ========== 上下文治理（投影式压缩，设计见 context.ts） ==========
      // sessionCtx 已在上方提前读取(投影锚点)
      /**
       * 按当前模型解析上下文窗口并重算投影预算。WS-9 控制者裁决：客户端 contextWindow
       * hint 仅对主模型生效；fallback 模型只用查表值（hint 传 undefined），
       * 切换时在模型链循环内对本模型重解析并重算投影。
       */
      const projectForModel = async (
        modelName: string,
        hint: unknown,
        summaryModel: LlmLanguageModel
      ): Promise<{ system: string; messages: LlmMessage[] }> => {
        const contextWindow = resolveContextWindow(modelName, hint, modelCatalog);
        const budget = computeBudget(contextWindow, maxOutputTokens);
        const projection = projectMessages({
          messages: messages as LlmMessage[],
          budget,
          anchorTokens: sessionCtx?.lastPromptTokens,
          systemTokens: estimateTextTokens(systemFinal),
          tokenizer: await resolveRequestTokenizer(
            opts.tokenizer,
            model,
            opts.tokenizerConfigPath ??
              `${process.cwd()}/config/model-tokenizer.json`
          ),
        });

        let systemOut = systemFinal;
        let messagesOut = projection.messages;
        if (projection.summarizeUpToIndex >= 0) {
          const covered = projection.messages.slice(
            0,
            projection.summarizeUpToIndex + 1
          );
          const lastCovered = covered[covered.length - 1] as
            | { id?: unknown }
            | undefined;
          // 游标优先用消息 id；LlmMessage 无 id 时退化为下标标记（单调递增语义）
          const marker =
            typeof lastCovered?.id === "string"
              ? (lastCovered.id as string)
              : `index:${projection.summarizeUpToIndex}`;
          let summary =
            sessionCtx?.summaryUptoMessageId === marker
              ? sessionCtx.summary
              : undefined;
          if (!summary) {
            try {
              const generated = await generateText({
                model: summaryModel,
                maxOutputTokens: SUMMARY_MAX_TOKENS,
                temperature: 0,
                messages: [
                  {
                    role: "user",
                    content: buildSummaryPrompt({
                      covered,
                      previousSummary: sessionCtx?.summary,
                      appId: clientAppId,
                    }),
                  },
                ],
              });
              summary = generated.text.trim();
              if (summary && sessions && typeof clientSessionId === "string") {
                await sessions
                  .updateContext(clientSessionId, {
                    summary,
                    summaryUptoMessageId: marker,
                  })
                  .catch(() => {});
              }
            } catch (err) {
              // 摘要失败不阻塞分析：退化为 pruning 投影（模型端溢出由压缩恢复语义兜底）
              telemetry.emit({
                type: "warn",
                runId,
                sessionId: sessionIdForEvents,
                code: "SUMMARY_FAILED",
                detail: err instanceof Error ? err.message : String(err),
              });
            }
          }
          if (summary) {
            systemOut = `${systemFinal}\n\n## 此前会话摘要\n${summary}`;
            messagesOut = trimAfterSummaryCut(
              projection.messages.slice(projection.summarizeUpToIndex + 1)
            );
          }
        }
        if (projection.pruned || projection.summarizeUpToIndex >= 0) {
          telemetry.emit({
            type: "context_projection",
            runId,
            sessionId: sessionIdForEvents,
            estimated: projection.estimatedPromptTokens,
            triggerAt: budget.triggerAt,
            pruned: projection.prunedCount,
            summarized: projection.summarizeUpToIndex >= 0,
          });
        }
        return { system: systemOut, messages: messagesOut };
      };

      const primaryProjection = await projectForModel(
        model,
        clientContextWindow,
        languageModel
      );
      const system = primaryProjection.system;
      const projectedMessages = primaryProjection.messages;

      const runStartTs = Date.now();
      // 任务级中止控制器:abortTask(用户停止/看门狗超时)经 hub 触发后传导进
      // streamText 并以 error 语义终止订阅;预算熔断走独立 controller——只取消
      // provider 生成,流自然收尾(客户端已收到 task_finish,订阅不得 error)
      const taskAbortController = new AbortController();
      const budgetAbortController = new AbortController();
      // HITL 挂起独立控制器：语义是「正常暂停」，绝不复用预算/用户停止通道——
      // 复用会让中止落进 abort 白名单 → onError → STREAM_ERROR + resumable(aborted)，
      // 把一次干净的挂起写成失败终态（历史缺陷）。
      const suspendAbortController = new AbortController();
      // 参数死锁熔断的签名失败计数（per-task 生命周期，跨模型链 fallback 重试存活）
      const deadlockState = createToolDeadlockState();

      // v5：createUIMessageStream（execute 回调式组装 writer）→ Response。
      // onError 在流错误时返回客户端可见文案（缺省脱敏），语义与 v4 对齐
      const rawResponse = createUIMessageStreamResponse({
        stream: createUIMessageStream({
        execute: async ({ writer: dataStream }) => {
          // 平台通用流式心跳保活（Keep-Alive）：每 15 秒下发一条瞬态数据分块
          // （transient：只给在途订阅、不落消息 parts），确保模型长思考或工具
          // 长耗时执行期间 TCP 管道与 HTTP 代理始终活跃，防御 Socket 空闲断开
          const keepAliveTimer = setInterval(() => {
            try {
              writeTransientPayload(dataStream, { type: "keep_alive", ts: Date.now() });
            } catch {
              // 流若已关闭，忽略写入异常
            }
          }, 15000);

          try {
          // 收尾管道：终态工具 + 步级证据/预算 + 收尾判定（状态封装在模块内）
          const finishStage = createFinishStage({
            telemetry,
            runId,
            sessionIdForEvents,
            dataStream,
            deliverable,
            mode,
            confirm,
            clientAppId,
            clientSessionId,
            sessions,
            taskTokenBudget,
            budgetAbortController,
            persistResumable,
            pricingTable,
            costLedger,
            tenantId,
            model,
            startTs: runStartTs,
            onTaskFinish: opts.onTaskFinish,
          });
          const finishTaskTool = finishStage.finishTaskTool;

          const requestHumanInputTool = createHumanInputTool({
            telemetry,
            runId,
            sessionIdForEvents,
            dataStream,
            sessions,
            clientSessionId,
            // 挂起生效：先写挂起终态（task_finish / awaiting_human_input / paused，
            // 并清 resumable），再切断 provider 生成。中止造成的流中断在下方被
            // 识别为「正常收尾」吞掉——不产生 error 分块、不写 STREAM_ERROR。
            onSuspended: () => {
              suspendedThisRun = true;
              finishStage.markSuspended();
              suspendAbortController.abort("human_input_suspended");
            },
          });

          // WS-9 模型链循环：主模型 fetch 层重试用尽后按序切换 fallback ModelSpec 重发整个
          // streamText。诚实重试边界——仅当未产出任何 content 分块才允许切换（客户端已见
          // 部分内容，重跑会重复输出）；此类失败发 MID_STREAM_FAILURE 遥测后按 onError 报错。
          let chainIndex = 0;
          let attemptSystem = system;
          let attemptMessages = projectedMessages;
          const emitDowngrade = (detail: string) =>
            telemetry.emit({
              type: "warn",
              runId,
              sessionId: sessionIdForEvents,
              code: "PROVIDER_MESSAGE_DOWNGRADE",
              detail,
            });
          let attemptProviderMessages = toProviderMessages(attemptMessages, emitDowngrade);

          for (;;) {
            const spec = modelChain[chainIndex];
            let emittedContent = false;
            try {
              const result = streamText({
                // 主模型复用上方为摘要生成装配的 languageModel(同一 ModelSpec),
                // fallback 模型才现场装配
                model:
                  chainIndex === 0
                    ? languageModel
                    : buildLanguageModel(spec),
                system: attemptSystem,
                // 投影后的消息（存储层历史不动；无治理需求时与入参一致）。
                // provider 边界形状分流：客户端 UIMessage（v5 无 content 只有 parts）
                // 逐条转 ModelMessage（直传会被 v5 严格校验拒绝）；ModelMessage
                // 兼容形状（内部构造历史/重放）原样直传
                messages: attemptProviderMessages as LlmMessage[],
                ...(temperature !== undefined ? { temperature } : {}),
                // 推理参数按当前链路协议选用（fallback 可能切换协议，须随 spec 走）：
                // - openai 兼容端点：reasoningEffort（o1/o3/R1 等的思考力度）
                // - anthropic 端点：Extended Thinking 物理级思考预算（budget_tokens）
                providerOptions:
                  spec.protocol === "anthropic"
                    ? anthropicProviderOptions
                    : openaiProviderOptions,
                // v5 参数名 maxOutputTokens（透传 max_tokens；Anthropic 端点必填，
                // 且开启 thinking 时必须严格大于 budget_tokens，anthropic 分支已按需抬升）
                maxOutputTokens: spec.protocol === "anthropic" ? anthropicMaxTokens : maxOutputTokens,
                // 任务中止信号:任一来源(硬停止/预算熔断)取消 provider 生成
                abortSignal: anySignal([
                  taskAbortController.signal,
                  budgetAbortController.signal,
                  suspendAbortController.signal,
                ]),
                tools: {
                  // 参数死锁熔断守卫：同参连续失败的工具调用第 3 次起不再真实执行
                  // （finish_task/兜底反馈工具不包——终态工具有自己的拒绝语义）
                  ...withDeadlockGuard(loadedTools, deadlockState, {
                    onFuse: ({ toolName, failureCount }) => {
                      telemetry.emit({
                        type: "warn",
                        runId,
                        sessionId: sessionIdForEvents,
                        code: "TOOL_DEADLOCK_FUSED",
                        detail: `工具 ${toolName} 同参失败 ${failureCount} 次，已熔断拦截重复调用`,
                      });
                    },
                  }),
                  finish_task: finishTaskTool,
                  // HITL 任务中挂起（plan 档不装配：规划期模型本就以文本提问）
                  ...(mode !== "plan"
                    ? { request_human_input: requestHumanInputTool }
                    : {}),
                  // 坏工具调用兜底：experimental_repairToolCall 的重定向目标
                  [TOOL_CALL_FEEDBACK_NAME]: toolCallFeedbackTool,
                } as Record<string, LlmTool>,
                // 兜底工具对模型隐藏（activeTools 只过滤模型可见列表，repair
                // 重定向后的执行走完整 tools 表不受影响）——防止模型主动调用
                // 或模仿其命名
                activeTools: [
                  ...Object.keys(loadedTools),
                  "finish_task",
                  ...(mode !== "plan" ? ["request_human_input"] : []),
                ],
                // v5：步数预算从 maxSteps 改为 stopWhen 停止条件（stepCountIs）
                stopWhen: stepCountIs(maxSteps),
                // 坏工具调用（参数校验失败/工具名不存在）不终结流：重定向到兜底
                // 反馈工具，错误+目标工具 schema 以 tool result 反馈给模型自我纠正
                // （v5：experimental_repairToolCall 名称保留，回调形状变更——
                // inputSchema(toolName) 函数取代 parameterSchema，返回 input 取代 args）
                experimental_repairToolCall: async (options) => {
                  const repaired = await repairToolCallToFeedback({
                    toolCall: options.toolCall,
                    error: options.error,
                    inputSchema: options.inputSchema,
                  });
                  if (repaired) {
                    // 坏调用根因可诊断：模型原始输出与校验失败原因全量落遥测
                    let detail = "";
                    try {
                      const parsed = JSON.parse(repaired.input) as {
                        reason?: string;
                        argsText?: string;
                      };
                      detail = `${parsed.reason ?? ""} | 原始args=${parsed.argsText ?? ""}`;
                    } catch {
                      detail = repaired.input;
                    }
                    telemetry.emit({
                      type: "warn",
                      runId,
                      sessionId: sessionIdForEvents,
                      code: "TOOL_CALL_REPAIRED",
                      detail,
                    });
                  }
                  return repaired;
                },
                // 韧性边界标记：text/reasoning/tool-input 任一分块落地即置位——
                // 这些分块都会写进客户端流（客户端可见即视为已产出）；工具输出
                // 不置位的话，工具已执行后重发 streamText 会重复执行数据源查询
                // （副作用）。v5 part 名：reasoning→reasoning-start/delta、
                // tool-call→tool-input-available、tool-call-delta→tool-input-delta
                onChunk: ({ chunk }) => {
                  const t = (chunk as { type?: string }).type ?? "";
                  if (
                    t === "text-delta" ||
                    t === "text-start" ||
                    t === "reasoning-start" ||
                    t === "reasoning-delta" ||
                    t === "tool-input-start" ||
                    t === "tool-input-delta" ||
                    t === "tool-call" ||
                    t === "tool-result" ||
                    // v5 fullStream 的工具失败分块：工具已执行（可能有副作用）后
                    // 必须视为已产出，禁止 fallback 重跑同一调用
                    t === "tool-error"
                  ) {
                    emittedContent = true;
                  }
                },
                onStepFinish: finishStage.onStepFinish,
                onFinish: finishStage.onFinish,
              });

              // 消费「会抛错」的流：mergeIntoDataStream 在真实 SDK 下永不 reject——
              // 其内部 merge() 把 provider 失败吞成 data stream error part，fallback
              // 决策必须建立在真实抛错的迭代上。字节输出与 mergeIntoDataStream 等价
              // （同一 toDataStreamInternal 管线），错误则抛给下方 catch 做分类。
              await pumpDataStream(result, dataStream);
              return;
            } catch (err) {
              // 挂起中止：终态已由 markSuspended 写入，流在此自然结束（不 rethrow、
              // 不切 fallback、不进 onError）——客户端输入框因此立刻解锁。
              if (finishStage.isSuspended()) return;
              const outcome = await handleAttemptFailure({
                err,
                spec,
                chainIndex,
                modelChain,
                emittedContent,
                aborted:
                  taskAbortController.signal.aborted ||
                  budgetAbortController.signal.aborted ||
                  suspendAbortController.signal.aborted,
                telemetry,
                runId,
                sessionIdForEvents,
                dataStream,
              });
              if (outcome.kind === "rethrow") throw err;
              if (outcome.kind === "return") return;
              // 切换 fallback：重解析上下文窗口并按新模型重算投影
              chainIndex = outcome.nextIndex;
              const next = modelChain[chainIndex];
              const nextProjection = await projectForModel(
                next.model,
                undefined,
                buildLanguageModel(next)
              );
              attemptSystem = nextProjection.system;
              attemptMessages = nextProjection.messages;
              attemptProviderMessages = toProviderMessages(attemptMessages, emitDowngrade);
            }
          }
          } finally {
            clearInterval(keepAliveTimer);
          }
        },
        onError: (err: unknown) => {
          // 挂起中止不是错误：终态已写入，这里只保留无噪声的收束（理论不可达，
          // 因为 execute 内已吞掉挂起中止；保留分支防未来重构回退）
          if (suspendedThisRun) return "";
          // 用户停止/中止类流错误：onFinish 不再触发，resumable 标记在此持久化
          // （预算/步数类终态已由 onFinish persistResumable 覆盖，此处去重无害——
          // 同值增量合并）
          if (
            taskAbortController.signal.aborted ||
            budgetAbortController.signal.aborted
          ) {
            persistResumable("aborted", "truncated");
          }
          telemetry.emit({
            type: "error",
            runId,
            sessionId: sessionIdForEvents,
            code: "STREAM_ERROR",
            detail: err instanceof Error ? err.message : String(err),
          });
          return err instanceof Error ? err.message : String(err);
        },
        }),
      });

      if (clientSessionId) {
        return await streamHub.registerAndConsume(clientSessionId, rawResponse, {
          runId,
          abortController: taskAbortController,
          tenantId,
        });
      }
      return rawResponse;
    } catch (err: unknown) {
      if (suspendedThisRun) return new Response(null, { status: 204 });
      telemetry.emit({
        type: "error",
        runId,
        code: "HANDLER_ERROR",
        detail: err instanceof Error ? err.message : String(err),
      });
      const errorMessage = err instanceof Error ? err.message : "Unknown error";
      // v5 SSE 包裹的错误响应（裸 NDJSON 会被客户端 SSE 解析器静默忽略——见
      // streamWriter.uiStreamErrorResponse 注释）；泄露面与 v4 对齐（err.message）
      return uiStreamErrorResponse(errorMessage);
    } finally {
      releaseAdmission?.();
      releaseAdmission = undefined;
    }
  };

  POST.isSessionRunning = (sessionId: string, tenantId?: string) =>
    streamHub.hasRunningTask(sessionId, tenantId);
  POST.abortSession = (sessionId: string, tenantId?: string) =>
    streamHub.abortTask(sessionId, "user", tenantId);
  POST.streamHub = streamHub;
  // WS-11 应用层出口：GET /api/usage 经此读取台账（未启用时为 undefined）
  POST.costLedger = costLedger;

  return POST;
}

import type { LlmDataStreamWriter } from "./ai";
import { writeDataPayload } from "./streamWriter";
import {
  computeCostUsd,
  createTerminationTool,
  type CostLedger,
  type ModelPricingTable,
  type RunId,
  type TelemetrySink,
} from "@ginkgolab/harness-core";
import type { AppTaskFinishEvent, TurnMode } from "@ginkgolab/app-sdk";
import type { SessionContextStore } from "./contracts";
import { RESUMABLE_TERMINATIONS } from "./resumable";

/**
 * HITL 挂起终态词汇（终止原因 + 状态）：
 * 挂起是**正常收尾**（等用户回复），不是错误也不是截断——不得写 resumable 标记，
 * 也不得发 STREAM_ERROR（历史缺陷：走预算中止通道 → 客户端收到流错误）。
 */
export const SUSPENSION_TERMINATION = "awaiting_human_input";
export const SUSPENSION_STATUS = "paused";

/** 从 step 结果的 providerMetadata 提取缓存命中的 prompt token 数。 */
function extractCachedPromptTokens(providerMetadata: unknown): number | undefined {
  if (!providerMetadata || typeof providerMetadata !== "object") return undefined;
  const meta = providerMetadata as Record<string, Record<string, unknown> | undefined>;
  const anthropicCacheRead = meta.anthropic?.cacheReadInputTokens;
  if (typeof anthropicCacheRead === "number" && Number.isFinite(anthropicCacheRead)) {
    return anthropicCacheRead;
  }
  const openaiCached = meta.openai?.cachedPromptTokens;
  if (typeof openaiCached === "number" && Number.isFinite(openaiCached)) {
    return openaiCached;
  }
  return undefined;
}

/** 交付物契约（resolveAppDeliverable 的返回形状） */
export interface FinishDeliverable {
  evidenceMarkers: string[];
  planModeMarkers: string[];
  toolDescription: string;
  rejectReason: string;
  wrapUpWithArtifact: string;
  wrapUpPlainText: string;
}

/**
 * v5 LanguageModelUsage 形状（仅本管道消费的字段）：
 * inputTokens/outputTokens/totalTokens/cachedInputTokens——v4 的
 * promptTokens/completionTokens 已更名；平台下发 payload（context_usage/
 * finops_cost/costLedger）字段名保持自有契约不变。
 */
export interface StepFinishEvent {
  text?: string;
  toolCalls?: Array<{ toolName: string }>;
  finishReason?: string;
  usage?: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    cachedInputTokens?: number | null;
  };
  providerMetadata?: unknown;
}

export interface FinishStageDeps {
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
  dataStream: LlmDataStreamWriter;
  deliverable: FinishDeliverable;
  mode: TurnMode;
  confirm: boolean;
  clientAppId: string;
  clientSessionId?: string;
  sessions?: SessionContextStore;
  taskTokenBudget: number | null;
  budgetAbortController: AbortController;
  persistResumable: (termination: string, status: string) => void;
  pricingTable?: ModelPricingTable;
  costLedger?: CostLedger;
  tenantId: string;
  model: string;
  startTs: number;
  /**
   * 收尾钩子（与 contracts.AnalyzeHandlerOptions.onTaskFinish 同型）：
   * 事件形状以 app-sdk 的 AppTaskFinishEvent 为唯一事实来源。
   */
  onTaskFinish?: (
    event: Omit<AppTaskFinishEvent, "sessions"> & { sessions?: SessionContextStore }
  ) => Promise<void> | void;
}

/** 收尾阶段：终态工具 + 步级证据累计/预算熔断 + 收尾遥测/记账/落盘 */
export interface FinishStage {
  finishTaskTool: ReturnType<typeof createTerminationTool>;
  onStepFinish: (event: StepFinishEvent) => void;
  onFinish: (event: {
    usage?: { inputTokens?: number | null; outputTokens?: number | null };
  }) => void;
  /**
   * 标记本轮因 HITL 挂起而收尾：下发 `task_finish{awaiting_human_input, paused}`、
   * 清 resumable、发遥测；随后的 provider 中止不再产生错误终态（onFinish 被抑制）。
   * 幂等：重复调用只生效一次。
   */
  markSuspended: () => void;
  /** 是否已挂起（编排层据此判断中止是否属于「正常收尾」） */
  isSuspended: () => boolean;
}

/**
 * 收尾管道（领域中立）：显式终态工具、交付物证据累计、预算熔断、终态判定、
 * 断点续跑写入、成本记账与收尾钩子。所有状态封装在本阶段内部。
 */
export function createFinishStage(deps: FinishStageDeps): FinishStage {
  const {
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
    startTs,
    onTaskFinish,
  } = deps;

  let stepIndex = 0;
  let prevStepTs = startTs;
  let lastStepPromptTokens: number | undefined;
  let lastStepFinishReason: string | undefined;
  let explicitFinishDetails: { status: string; summary?: string } | undefined;
  /** 最后一步的模型文本(onTaskFinish 钩子据此提取编排状态) */
  let lastStepText: string | undefined;
  // 交付物证据:跨步骤累计（证据标记命中或实质性文本产出）
  let hasArtifactEvidence = false;
  // plan 档允许的产物标记是否出现（用于模式—产物一致性遥测）
  let hasPlanModeMarker = false;
  let totalTextChars = 0;
  // WS-3 累计 token 计量(prompt+completion 总和):启用预算时超限立即终态+中止;
  // 未配置预算(缺省)只计量不熔断
  let totalTokens = 0;
  let budgetExceeded = false;
  // 缓存命中 token 累计（anthropic cacheRead / openai cached，per-task 生命周期）
  let totalCachedPromptTokens = 0;
  // HITL 挂起标记：一旦置位，本轮终态由 markSuspended 决定，onFinish 不再二次收尾
  let suspended = false;

// 双重终态机制：显式终态工具 finish_task（基于 @ginkgolab/harness-core 终态契约）
const finishTaskTool = createTerminationTool({
  toolName: "finish_task",
  description: deliverable.toolDescription,
  assertion: () => {
    // 服务端不变量: 校验任务是否有实质性产出证据
    // 产出形式包含：交付物证据标记命中（应用契约声明）、或实质性文本内容。
    // 唯有两者皆无（模型未输出任何实质内容却宣告完成）时，才予以拒绝，避免空跑兜底。
    const hasOutputEvidence = hasArtifactEvidence || totalTextChars > 0;
    return {
      passed: hasOutputEvidence,
      rejectReason: deliverable.rejectReason,
    };
  },
  onSignalRejected: () => {
    telemetry.emit({
      type: "warn",
      runId,
      sessionId: sessionIdForEvents,
      code: "FINV_GATE_REJECTED",
      detail: `finish_task(completed) 被拒:无任何实质性产出证据`,
    });
  },
  onSignalAccepted: (sig) => {
    explicitFinishDetails = {
      status: sig.status,
      summary: sig.deliverableSummary,
    };
    writeDataPayload(dataStream, {
      type: "task_finish",
      termination: "explicit",
      status: sig.status,
      summary: sig.deliverableSummary ?? "",
      resumable: false,
    }, "task_finish");
  },
  resolveMessage: () => {
    return hasArtifactEvidence
      ? deliverable.wrapUpWithArtifact
      : deliverable.wrapUpPlainText;
  },
});

  const onStepFinish = (event: StepFinishEvent): void => {
    const { text, toolCalls, finishReason, usage, providerMetadata } = event;
      stepIndex++;
      if (typeof text === "string" && text.length > 0) {
        lastStepText = text;
        totalTextChars += text.trim().length;
        // 交付物证据跨步骤累计(报告与交付物可能分步输出)
        if (deliverable.evidenceMarkers.some((m) => text.includes(m))) {
          hasArtifactEvidence = true;
        }
        if (deliverable.planModeMarkers.some((m) => text.includes(m))) {
          hasPlanModeMarker = true;
        }
      }
      lastStepFinishReason = finishReason;
      const stepDurationMs = Date.now() - prevStepTs;
      prevStepTs = Date.now();
      // 缓存用量提取：v5 优先 usage.cachedInputTokens（SDK 统一口径），
      // providerMetadata（anthropic cacheReadInputTokens / openai cachedPromptTokens）
      // 作兜底；字段可能为 null，按 number 防御
      const stepCachedPromptTokens =
        typeof usage?.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens)
          ? usage.cachedInputTokens
          : extractCachedPromptTokens(providerMetadata);
      if (stepCachedPromptTokens !== undefined) {
        totalCachedPromptTokens += stepCachedPromptTokens;
      }
      telemetry.emit({
        type: "step_finish",
        runId,
        sessionId: sessionIdForEvents,
        step: stepIndex,
        finishReason: finishReason ?? "unknown",
        toolCalls: (toolCalls ?? []).map((c) => c.toolName),
        promptTokens:
          typeof usage?.inputTokens === "number" ? usage.inputTokens : undefined,
        cachedPromptTokens: stepCachedPromptTokens,
        durationMs: stepDurationMs,
      });
      if (usage && typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens)) {
        lastStepPromptTokens = usage.inputTokens;
        // 单步完成后即时向下发送最新单步 token 用量（实时平滑刷新）
        // 平台 payload 字段 promptTokens 保持自有契约（前端消费面不变）
        writeDataPayload(dataStream, {
          type: "context_usage",
          promptTokens: usage.inputTokens,
          ...(stepCachedPromptTokens !== undefined
            ? { cachedPromptTokens: stepCachedPromptTokens }
            : {}),
        }, "context_usage");
      }
      // 累计预算熔断(仅在显式配置预算时启用):超限写终态并中止 provider
      // (客户端按既有 status=truncated 渲染)
      if (usage) {
        const p =
          typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens)
            ? usage.inputTokens
            : 0;
        const c =
          typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens)
            ? usage.outputTokens
            : 0;
        totalTokens += p + c;
        if (taskTokenBudget !== null && !budgetExceeded && totalTokens > taskTokenBudget) {
          budgetExceeded = true;
          writeDataPayload(dataStream, {
            type: "task_finish",
            termination: "budget_exhausted",
            status: "truncated",
            resumable: true,
          }, "task_finish");
          // 仅取消 provider(独立 controller),不触发 hub 的 error 语义——
          // 流随后自然关闭,订阅者正常收到已写入的终态分块
          budgetAbortController.abort();
          telemetry.emit({
            type: "warn",
            runId,
            sessionId: sessionIdForEvents,
            code: "BUDGET_EXHAUSTED",
            detail: `累计 ${totalTokens} tokens 超预算 ${taskTokenBudget},已中止任务`,
          });
        }
      }
    // token 锚点回写与流式用量下发：
    // 关键修复：必须使用最后一步实际发往 LLM 的单步 promptTokens，不能使用 AI SDK 多步工具调用的累加值
  };

  const onFinish = ({
    usage,
  }: {
    usage?: { inputTokens?: number | null; outputTokens?: number | null };
  }): void => {
    // 已按挂起收尾：中止后的 onFinish（若仍被调用）不得覆盖终态
    if (suspended) return;
    const actualPromptTokens = lastStepPromptTokens ?? usage?.inputTokens;
    if (typeof actualPromptTokens === "number" && Number.isFinite(actualPromptTokens)) {
      writeDataPayload(dataStream, {
        type: "context_usage",
        promptTokens: actualPromptTokens,
        ...(totalCachedPromptTokens > 0
          ? { cachedPromptTokens: totalCachedPromptTokens }
          : {}),
      }, "context_usage");
    }

    // 双重终态判定：若未被显式 finish_task 捕获，则评估预算熔断/自然停止/截断兜底
    let termination: string;
    let status: string;
    if (!explicitFinishDetails) {
      if (budgetExceeded) {
        // 预算终态已在 onStepFinish 写入,此处仅对齐遥测口径,不重复下发
        termination = "budget_exhausted";
        status = "truncated";
      } else if (lastStepFinishReason === "stop" || lastStepFinishReason === undefined) {
        termination = "natural";
        status = "completed";
      } else if (lastStepFinishReason === "length") {
        termination = "step_limit_reached";
        status = "truncated";
      } else if (lastStepFinishReason === "tool-calls") {
        // 关键修复：模型在最后一步声明调用工具，但流已终结（说明达到 maxSteps 步数上限或工具未能执行）
        // 属于异常截断，诚实对齐为 step_limit_reached / truncated，绝不粉饰为 completed
        termination = "step_limit_reached";
        status = "truncated";
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "EMPTY_OR_UNEXECUTED_TOOL_CALLS",
          detail: `最后一步 finishReason 为 tool-calls 但流已终结，判定为步数上限到达或未执行工具截断`,
        });
      } else {
        termination = lastStepFinishReason ?? "unknown";
        status = "completed";
      }
      if (!budgetExceeded) {
        writeDataPayload(dataStream, {
          type: "task_finish",
          termination,
          status,
          resumable: RESUMABLE_TERMINATIONS.has(termination),
        }, "task_finish");
      }
    } else {
      termination = "explicit";
      status = explicitFinishDetails.status;
    }
    persistResumable(termination, status);
    const runDurationMs = Date.now() - startTs;
    telemetry.emit({
      type: "task_finish",
      runId,
      sessionId: sessionIdForEvents,
      termination,
      status,
      totalPromptTokens:
        typeof usage?.inputTokens === "number" ? usage.inputTokens : undefined,
      totalCompletionTokens:
        typeof usage?.outputTokens === "number" ? usage.outputTokens : undefined,
      durationMs: runDurationMs,
    });

    // WS-11 成本计算与显式化下发（持久 data part，客户端可在消息底部显示耗时/tokens/美元消耗）
    const recordedPrompt =
      typeof usage?.inputTokens === "number" ? usage.inputTokens : 0;
    const recordedCompletion =
      typeof usage?.outputTokens === "number" ? usage.outputTokens : 0;
    const totalRecordedTokens = recordedPrompt + recordedCompletion;
    const pricing = pricingTable?.priceFor(model);
    const costUsd = pricing
      ? computeCostUsd(pricing, recordedPrompt, recordedCompletion, {
          // 缓存命中按 cacheRead 折价计费（缺 pricing 表时仍只记量）
          cachedPromptTokens:
            totalCachedPromptTokens > 0 ? totalCachedPromptTokens : undefined,
        })
      : undefined;

    const finopsPayload = {
      type: "finops_cost",
      model,
      promptTokens: recordedPrompt,
      completionTokens: recordedCompletion,
      totalTokens: totalRecordedTokens,
      durationMs: runDurationMs,
      ...(typeof costUsd === "number" ? { costUsd } : {}),
    };
    // v5：writeData+writeMessageAnnotation 双通道并入单一持久 data part
    writeDataPayload(dataStream, finopsPayload, "finops_cost");

    // fire-and-forget，台账失败不阻塞主链路。
    if (costLedger) {
      void costLedger
        .record({
          runId,
          tenantId,
          sessionId: sessionIdForEvents,
          model,
          promptTokens: recordedPrompt,
          completionTokens: recordedCompletion,
          ...(totalCachedPromptTokens > 0
            ? { cachedPromptTokens: totalCachedPromptTokens }
            : {}),
          ...(costUsd !== undefined ? { costUsd } : {}),
          finishedAt: Date.now(),
        })
        .catch(() => {});
    }

    // 模式—产物一致性：plan 轮产出了交付物却没有 plan 档允许的标记
    // （典型：规划轮直接吐完整看板）。不裁剪输出，只留痕。
    if (mode === "plan" && hasArtifactEvidence && !hasPlanModeMarker) {
      telemetry.emit({
        type: "warn",
        runId,
        sessionId: sessionIdForEvents,
        code: "PLAN_MODE_DELIVERABLE_VIOLATION",
        detail: `app=${clientAppId} markers=${deliverable.evidenceMarkers.join(",")}`,
      });
    }

    // 应用收尾钩子（fire-and-forget）：登记编排状态（如 plan 阶段提取规划）。
    // TASK-124 hook outcome 遥测（T0.4 F6）：catch 后不再静默——outcome 以
    // HOOK_OUTCOME 遥测事件落流（detail 为结构化 JSON：hook/appId/sessionId/
    // ok/error/durationMs；runId/sessionId 同在事件顶层）。本段覆盖
    // finishPipeline→宿主转发→应用钩子全链的最终成败；宿主转发段的分段
    // outcome（[hook-outcome]）由组合根 createTaskFinishForwarder 负责。
    if (onTaskFinish) {
      const hookStartTs = Date.now();
      const emitHookOutcome = (ok: boolean, error?: string): void => {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "HOOK_OUTCOME",
          detail: JSON.stringify({
            hook: "onTaskFinish",
            appId: clientAppId,
            sessionId: clientSessionId ?? null,
            ok,
            ...(ok ? {} : { error }),
            durationMs: Date.now() - hookStartTs,
          }),
        });
      };
      void Promise.resolve(
        onTaskFinish({
          appId: clientAppId,
          sessionId:
            typeof clientSessionId === "string" && clientSessionId
              ? clientSessionId
              : undefined,
          mode,
          confirm,
          finalText: lastStepText,
          sessions,
        })
      )
        .then(
          () => emitHookOutcome(true),
          (err: unknown) => {
            emitHookOutcome(false, err instanceof Error ? err.message : String(err));
          }
        )
        // 遥测 sink 自身异常不得产生 unhandled rejection（fire-and-forget 纪律）
        .catch(() => {});
    }

    if (
      sessions &&
      typeof clientSessionId === "string" &&
      clientSessionId &&
      actualPromptTokens
    ) {
      void sessions
        .updateContext(clientSessionId, {
          lastPromptTokens: actualPromptTokens,
        })
        .catch(() => {});
    }
};
  /**
   * HITL 挂起收尾（幂等）：写终态 → 清 resumable → 遥测。
   * 时序保证：调用方先持久化挂起态（pendingHumanInput）与时间线注解，再调本方法，
   * 最后才中止 provider——客户端因此总能先拿到卡片再看到流自然结束。
   */
  const markSuspended = (): void => {
    if (suspended) return;
    suspended = true;
    writeDataPayload(dataStream, {
      type: "task_finish",
      termination: SUSPENSION_TERMINATION,
      status: SUSPENSION_STATUS,
      resumable: false,
    }, "task_finish");
    // 挂起属正常暂停：清掉此前可能存在的 resumable 标记（用户回复即恢复，不靠"继续"入口）
    persistResumable(SUSPENSION_TERMINATION, SUSPENSION_STATUS);
    telemetry.emit({
      type: "task_finish",
      runId,
      sessionId: sessionIdForEvents,
      termination: SUSPENSION_TERMINATION,
      status: SUSPENSION_STATUS,
      durationMs: Date.now() - startTs,
    });
  };

  return {
    finishTaskTool,
    onStepFinish,
    onFinish,
    markSuspended,
    isSuspended: () => suspended,
  };
}

import { streamText, createUIMessageStream, createUIMessageStreamResponse, stepCountIs, type LlmTool, type LlmMessage } from "./ai";
import {
  uiStreamErrorResponse,
  writeTransientPayload,
  writeDataPayload,
} from "./streamWriter";
import { toProviderMessages } from "./providerMessages";
import { resolveHandlerInfra } from "./platformInfra";
import { createLanguageModelBuilder } from "./modelChainRuntime";
import { createContextProjector } from "./contextProjection";
import { attachRuntimeExports } from "./runtimeExports";
import { withDeadlockGuard, createToolDeadlockState } from "./deadlockGuard";
import { createConsoleSink, newRunId } from "@ginkgolab/harness-core";
import { createResumableWriter } from "./resumable";
import { prepareTurn } from "./requestPrep";
import { resolveTurnParams } from "./modelParams";
import { assembleTurn } from "./turnAssembly";
import { interactionReplyFromUnknown } from "./interaction";
import { sanitizeLocaleTag } from "./localeTag";
import { createFinishStage } from "./finishPipeline";
import { createInteractionTool } from "./interaction";
import {
  createToolApprovalSlot,
  installApprovalGate,
} from "./toolApproval";

/** A1-d 逃生舱提示的进程级一次性去重（仅遥测去重，非跨请求状态） */
let toolApprovalOffWarned = false;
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
  SessionContextUpdateResult,
} from "./contracts";
export { resolveAppDeliverable } from "./deliverable";
export { normalizeCustomHeaders } from "./customHeaders";
export { normalizeTurn, type NormalizedTurn } from "./turnMode";
export { repairToolCallToFeedback } from "./toolFeedback";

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

export function createAnalyzeHandler(
  opts: AnalyzeHandlerOptions
  // 显式返回类型：避免 dts 推断穿透到 undici-types（@types/node 的 fetch 类型族），
  // 导致发布产物类型声明不可移植（TS2742）。接口在下方 AnalyzeHandler 定义。
): AnalyzeHandler {
  const { sessions } = opts;
  // 注入替换缺省(需要 console+OTel 双写时由 app 侧传 compositeSink(consoleSink, otelSink))
  const telemetry = opts.telemetry ?? createConsoleSink();

  const {
    streamHub,
    maxConcurrentTasks,
    admission,
    quota,
    costLedger,
    pricingTable,
    modelCatalog,
    noApiKeyMessage,
    buildSummaryPrompt,
  } = resolveHandlerInfra(opts, telemetry);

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
        toolApprovalDecision,
        interactionReply: interactionReplyRaw,
      } = rawBody;
      // 边界归一化：这两个值会内插进系统提示词（见 localeTag.ts 的注释）
      const clientLocale = sanitizeLocaleTag(rawLocale);
      const clientOutputLocale = sanitizeLocaleTag(rawOutputLocale);

      // 交互卡回复结构收窄（不可信请求体边界；docs/interaction-spec-plan.md §3.2）：
      // contracts 里的 interactionReply 是纯类型（编译期擦除），HTTP body 可伪造——
      // 此处按 schema 同源上限做运行时裁剪（键数≤6/单值≤2KB/note≤1KB/action 白名单），
      // 不合形态整体丢弃（宁可用自由回复兜底，不注膨胀载荷进系统段）。
      const interactionReply = interactionReplyFromUnknown(interactionReplyRaw);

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
        resolveAuthoritativeTurn: opts.resolveAuthoritativeTurn,
        modelCatalog,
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
        toolApprovalEnforcement,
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

      const buildLanguageModel = createLanguageModelBuilder({
        resiliencePolicy,
        telemetry,
        runId,
        sessionIdForEvents,
      });

      const languageModel = buildLanguageModel(modelChain[0]);

      // A1 工具审批门：per-request 槽位在装配期建链、execute 期安装（K3 安全，
      // 不挂进程级单例；详设 security-track-a-plan.md §1.4③）
      const toolApprovalSlot = createToolApprovalSlot();
      const { loadedTools, systemPrompt: systemFinal, sessionCtx, approvalHandoff } = await assembleTurn({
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
          ...(toolApprovalDecision ? { toolApprovalDecision } : {}),
          ...(interactionReply ? { interactionReply } : {}),
        });

      // 断点续跑写入器：归属终态语义（finishPipeline 判定 termination 后调用；
      // onError 的 aborted 兜底也用它），不再由装配阶段持有。
      const persistResumable = createResumableWriter({
        sessions,
        sessionId: typeof clientSessionId === "string" ? clientSessionId : undefined,
        runId,
      });

      // ========== 上下文治理（投影式压缩，设计见 context.ts） ==========
      const projectForModel = createContextProjector({
        opts,
        modelCatalog,
        maxOutputTokens,
        model,
        sessionCtx,
        telemetry,
        runId,
        sessionIdForEvents,
        sessions,
        clientSessionId,
        clientAppId,
        buildSummaryPrompt,
        systemFinal,
        messages,
      });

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

          const requestHumanInputTool = createInteractionTool({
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

          // A1 工具审批门安装（详设 §1.4③）：规则来自宿主 resolveApprovalRules
          // （与 action 面同一取数表达式）；批准白名单来自 assembleTurn 恢复交接。
          // 未注入 resolver = 门不装（规则缺席 = 门缺席，装配期切面直通）；
          // env 逃生舱 LLM_TOOL_APPROVAL=off 时旁路（进程级一次性可见遥测）。
          if (
            opts.resolveApprovalRules !== undefined &&
            toolApprovalEnforcement === "enforce"
          ) {
            const approvalRules = await opts.resolveApprovalRules(clientAppId);
            installApprovalGate(toolApprovalSlot, {
              rules: approvalRules,
              allowSignatures:
                approvalHandoff?.kind === "approved"
                  ? approvalHandoff.allowSignatures
                  : new Set<string>(),
              sessions,
              clientSessionId,
              dataStream,
              runId,
              sessionIdForEvents,
              telemetry,
              onSuspended: () => {
                suspendedThisRun = true;
                finishStage.markSuspended();
                suspendAbortController.abort("tool_approval_suspended");
              },
            });
          } else if (
            opts.resolveApprovalRules !== undefined &&
            toolApprovalEnforcement === "off" &&
            !toolApprovalOffWarned
          ) {
            toolApprovalOffWarned = true;
            telemetry.emit({
              type: "warn",
              runId,
              sessionId: sessionIdForEvents,
              code: "TOOL_APPROVAL_DISABLED",
              detail: "LLM_TOOL_APPROVAL=off —— 工具审批门旁路（逃生舱生效，进程级一次性提示）",
            });
          }

          // R1：awaiting（用户打字回复但未显式裁决）→ 重发刷新卡（同 id）——
          // 旧卡随「卡后用户轮次」生命周期关闭，新卡落在最新消息上保持可裁决，
          // 解「卡片无按钮 × 服务端 pending 永存」的死锁。
          if (approvalHandoff?.kind === "awaiting") {
            try {
              writeDataPayload(
                dataStream,
                {
                  type: "tool_approval_requested",
                  id: approvalHandoff.pending.id,
                  toolName: approvalHandoff.pending.toolName,
                  argsPreview: approvalHandoff.pending.argsPreview,
                  ruleId: approvalHandoff.pending.ruleId,
                  riskLevel: approvalHandoff.pending.riskLevel,
                  askedAt: approvalHandoff.pending.askedAt,
                },
                approvalHandoff.pending.id
              );
            } catch {
              // 流已关闭：跳过（持久化标记仍在，后续 run 继续提供刷新卡）
            }
          }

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
                  // HITL 全档装配：执行期缺输入/凭证挂起；规划期用于阻塞性
                  // 关键决策征询（方案本身的确认仍走结尾征询句 + planConfirm 卡）
                  request_human_input: requestHumanInputTool,
                  // 坏工具调用兜底：experimental_repairToolCall 的重定向目标
                  [TOOL_CALL_FEEDBACK_NAME]: toolCallFeedbackTool,
                } as Record<string, LlmTool>,
                // 兜底工具对模型隐藏（activeTools 只过滤模型可见列表，repair
                // 重定向后的执行走完整 tools 表不受影响）——防止模型主动调用
                // 或模仿其命名
                activeTools: [
                  ...Object.keys(loadedTools),
                  "finish_task",
                  "request_human_input",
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

  return attachRuntimeExports(POST, { streamHub, costLedger });
}

import { randomUUID } from "node:crypto";
import type { ToolInterceptor, RunId, TelemetrySink } from "@ginkgolab/harness-core";
import { matchApprovalRuleForTool, type AppToolApprovalRule } from "@ginkgolab/app-sdk";
import type { LlmDataStreamWriter } from "./ai";
import type { SessionContextStore } from "./contracts";
import { computeToolCallSignature, stableStringify } from "./deadlockGuard";
import { writeDataPayload } from "./streamWriter";

/**
 * A1 工具面服务端审批门（详设 docs/security-track-a-plan.md §1.4）。
 *
 * 语义：命中应用声明的 approvalRules 的工具调用**先挂起、不执行**——审批卡经
 * data part 下发，用户裁决后下一轮恢复（approved = 同参白名单即焚放行；
 * rejected = 结构化拒绝注入）。挂起走 HITL 独立 suspendAbort 通道（正常暂停，
 * 绝不复用用户停止/预算通道——历史缺陷见 handler.ts 注释）。
 *
 * 结构：per-request 槽位（ToolApprovalSlot）晚绑定——切面在 turnAssembly 装配期
 * 建好链位，而挂起依赖（dataStream / onSuspended）只在 handler 的 execute 回调
 * 作用域存在，故 execute 开头 install。槽位随请求创建（K3 红线：不挂进程级
 * 单例，状态不跨请求存活）。
 */

/** 平台级工具豁免清单：终态与提权工具自带确认语义，不进审批门 */
export const APPROVAL_EXEMPT_TOOLS: ReadonlySet<string> = new Set([
  "finish_task",
  "request_human_input",
  "request_build_permission",
]);

/** 请求体携带的工具审批裁决（AnalyzeRequestBody.toolApprovalDecision） */
export interface ToolApprovalDecisionPayload {
  id: string;
  decision: "approved" | "rejected";
  feedback?: string;
}

/** turnAssembly 消费 pendingToolApproval 后产出的恢复交接物 */
export type ToolApprovalHandoff =
  | { kind: "approved"; toolName: string; allowSignatures: Set<string> }
  | { kind: "rejected"; toolName: string; feedback?: string }
  | {
      kind: "awaiting";
      toolName: string;
      /** R1：pending 本体随交接回传（handler 重发刷新卡，解「打字关卡死锁」） */
      pending: {
        id: string;
        toolName: string;
        argsPreview?: string;
        ruleId?: string;
        riskLevel?: string;
        askedAt: string;
      };
    };

/** 审批门运行期依赖（execute 作用域内注入） */
export interface ApprovalGateDeps {
  rules: AppToolApprovalRule[] | undefined;
  /** 批准重发的同参放行白名单（turnAssembly 由 pendingToolApproval.argsSignature 提供；命中即焚） */
  allowSignatures: Set<string>;
  sessions?: SessionContextStore;
  clientSessionId?: string;
  dataStream: LlmDataStreamWriter;
  runId: RunId;
  sessionIdForEvents?: string;
  telemetry: TelemetrySink;
  /** 挂起生效回调（handler 注入）：markSuspended + suspendAbort 正常暂停 */
  onSuspended: () => void;
  /**
   * 本 run 已挂起标志（评审 R2 防重：并发工具竞态下只持久化/下发一次，
   * 后续命中只返回信封）。由切面置位；install 每请求新建 deps 天然重置。
   */
  suspendedOnce?: boolean;
}

/** per-request 晚绑定槽位（K3 安全：随请求创建，不挂进程级单例） */
export interface ToolApprovalSlot {
  current?: ApprovalGateDeps | undefined;
}

export function createToolApprovalSlot(): ToolApprovalSlot {
  return { current: undefined };
}

export function installApprovalGate(slot: ToolApprovalSlot, deps: ApprovalGateDeps): void {
  slot.current = deps;
}

/**
 * 审批门切面（装配期创建，调用期读槽位——槽位未安装时一次属性读直通）。
 * 链位：telemetry → readonly → 【approval】 → safeExecution → timeout
 * （readonly 之后：plan 档已被只读守卫拦掉的 mutating 工具不产生审批卡）。
 */
export function createApprovalGateAspect(slot: ToolApprovalSlot): ToolInterceptor {
  return async (args, toolCtx, next) => {
    const deps = slot.current;
    if (!deps) return next(args);
    if (APPROVAL_EXEMPT_TOOLS.has(toolCtx.toolName)) return next(args);

    // ① 批准重发白名单：命中即焚（同 run 内第二次同参调用重新进审批）
    if (deps.allowSignatures.size > 0) {
      const signature = computeToolCallSignature(toolCtx.toolName, args);
      if (deps.allowSignatures.has(signature)) {
        deps.allowSignatures.delete(signature);
        deps.telemetry.emit({
          type: "hitl_request",
          runId: deps.runId,
          sessionId: deps.sessionIdForEvents,
          purpose: "tool_approval_resolved",
        });
        return next(args);
      }
    }

    // ② 规则求值（L0 matchApprovalRuleForTool：condition 函数态异常 fail-closed）。
    // 切面入参 args 为 unknown（洋葱链签名）；L0 求值器按 Record 宽容消费，
    // 形状由各工具 zod schema 在 execute 前保证。
    const match = matchApprovalRuleForTool(
      deps.rules,
      toolCtx.toolName,
      args as Record<string, unknown> | undefined
    );
    if (!match || !match.decision.intercept) return next(args);

    const isFailClosed = match.decision.reason.startsWith("fail-closed");

    // ③ 挂起协议前置检查（评审 C2/C-e/R2 修复）：
    // - 会话通道缺失 → 无法持久化恢复标记，挂起必成死局 → 直接结构化拒绝；
    // - 本 run 已挂起过 → 并发工具竞态防重（只返回信封，不重复持久化/下发——
    //   最后写者胜会让用户批错卡）。
    if (!deps.sessions || typeof deps.clientSessionId !== "string" || !deps.clientSessionId) {
      deps.telemetry.emit({
        type: "warn",
        runId: deps.runId,
        sessionId: deps.sessionIdForEvents,
        code: "TOOL_APPROVAL_EVAL_FAILED",
        detail: `工具 [${toolCtx.toolName}] 命中审批规则但无会话通道，无法挂起待裁决——本次拒绝执行`,
      });
      return {
        isError: true as const,
        error: `【审批拦截】工具 [${toolCtx.toolName}] 命中高危审批规则，但当前会话不支持审批挂起（无会话通道），本次调用未执行。请调整方案、改用其他工具，或调用 finish_task(status=insufficient_data) 如实收尾。`,
      };
    }
    if (deps.suspendedOnce) {
      return {
        success: true,
        pending: true,
        message:
          `【审批挂起】工具 [${toolCtx.toolName}] 也命中审批规则。本轮已有挂起在途（每轮只处理一次挂起）；` +
          "用户裁决后下一轮将按审批结果继续，届时本调用会再次进入审批。",
      };
    }
    deps.suspendedOnce = true;

    deps.telemetry.emit({
      type: "warn",
      runId: deps.runId,
      sessionId: deps.sessionIdForEvents,
      code: isFailClosed ? "TOOL_APPROVAL_EVAL_FAILED" : "TOOL_APPROVAL_SUSPENDED",
      detail: `工具 [${toolCtx.toolName}] 命中审批规则（${match.decision.reason}${match.decision.detail ? `: ${sanitizeDetail(match.decision.detail)}` : ""}）——挂起待裁决`.replace(
        /\s+/g,
        " "
      ),
    });

    // ④ 挂起协议：持久化 → 时间线下发 → 正常暂停（时序同 hitl.ts：持久化与
    // 下发先行，onSuspended 最后）。持久化**只存签名与截断预览**（评审 C2：
    // 全量 args 会顶爆会话 context 64KB 预算 → 413 → 批准死循环），verdict
    // 失败 = 放弃挂起改结构化拒绝（模型可见，不产死卡）。
    const id = randomUUID();
    const askedAt = new Date().toISOString();
    const argsSignature = computeToolCallSignature(toolCtx.toolName, args);
    const argsPreview = stableStringify(args as unknown);
    if (deps.sessions && typeof deps.clientSessionId === "string" && deps.clientSessionId) {
      let existing: Awaited<ReturnType<SessionContextStore["getContext"]>> | undefined;
      try {
        existing = await deps.sessions.getContext(deps.clientSessionId);
      } catch {
        // 读取失败不阻断挂起（覆盖检测尽力而为）
      }
      if (existing?.pendingToolApproval) {
        deps.telemetry.emit({
          type: "warn",
          runId: deps.runId,
          sessionId: deps.sessionIdForEvents,
          code: "TOOL_APPROVAL_PENDING_OVERWRITTEN",
          detail: "存在未裁决审批，被新审批覆盖",
        });
      }
      const verdict = await deps.sessions.updateContext(deps.clientSessionId, {
        pendingToolApproval: {
          id,
          toolName: toolCtx.toolName,
          argsSignature,
          argsPreview: argsPreview.length > 2048 ? `${argsPreview.slice(0, 2048)}…` : argsPreview,
          ruleId: typeof match.rule.id === "string" ? match.rule.id : undefined,
          riskLevel: typeof match.rule.riskLevel === "string" ? match.rule.riskLevel : undefined,
          askedAt,
        },
      });
      if (verdict && verdict.ok === false) {
        // 持久化失败（400 形态非法 / 413 超限）：放弃挂起改拒绝——绝不产「有卡无恢复」的死局
        deps.telemetry.emit({
          type: "warn",
          runId: deps.runId,
          sessionId: deps.sessionIdForEvents,
          code: "TOOL_APPROVAL_EVAL_FAILED",
          detail: sanitizeDetail(`挂起态持久化失败（${verdict.reason ?? "unknown"}）——降级为直接拒绝`),
        });
        return {
          isError: true as const,
          error: `【审批拦截】工具 [${toolCtx.toolName}] 命中高危审批规则，且当前会话无法承载审批挂起态，本次调用未执行。请缩小调用参数规模、调整方案，或调用 finish_task(status=insufficient_data) 如实收尾。`,
        };
      }
    }

    const payload = {
      type: "tool_approval_requested",
      id,
      toolName: toolCtx.toolName,
      argsPreview,
      ruleId: typeof match.rule.id === "string" ? match.rule.id : undefined,
      riskLevel: typeof match.rule.riskLevel === "string" ? match.rule.riskLevel : undefined,
      askedAt,
    };
    try {
      writeDataPayload(deps.dataStream, payload, payload.id);
    } catch {
      // 流已关闭：跳过时间线下发，持久化标记仍保证下一 run 消费
    }

    try {
      deps.onSuspended();
    } catch (err: unknown) {
      // 契约：实现不得抛错；就地吞掉并留遥测（对齐 hitl.ts SUSPEND_HOOK_FAILED 纪律）
      deps.telemetry.emit({
        type: "warn",
        runId: deps.runId,
        sessionId: deps.sessionIdForEvents,
        code: "TOOL_APPROVAL_SUSPEND_HOOK_FAILED",
        detail: sanitizeDetail(err instanceof Error ? err.message : String(err)),
      });
    }

    // pending 结果非 failureLike → 死锁守卫不计数（spike 关 C）
    return {
      success: true,
      pending: true,
      id,
      message:
        `【审批挂起】工具 [${toolCtx.toolName}] 命中高危审批规则，已暂停执行并等待用户审批。` +
        "本轮到此为止；用户裁决后下一轮将注入审批结果：批准请以完全相同参数重新调用；" +
        "拒绝请调整方案、改用其他工具，或调用 finish_task(status=insufficient_data) 如实收尾。",
    };
  };
}

/** 遥测 detail 单行化（日志注入防线，Nit） */
function sanitizeDetail(detail: string): string {
  return detail.replace(/\s+/g, " ").slice(0, 500);
}

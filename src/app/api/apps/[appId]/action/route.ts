import { NextResponse } from "next/server";
import { normalizeTurn } from "@ginkgolab/llm";
import { appRegistry } from "@/lib/apps/registry";
import { resolveRuntimeServer } from "@/lib/apps/runtimeServers";
import { sessionStore } from "@/lib/sessionStore";
import { resolveWorkspaceForSession } from "@/lib/workspaceResolver";
import { channelsFor } from "@/lib/apps/appContextChannels";
import {
  describePlanDenial,
  evaluateExecutionGate,
} from "@/lib/apps/executionGate";

interface ActionRequestBody {
  action?: string;
  payload?: Record<string, unknown>;
  sessionId?: string;
  /**
   * 调用方声明的轮次档位（可选；UI 直调场景）。
   * **原文不采信**（RFC-2 F4.6/F6.7）：仅作为 normalizeTurn 单一归一点的输入，
   * 归一后的 plan|build 二值才是 ctx.mode；direct/execute 等旧词汇永不透传。
   */
  mode?: unknown;
  /** 确认轮标记（可选；normalizeTurn 语义：confirm 蕴含 build） */
  confirm?: unknown;
}

/**
 * 通用应用动作分发网关 (App Action Gateway)
 * POST /api/apps/[appId]/action
 *
 * 核心职责（零应用领域语义）：
 * 1. 白名单合法性拦截；
 * 2. 会话身份与应用归属权校验（防跨会话越权）；
 * 3. 统一沙箱物理上下文安全归一化（防 Path Traversal）；
 * 4. 执行策略执法（RFC-2 F4.9/F6.4/F6.7，TASK-117）：actionName→policy 声明
 *    经单一 evaluator 判定——Plan 档未声明/不满足 plan-safe 四条件一律拒绝
 *    （fail-closed，响应带七值枚举 reason + Build 引导；拒绝发 [plan-deny]
 *    结构化审计）；ctx 注入服务端权威 mode 与 ExecutionDecision（F4.6 唯一
 *    透出口）；
 * 5. 委托组合根对应应用实现类的 dispatchAction 执行并回包。
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  try {
    const { appId } = await context.params;

    // 1. 白名单合法性守卫：注册态与启用态都要过
    //    只判 has() 的话「停用」仅是 UI 假象——动作网关仍会分发到已停用应用
    if (!appRegistry.has(appId)) {
      return NextResponse.json(
        { error: `App not found: ${appId}` },
        { status: 404 }
      );
    }
    if (!appRegistry.isAppEnabled(appId)) {
      return NextResponse.json(
        { error: `App disabled: ${appId}` },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => ({}))) as ActionRequestBody;
    const { action, payload = {}, sessionId } = body;

    // 2. 基础参数与会话归属权校验 (Ownership Guard)
    if (!action || typeof action !== "string") {
      return NextResponse.json(
        { error: "Missing or invalid action name" },
        { status: 400 }
      );
    }

    if (!sessionId || typeof sessionId !== "string") {
      return NextResponse.json(
        { error: "Missing sessionId" },
        { status: 400 }
      );
    }

    // 3. 校验会话所有权，严禁跨会话越权分发
    const session = await sessionStore.get(sessionId);
    if (!session) {
      return NextResponse.json(
        { error: `Session not found: ${sessionId}` },
        { status: 404 }
      );
    }

    if (session.appId && session.appId !== appId) {
      return NextResponse.json(
        { error: `Session appId mismatch: expected ${session.appId}, got ${appId}` },
        { status: 403 }
      );
    }

    // 4. 组合根运行时契约解析（评审 N1：前置于工作区解析——501 路径不再
    //    物化空沙箱目录）
    const runtimeServer = resolveRuntimeServer(appId);
    if (!runtimeServer?.dispatchAction) {
      return NextResponse.json(
        { error: `App [${appId}] does not support dispatchAction` },
        { status: 501 }
      );
    }

    // 5. 服务端权威轮次档位（F6.7 来源 B：UI 直调经 normalizeTurn 单点归一；
    //    缺省/非法 → build；请求原文不透传）
    const turn = normalizeTurn(body.mode, body.confirm);

    // 6. 执行策略执法（单一 evaluator；拒绝 = 结构化 reason + Build 引导，
    //    并发 [plan-deny] 审计事件；Gate 3：每次拒绝有审计可查）
    const decision = await evaluateExecutionGate({
      appId,
      face: "action",
      target: action,
      mode: turn.mode,
      policy: runtimeServer.actionPolicies?.[action],
      approvalRules: appRegistry.getEnabled(appId)?.client?.approvalRules,
      approvalToolName: action,
      ...(payload && typeof payload === "object" ? { approvalArgs: payload } : {}),
    });
    if (!decision.allowed) {
      return NextResponse.json(
        {
          error: describePlanDenial(decision),
          rejection: {
            reason: decision.reason ?? "policy-missing",
            ...(decision.detail !== undefined ? { detail: decision.detail } : {}),
            mode: turn.mode,
          },
          grants: decision.grants,
          trustClass: decision.trustClass,
        },
        { status: 403 }
      );
    }

    // 7. 解析受信工作区沙箱物理路径 (Platform Verified Workspace)
    const wsCtx = await resolveWorkspaceForSession(appId, sessionId);

    // 8. 委托执行（S2/S5：按 grants/trust 注入可选通道——storage / mcp 只读目录；
    //    strict default deny，未授权 = 通道缺席，与 /api/analyze 装配语义一致。
    //    F4.6：ctx 注入服务端权威 mode 与 evaluator 解析结果——应用侧唯一透出口）
    //    【TASK-116 协同注记】channelsFor 已 strict 化为 async（grants 权威判定），
    //    此处必须 await——裸展开 Promise 会静默丢弃全部通道（无自有可枚举属性）。
    const result = await runtimeServer.dispatchAction(action, payload, {
      appId,
      sessionId,
      workspaceDir: wsCtx.sandboxDir,
      ...(await channelsFor(appId)),
      mode: turn.mode,
      execution: decision,
    });

    return NextResponse.json(result ?? { success: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

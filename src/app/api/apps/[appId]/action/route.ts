import { NextResponse } from "next/server";
import { appRegistry } from "@/lib/apps/registry";
import { resolveRuntimeServer } from "@/lib/apps/runtimeServers";
import { sessionStore } from "@/lib/sessionStore";
import { resolveWorkspaceForSession } from "@/lib/workspaceResolver";
import { channelsFor } from "@/lib/apps/appContextChannels";

interface ActionRequestBody {
  action?: string;
  payload?: Record<string, unknown>;
  sessionId?: string;
}

/**
 * 通用应用动作分发网关 (App Action Gateway)
 * POST /api/apps/[appId]/action
 *
 * 核心职责（零应用领域语义）：
 * 1. 白名单合法性拦截；
 * 2. 会话身份与应用归属权校验（防跨会话越权）；
 * 3. 统一沙箱物理上下文安全归一化（防 Path Traversal）；
 * 4. 委托组合根对应应用实现类的 dispatchAction 执行并回包。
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

    // 5. 解析受信工作区沙箱物理路径 (Platform Verified Workspace)
    const wsCtx = await resolveWorkspaceForSession(appId, sessionId);

    // 6. 委托执行（S2/S5：按声明注入可选通道——storage / mcp 只读目录；
    //    default deny，未声明 = 通道缺席，与 /api/analyze 装配语义一致）
    const result = await runtimeServer.dispatchAction(action, payload, {
      appId,
      sessionId,
      workspaceDir: wsCtx.sandboxDir,
      ...channelsFor(appId),
    });

    return NextResponse.json(result ?? { success: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

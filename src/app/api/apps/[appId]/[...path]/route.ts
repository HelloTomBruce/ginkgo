import { io } from "next/cache";
import { appRegistry } from "@/lib/apps/registry";
import type { AppHttpHandler } from "@ginkgolab/app-sdk";
import {
  describePlanDenial,
  evaluateExecutionGate,
  resolveHttpRequestMode,
} from "@/lib/apps/executionGate";

/**
 * 应用自治 HTTP 路由面挂载（单一应用模型迁移 Phase 5，§3.3）——宿主**单文件
 * catch-all**：/api/apps/[appId]/[...path]。
 *
 * 门禁四重：
 *   1. 应用已注册（has）；
 *   2. 应用已启用（isAppEnabled——停用后路由面立即失效，与动作网关同款）；
 *   3. 路由匹配（按应用声明的 httpHandlers 做 method + pattern 匹配，
 *      `:param` 段捕获并注入 handler）；
 *   4. 执行策略执法（RFC-2 F4.8/F6.4，TASK-118 scope 活化）：按 handler 声明
 *      判定——`policy` 单一声明点优先，缺省走旧 `scope` 糖映射，`"direct"`
 *      无糖映射不构成 Plan 旁路；Plan 档未声明/不满足 plan-safe 四条件一律
 *      拒绝（fail-closed 无兼容期，响应带七值枚举 reason + Build 引导；拒绝
 *      发 [plan-deny] 结构化审计）。轮次档位经 resolveHttpRequestMode 归一
 *      （x-ginkgo-mode 头 / ?mode= 参数，同一 normalizeTurn 单点，原文不透传）。
 *
 * 执法边界（F4.5/HC1）：本门只辖应用域 REST 面。宿主管理面（/api/workspace、
 * /api/datasources、/api/apps/install、/api/apps/[appId]/toggle）另有门禁，
 * 不受会话 Plan 约束——boundary 守卫测试锁定。
 *
 * cacheComponents：方法卡清单等同步读盘的运行时状态不做声明会被构建期
 * 预渲染固化，分发前先声明请求时 IO。
 */

function matchHandler(
  handlers: AppHttpHandler[],
  method: string,
  segments: string[]
): { handler: AppHttpHandler; params: Record<string, string> } | null {
  for (const handler of handlers) {
    if (handler.method !== method) continue;
    const patternSegments = handler.pattern.split("/").filter(Boolean);
    if (patternSegments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < patternSegments.length; i += 1) {
      const patternSegment = patternSegments[i];
      // Next 已完成 URL 解码（catch-all 段逐段 decodeURIComponent）——
      // 此处只做取值，不得再解一次（二次解码会把 `%2525` 解成 `%`，
      // 含 `%` 的段还会抛 URIError 变成 500。历史 bug，见 architecture 守卫用例）。
      const raw = segments[i];
      if (patternSegment.startsWith(":")) {
        params[patternSegment.slice(1)] = raw;
      } else if (patternSegment !== raw) {
        matched = false;
        break;
      }
    }
    if (matched) return { handler, params };
  }
  return null;
}

async function handle(
  request: Request,
  context: { params: Promise<{ appId: string; path: string[] }> }
): Promise<Response> {
  const { appId, path } = await context.params;
  const method = request.method.toUpperCase();

  try {
    // cacheComponents：分发前声明请求时 IO（防构建期预渲染固化运行时状态；
    // 执行策略门禁也读 apps-state——必须在任何请求时 IO 之前声明）
    await io();

    // 门禁 1/2：注册态 + 启用态（停用后路由面立即失效）
    if (!appRegistry.has(appId)) {
      return Response.json({ error: `App not found: ${appId}` }, { status: 404 });
    }
    if (!appRegistry.isAppEnabled(appId)) {
      return Response.json({ error: `App disabled: ${appId}` }, { status: 403 });
    }

    const enabled = appRegistry.getEnabled(appId);
    const handlers = enabled?.server.httpHandlers;
    if (!handlers || handlers.length === 0) {
      return Response.json(
        { error: `App [${appId}] 未声明 HTTP 路由面` },
        { status: 404 }
      );
    }

    // 门禁 3：method + pattern 匹配
    // `path` 段由 Next 解码完毕（catch-all 逐段 decodeURIComponent）——直接使用。
    const segments = path ?? [];
    const matched = matchHandler(handlers, method, segments);
    if (!matched) {
      return Response.json(
        { error: `不支持的路由: ${method} /${segments.join("/")}` },
        { status: 404 }
      );
    }

    // 门禁 4：执行策略执法（scope 活化，TASK-118）。拒绝 = 403 + 七值枚举
    // reason + Build 引导 + [plan-deny] 审计；未声明条目 Build 档按现状放行
    // （strict 翻转归 TASK-116 统一切换），Plan 档 fail-closed。
    const turn = resolveHttpRequestMode(request);
    const target = `${method} /${matched.handler.pattern}`;
    const decision = await evaluateExecutionGate({
      appId,
      face: "http",
      target,
      mode: turn.mode,
      ...(matched.handler.policy !== undefined ? { policy: matched.handler.policy } : {}),
      ...(matched.handler.scope !== undefined ? { scope: matched.handler.scope } : {}),
      approvalRules: enabled?.client?.approvalRules,
      approvalToolName: matched.handler.pattern,
    });
    if (!decision.allowed) {
      return Response.json(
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

    return await matched.handler.handler({ raw: request, params: matched.params });
  } catch (err: unknown) {
    // 应用 handler 的领域错误由 handler 自己映射状态码；此处只兜「分发层」异常。
    // 原始 message 可能含内部路径/SQL 片段——仅入服务端日志，响应体保持中立。
    console.error(`[apps/${appId}] HTTP 接缝分发异常:`, err);
    return Response.json({ error: "应用路由执行失败" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;

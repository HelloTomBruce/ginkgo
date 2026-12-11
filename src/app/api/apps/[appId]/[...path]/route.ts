import { io } from "next/cache";
import { appRegistry } from "@/lib/apps/registry";
import type { AppHttpHandler } from "@ginkgolab/app-sdk";

/**
 * 应用自治 HTTP 路由面挂载（单一应用模型迁移 Phase 5，§3.3）——宿主**单文件
 * catch-all**：/api/apps/[appId]/[...path]。
 *
 * 门禁三重：
 *   1. 应用已注册（has）；
 *   2. 应用已启用（isAppEnabled——停用后路由面立即失效，与动作网关同款）；
 *   3. 路由匹配（按应用声明的 httpHandlers 做 method + pattern 匹配，
 *      `:param` 段捕获并注入 handler）。
 *
 * 权限：应用 REST 面随包分发（安装即信任的种子/第三方应用）；plan 档只读
 * 收敛语义由 handler 自担（与工具装配的 permissionForMode 同一哲学，
 * AppHttpHandler.scope 为预留位）。鉴权由 middleware 统一拦截 /api/*。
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
    // 门禁 1/2：注册态 + 启用态（停用后路由面立即失效）
    if (!appRegistry.has(appId)) {
      return Response.json({ error: `App not found: ${appId}` }, { status: 404 });
    }
    if (!appRegistry.isAppEnabled(appId)) {
      return Response.json({ error: `App disabled: ${appId}` }, { status: 403 });
    }

    const handlers = appRegistry.getEnabled(appId)?.server.httpHandlers;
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

    // cacheComponents：分发前声明请求时 IO（防构建期预渲染固化运行时状态）
    await io();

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

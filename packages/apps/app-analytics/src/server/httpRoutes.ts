import type { AppHttpHandler } from "@ginkgolab/app-sdk";
import type { DatasourceManager } from "@ginkgolab/datasources";
import { toSummary } from "./dashboardStore";
import { dashboardStore } from "./dashboardStore";
import {
  handleCreateFromTemplate,
  handlePreviewQuery,
} from "./dashboardRoutes";
import { buildMethodologyOverview } from "./methodologyLoader";

/**
 * analytics 领域 REST 面（单一应用模型迁移 Phase 5，§3.3/§4.2）：
 * 看板（收藏 CRUD / 物化预览 / 模板 / 活产物刷新）与方法卡查看入口，
 * 以 AppHttpHandler 接缝随应用定义交付——宿主 catch-all
 * （/api/apps/analytics/[...path]）做门禁与路由匹配后分发，
 * 宿主侧不再持有任何 analytics 业务 API 路由。
 *
 * 编排逻辑 = 原 /api/dashboards/** 厚路由实现逐字迁移（一份逻辑两条传输
 * 通道的历史在 Phase 2 dispatchAction 已收敛，本面是唯一 REST 载体）。
 */

export interface AnalyticsHttpRouteDeps {
  datasources: DatasourceManager;
  /** 活产物刷新（工厂 refreshArtifactImpl，本面与 server.refreshArtifact 同源） */
  refreshArtifact: (input: { artifactId: string }) => Promise<
    | { ok: true; payload: string; stale?: string[] }
    | { ok: false; reason: string; error?: string }
  >;
}

/** 统一 500 包装（原宿主薄壳的兜底语义） */
async function guard(fn: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await fn();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}

export function buildAnalyticsHttpHandlers(
  deps: AnalyticsHttpRouteDeps
): AppHttpHandler[] {
  const { datasources, refreshArtifact } = deps;

  /** POST dashboards/:id/refresh — 活产物数据刷新（原宿主路由逐字迁移） */
  async function refreshDashboardRoute(id: string): Promise<Response> {
    const record = await dashboardStore.get(id);
    if (!record) {
      return Response.json({ error: `看板不存在: ${id}` }, { status: 404 });
    }
    const verdict = await refreshArtifact({ artifactId: id });
    if (!verdict.ok) {
      if (verdict.reason === "not-found") {
        return Response.json({ error: verdict.error }, { status: 404 });
      }
      if (verdict.reason === "readonly" || verdict.reason === "unsupported") {
        return Response.json({ error: verdict.error ?? "产物不支持刷新" }, { status: 400 });
      }
      if (verdict.reason === "source-unavailable" || verdict.reason === "replay-failed") {
        return Response.json({ error: verdict.error }, { status: 502 });
      }
      return Response.json({ error: verdict.error }, { status: 500 });
    }
    const stale = verdict.stale ?? [];
    const updated = await dashboardStore.update(id, {
      dsl: verdict.payload,
      // 部分组件 stale 时保留旧 dataUpdatedAt（过期徽标按 stale 精确到组件）
      ...(stale.length === 0 ? { dataUpdatedAt: Date.now() } : {}),
    });
    if (!updated.ok) {
      return Response.json({ errors: updated.errors }, { status: updated.status });
    }
    return Response.json({
      dashboard: toSummary(updated.record),
      stale,
    });
  }

  return [
    {
      method: "GET",
      pattern: "dashboards",
      handler: (req) =>
        guard(async () => {
          const appId = new URL(req.raw.url).searchParams.get("appId") ?? undefined;
          const dashboards = await dashboardStore.list(appId ? { appId } : undefined);
          return Response.json({ dashboards });
        }),
    },
    {
      method: "POST",
      pattern: "dashboards",
      handler: (req) =>
        guard(async () => {
          const body = await req.raw.json().catch(() => null);
          const verdict = await dashboardStore.upsert(body);
          if (!verdict.ok) {
            return Response.json({ errors: verdict.errors }, { status: verdict.status });
          }
          return Response.json({ dashboard: toSummary(verdict.record) }, { status: 201 });
        }),
    },
    {
      method: "GET",
      pattern: "dashboards/:id",
      handler: (req) =>
        guard(async () => {
          const record = await dashboardStore.get(req.params.id);
          if (!record) {
            return Response.json({ error: `看板不存在: ${req.params.id}` }, { status: 404 });
          }
          return Response.json({ dashboard: record });
        }),
    },
    {
      method: "PUT",
      pattern: "dashboards/:id",
      handler: (req) =>
        guard(async () => {
          const body = await req.raw.json().catch(() => null);
          const verdict = await dashboardStore.update(req.params.id, body);
          if (!verdict.ok) {
            return Response.json({ errors: verdict.errors }, { status: verdict.status });
          }
          return Response.json({ dashboard: toSummary(verdict.record) });
        }),
    },
    {
      method: "DELETE",
      pattern: "dashboards/:id",
      handler: (req) =>
        guard(async () => {
          const removed = await dashboardStore.remove(req.params.id);
          if (!removed) {
            return Response.json({ error: `看板不存在: ${req.params.id}` }, { status: 404 });
          }
          return new Response(null, { status: 204 });
        }),
    },
    {
      method: "POST",
      pattern: "dashboards/:id/refresh",
      handler: (req) => guard(() => refreshDashboardRoute(req.params.id)),
    },
    {
      method: "POST",
      pattern: "dashboards/:id/save-as-template",
      handler: (req) =>
        guard(async () => {
          const id = req.params.id;
          const record = await dashboardStore.get(id);
          if (!record) {
            return Response.json({ error: `看板不存在: ${id}` }, { status: 404 });
          }
          const body = (await req.raw.json().catch(() => ({}))) as {
            abstractPrompt?: string;
          };
          const abstractPrompt =
            typeof body.abstractPrompt === "string" && body.abstractPrompt.trim().length > 0
              ? body.abstractPrompt.trim()
              : (record.prompt ?? record.title);
          const verdict = await dashboardStore.update(id, {
            kind: "template",
            templateMeta: { abstractPrompt },
          });
          if (!verdict.ok) {
            return Response.json({ errors: verdict.errors }, { status: verdict.status });
          }
          return Response.json({ dashboard: toSummary(verdict.record) });
        }),
    },
    {
      method: "POST",
      pattern: "dashboards/preview-query",
      handler: (req) => guard(() => handlePreviewQuery(req.raw, { datasources })),
    },
    {
      method: "POST",
      pattern: "dashboards/from-template",
      handler: (req) =>
        guard(() =>
          handleCreateFromTemplate(req.raw, { datasources, dashboardStore })
        ),
    },
    {
      method: "GET",
      pattern: "methodology",
      handler: () =>
        guard(async () => Response.json(buildMethodologyOverview())),
    },
  ];
}

import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/schema-card/refresh 薄壳（Phase 3 坍缩）：L2 工厂挂载。
 */

/** POST — 手动重建结构卡（202 后台串行链，不阻塞响应） */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "POST",
    `/${encodeURIComponent(id)}/schema-card/refresh`
  );
}

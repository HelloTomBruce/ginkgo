import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/schema-card 薄壳（Phase 3 坍缩）：L2 工厂挂载。
 */

/** GET — 结构卡详情（未建卡 404 + pending 语义区分） */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "GET",
    `/${encodeURIComponent(id)}/schema-card`
  );
}

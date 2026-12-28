import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/schema-card/refresh 薄壳（Phase 3 坍缩）：L2 工厂挂载。
 */

/** POST — 手动重建结构卡（202 后台串行链，不阻塞响应）；可选 body {profileDepth}（TASK-127） */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  // 薄壳只透传：profileDepth 解析/校验/400 归 L2 工厂（API 薄壳化原则）
  return getDatasourcesHttp().handleDatasources(
    "POST",
    `/${encodeURIComponent(id)}/schema-card/refresh`,
    request
  );
}

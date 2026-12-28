import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/schema-card/job 薄壳（TASK-128）：L2 工厂挂载。
 */

/** GET — 当前/最近一次 schema-card refresh job 状态（内存态；无记录 404 + noJob） */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  // 薄壳只透传：job 快照/404 语义归 L2 工厂（API 薄壳化原则）
  return getDatasourcesHttp().handleDatasources(
    "GET",
    `/${encodeURIComponent(id)}/schema-card/job`
  );
}

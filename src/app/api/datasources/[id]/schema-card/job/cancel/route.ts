import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/schema-card/job/cancel 薄壳（TASK-128）：L2 工厂挂载。
 */

/** POST — 取消进行中的 refresh job（可选 body {jobId} 幂等校验；语义归 L2 工厂） */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  // 薄壳只透传：活动 job 校验/jobId 幂等 409/取消语义归 L2 工厂（API 薄壳化原则）
  return getDatasourcesHttp().handleDatasources(
    "POST",
    `/${encodeURIComponent(id)}/schema-card/job/cancel`,
    request
  );
}

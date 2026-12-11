import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/distinct 薄壳（Phase 3 坍缩）：L2 工厂挂载。
 * 字段去重值（筛选器选项）本就是数据源读取能力——编排随 §4.1 下沉 L2
 * （@ginkgolab/datasources/distinctValues），宿主不再反向引用 analytics。
 */

/** GET — 字段去重值（field/table 查询参数；400/404/422/502 语义映射） */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "GET",
    `/${encodeURIComponent(id)}/distinct`,
    request
  );
}

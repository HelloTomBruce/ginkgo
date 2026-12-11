import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id 薄壳（Phase 3 坍缩）：L2 工厂挂载（部分更新 / 删除）。
 */

/** PATCH — 部分更新（成功后关闭旧连接按新配置重建） */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "PATCH",
    `/${encodeURIComponent(id)}`,
    request
  );
}

/** DELETE — 删除任意源并关闭其缓存连接 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "DELETE",
    `/${encodeURIComponent(id)}`
  );
}

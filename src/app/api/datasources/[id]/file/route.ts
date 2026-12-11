import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources/:id/file 薄壳（Phase 3 坍缩）：L2 工厂挂载。
 */

/** POST — 文件源上传灌库（multipart/form-data，字段名 files，覆盖语义） */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "POST",
    `/${encodeURIComponent(id)}/file`,
    request
  );
}

/** GET — 文件源 manifest（文件与表清单；未上传过为 null） */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return getDatasourcesHttp().handleDatasources(
    "GET",
    `/${encodeURIComponent(id)}/file`
  );
}

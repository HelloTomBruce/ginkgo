import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/datasources 薄壳（Phase 3 坍缩）：拆包转发到 L2 数据源能力 HTTP 工厂
 * （@ginkgolab/datasources/http），业务校验与编排（清单/健康/features/新建）
 * 全部在包内自治。鉴权由 middleware 统一拦截 /api/*。
 */

/** GET — 全部数据源 + 实时健康 + features 能力开关 */
export async function GET(request: Request) {
  return getDatasourcesHttp().handleDatasources("GET", "/", request);
}

/** POST — 新建数据源（http-mcp / db / file） */
export async function POST(request: Request) {
  return getDatasourcesHttp().handleDatasources("POST", "/", request);
}

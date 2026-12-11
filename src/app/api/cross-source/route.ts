import { io } from "next/cache";
import { getDatasourcesHttp } from "@/lib/datasourcesHttp";

/**
 * /api/cross-source 薄壳（Phase 3 坍缩）：跨源映射注册表已下沉 L2
 * （@ginkgolab/datasources/crossSource），设置分区的读写编排随本路由
 * 一并挂载到 L2 HTTP 工厂。鉴权由 middleware 统一拦截 /api/*。
 */

/**
 * GET — 映射清单 + 源建议 + 能力激活态。
 * 映射清单是同步读盘的运行时状态：cacheComponents 下不做声明的纯同步 GET
 * 会在构建期预渲染、把清单固化进静态产物，故先声明请求时 IO 再读。
 */
export async function GET() {
  await io();
  return getDatasourcesHttp().handleCrossSource("GET");
}

/** PUT — 整份替换映射清单（设置分区内的增/改/删均提交全量） */
export async function PUT(request: Request) {
  return getDatasourcesHttp().handleCrossSource("PUT", request);
}

import { NextResponse, connection } from "next/server";
import {
  isDevAppsEnabled,
  listDevLinks,
  computeDevRevision,
} from "@/lib/apps/devLinks";

/**
 * dev-link 状态端点（docs/cli-local-dev-plan.md §5.6）
 * GET /api/apps/dev-status
 *
 * 仅 `GINKGO_DEV_APPS=1` 时启用：浏览器在检测到 devLinked 应用后轮询本端点，
 * `devRevision` 变化即整页刷新（CLI supervisor 重启平台子进程后产物指纹变化）。
 * 非 dev 模式永远返回 enabled:false 且不暴露任何本地路径信息。
 */
export async function GET() {
  // revision 必须反映运行时状态（环境变量 + 产物 mtime）——cacheComponents 模式
  // 下无动态标记的路由会在构建期预渲染并永久缓存（实测：无 connection() 时本
  // 路由被静态化，浏览器永远拿到 enabled:false）。
  await connection();
  if (!isDevAppsEnabled()) {
    return NextResponse.json({ enabled: false, links: [] });
  }

  const revision = await computeDevRevision();
  const links = listDevLinks().map((record) => ({
    ...(record.appId ? { appId: record.appId } : {}),
    path: record.appRoot,
    status: record.status,
    ...(record.error ? { error: record.error } : {}),
  }));

  return NextResponse.json({
    enabled: true,
    devRevision: revision,
    links,
  });
}

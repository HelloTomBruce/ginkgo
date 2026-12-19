import { NextResponse, connection } from "next/server";
import { checkAllAppUpdates } from "@/lib/apps/updateCheck";

/**
 * 批量检查更新（registry 源应用；只读。并发上限 + TTL 缓存 + 离线降级）
 * POST /api/apps/updates/check
 *
 * 为什么是 POST：一次调用触发最多 N 个 registry 查询（有缓存与并发上限），
 * 语义上是「执行一次检查动作」而非幂等资源读取；应用中心打开时调用一次。
 */
export async function POST() {
  await connection();
  const results = await checkAllAppUpdates();
  return NextResponse.json({
    updates: results,
    hasAnyUpdate: results.some((item) => item.hasUpdate),
  });
}

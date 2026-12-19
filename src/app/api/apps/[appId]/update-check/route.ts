import { NextResponse, connection } from "next/server";
import { checkAppUpdate } from "@/lib/apps/updateCheck";

/**
 * 单应用检查更新（只读；不执行任何安装/更新动作）
 * GET /api/apps/[appId]/update-check
 */
export async function GET(
  _req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  // 动态守卫：registry/磁盘版本是运行时事实，禁止构建期预渲染
  await connection();
  const { appId } = await context.params;
  const info = await checkAppUpdate(appId);
  return NextResponse.json(info);
}

import { NextResponse } from "next/server";
import { AppPackageManager } from "@/lib/apps/packageManager";
import { getDevLinkByAppId, isDevAppsEnabled } from "@/lib/apps/devLinks";

/**
 * 卸载应用
 * DELETE /api/apps/[appId]
 */
export async function DELETE(
  _req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  try {
    const { appId } = await context.params;

    // dev-link 覆盖安装版时禁止卸载：链接不归安装配置管，卸载会误删已安装包
    if (isDevAppsEnabled() && getDevLinkByAppId(appId)) {
      return NextResponse.json(
        { error: `应用 [${appId}] 正在本地开发链接（ginkgo dev）中运行，请先在 CLI 侧 unlink 或退出 dev 模式后再卸载` },
        { status: 409 }
      );
    }

    const result = await AppPackageManager.uninstallPackage(appId);
    if (!result.success) {
      // 状态码由领域层给出（内置拒绝卸载 400 / 不存在 404 / 其它 500），路由不猜语义
      return NextResponse.json(
        { error: result.message || "Failed to uninstall package" },
        { status: result.status ?? 500 }
      );
    }
    return NextResponse.json(result);
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

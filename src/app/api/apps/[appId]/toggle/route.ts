import { NextResponse } from "next/server";
import { AppPackageManager } from "@/lib/apps/packageManager";
import { getDevLinkByAppId, isDevAppsEnabled } from "@/lib/apps/devLinks";

/**
 * 切换应用的启用/停用状态
 * POST /api/apps/[appId]/toggle
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  try {
    const { appId } = await context.params;

    // dev-link 应用不归安装配置管：启停随 `ginkgo dev` 进程生命周期
    if (isDevAppsEnabled() && getDevLinkByAppId(appId)) {
      return NextResponse.json(
        { error: `应用 [${appId}] 正在本地开发链接（ginkgo dev）中运行，请先在 CLI 侧 unlink 或退出 dev 模式` },
        { status: 409 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { enabled } = body;

    if (typeof enabled !== "boolean") {
      return NextResponse.json(
        { error: "Invalid enabled state (boolean required)" },
        { status: 400 }
      );
    }

    const result = await AppPackageManager.toggleApp(appId, enabled);
    if (!result.success) {
      return NextResponse.json(
        { error: result.message || `App not found: ${appId}` },
        { status: result.status ?? 500 }
      );
    }

    return NextResponse.json({ success: true, appId, enabled });
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

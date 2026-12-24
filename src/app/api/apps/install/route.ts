import { NextResponse } from "next/server";
import { AppPackageManager } from "@/lib/apps/packageManager";
import { validatePackageSpec } from "@/lib/apps/appSpec";
import { isDevAppsEnabled, listDevLinks } from "@/lib/apps/devLinks";
import { assertAppInstallGate } from "@/lib/apps/appInstallGate";
import type { AppPermission } from "@ginkgolab/app-sdk";

/**
 * 动态安装应用包（高危：取 npm tarball 落地 + 模块求值 = 任意代码执行）。
 *
 * 三重闸门（缺一不可，与 update 路由共用 appInstallGate；架构守卫强制断言）：
 *   1. `GINKGO_ALLOW_APP_INSTALL=1` 显式开启，默认关闭；
 *   2. 配置了 `GINKGO_APP_INSTALL_TOKEN` 时必须匹配 `x-ginkgo-install-token`；
 *   3. spec 白名单校验（appSpec.validatePackageSpec）。
 */

interface InstallBody {
  packageSpec?: unknown;
  enableImmediately?: unknown;
  /** 用户已确认的权限清单（两段握手第二步） */
  acknowledgedPermissions?: unknown;
  /** 用户已确认"未声明权限清单 = 本机完整访问权"（W3-L1 全权握手第二步） */
  acknowledgedFullAccess?: unknown;
}

export async function POST(req: Request) {
  // 1+2. 能力开关 + 独立令牌（共享闸门）
  const gate = assertAppInstallGate(req);
  if (!gate.ok) return gate.response;
  if (gate.tokenUnset) {
    console.warn(
      "[apps] 安装功能已开启但未配置 GINKGO_APP_INSTALL_TOKEN：共享/公网环境请务必配置该令牌"
    );
  }

  try {
    const body = (await req.json().catch(() => ({}))) as InstallBody;

    // 3. spec 校验（与 packageManager 内的校验同源，这里提前给出 400）
    const validation = validatePackageSpec(body.packageSpec);
    if (!validation.ok) {
      return NextResponse.json(
        { error: `非法的应用包标识：${validation.reason}` },
        { status: 400 }
      );
    }

    // dev-link 冲突防护：npm 名与链接中的包名一致 → 拒绝（安装会覆盖插件树，
    // 而 linked 定义仍会覆盖注册表，产生「装了却跑链接版」的迷惑状态）
    if (isDevAppsEnabled() && validation.value.packageName) {
      const linked = listDevLinks().find(
        (record) => record.packageName === validation.value.packageName
      );
      if (linked) {
        return NextResponse.json(
          {
            error: `包 ${validation.value.packageName} 正在本地开发链接（${linked.appRoot}）中运行，请先在 CLI 侧 unlink 再安装`,
          },
          { status: 409 }
        );
      }
    }

    const acknowledged = Array.isArray(body.acknowledgedPermissions)
      ? body.acknowledgedPermissions.filter(
          (item): item is string => typeof item === "string"
        )
      : undefined;

    const result = await AppPackageManager.installPackage(
      (body.packageSpec as string).trim(),
      {
        enableImmediately: body.enableImmediately !== false,
        ...(acknowledged ? { acknowledgedPermissions: acknowledged } : {}),
        ...(body.acknowledgedFullAccess === true
          ? { acknowledgedFullAccess: true }
          : {}),
      }
    );

    if (result.success) {
      return NextResponse.json(result);
    }

    // 权限握手第一步：409 + 权限清单，前端确认后带 acknowledgedPermissions 重试
    if (result.code === "permissions_required") {
      return NextResponse.json(
        {
          error: result.message,
          code: result.code,
          appId: result.appId,
          name: result.name,
          requiredPermissions: result.requiredPermissions satisfies
            | AppPermission[]
            | undefined,
          // 环境校验矩阵随 409 一并下发：权限确认与环境提示同屏完成
          ...(result.envCheck ? { envCheck: result.envCheck } : {}),
          ...(result.envWarning ? { envWarning: result.envWarning } : {}),
          hint: "包已下载但未启用：确认权限后带上 acknowledgedPermissions 重新提交即可启用",
        },
        { status: 409 }
      );
    }

    // 全权确认握手（W3-L1）：未声明权限清单的应用 → 409 + fullAccess，
    // 前端渲染"本机完整访问权"警告面板，确认后带 acknowledgedFullAccess 重试
    if (result.code === "full_access_required") {
      return NextResponse.json(
        {
          error: result.message,
          code: result.code,
          appId: result.appId,
          name: result.name,
          fullAccess: true,
          hint: "确认接受本机完整访问权后，带上 acknowledgedFullAccess: true 重新提交即可完成安装",
        },
        { status: 409 }
      );
    }

    // 结果自带 status 时优先（如版本不一致=409，包作者的构建错误不是服务端
    // 故障）；否则按失败码映射
    const status =
      result.status ??
      (result.code === "invalid_spec"
        ? 400
        : result.code === "incompatible_app"
          ? 409
          : 500);
    return NextResponse.json(
      {
        error: result.message,
        code: result.code,
        // 环境校验矩阵随错误响应一并下发（AppStoreModal 在错误分支也渲染矩阵）
        ...(result.envCheck ? { envCheck: result.envCheck } : {}),
        ...(result.envWarning ? { envWarning: result.envWarning } : {}),
      },
      { status }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

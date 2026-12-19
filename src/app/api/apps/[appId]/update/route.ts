import { NextResponse } from "next/server";
import { AppPackageManager } from "@/lib/apps/packageManager";
import type { UpdateResult } from "@/lib/apps/appUpdater";
import {
  assertAppInstallGate,
  APP_INSTALL_DISABLED_MESSAGE,
} from "@/lib/apps/appInstallGate";

/**
 * 更新已安装应用（高危：与安装同源的三重闸门，架构守卫强制断言）。
 * POST /api/apps/[appId]/update
 * body: { version?, packageSpec?, force?, acknowledgedPermissions?, acknowledgedFullAccess? }
 *
 * 两阶段安全模型（docs/app-update-plan.md §4.3）：stage → 握手 → commit，
 * 任何 409 盘上零变化；成功后 pendingRestart=true（重启生效，注册表不动）。
 */
const UPDATE_CODE_STATUS: Record<
  NonNullable<UpdateResult["code"]>,
  number
> = {
  not_found: 404,
  seeded_rejected: 400,
  spec_required: 400,
  dev_link_conflict: 409,
  already_current: 409,
  incompatible_app: 409,
  permissions_required: 409,
  full_access_required: 409,
  install_failed: 500,
};

interface UpdateBody {
  version?: unknown;
  packageSpec?: unknown;
  force?: unknown;
  acknowledgedPermissions?: unknown;
  acknowledgedFullAccess?: unknown;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  // 1+2. 能力开关 + 独立令牌（与 install 同源共享闸门）
  const gate = assertAppInstallGate(req);
  if (!gate.ok) return gate.response;
  if (gate.tokenUnset) {
    console.warn(
      "[apps] 安装/更新功能已开启但未配置 GINKGO_APP_INSTALL_TOKEN：共享/公网环境请务必配置该令牌"
    );
  }

  try {
    const { appId } = await context.params;
    const body = (await req.json().catch(() => ({}))) as UpdateBody;

    const result = await AppPackageManager.updatePackage(appId, {
      ...(typeof body.version === "string" && body.version.trim()
        ? { version: body.version.trim() }
        : {}),
      ...(typeof body.packageSpec === "string" && body.packageSpec.trim()
        ? { packageSpec: body.packageSpec.trim() }
        : {}),
      ...(body.force === true ? { force: true } : {}),
      ...(Array.isArray(body.acknowledgedPermissions)
        ? {
            acknowledgedPermissions: body.acknowledgedPermissions.filter(
              (item): item is string => typeof item === "string"
            ),
          }
        : {}),
      ...(body.acknowledgedFullAccess === true
        ? { acknowledgedFullAccess: true }
        : {}),
    });

    if (result.success) {
      return NextResponse.json(result);
    }

    const status =
      result.status ??
      (result.code ? UPDATE_CODE_STATUS[result.code] : 500);
    return NextResponse.json(
      {
        error: result.message ?? "更新失败",
        code: result.code,
        appId: result.appId,
        name: result.name,
        fromVersion: result.fromVersion,
        toVersion: result.toVersion,
        ...(result.requiredPermissions
          ? { requiredPermissions: result.requiredPermissions }
          : {}),
        ...(result.code === "full_access_required" ? { fullAccess: true } : {}),
        ...(result.code === "permissions_required"
          ? {
              hint: "新版申请了额外权限：确认后带上 acknowledgedPermissions（旧集合 ∪ 新增）重试即可完成更新",
            }
          : {}),
        ...(result.code === "full_access_required"
          ? {
              hint: "确认接受本机完整访问权后，带上 acknowledgedFullAccess: true 重试即可完成更新",
            }
          : {}),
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

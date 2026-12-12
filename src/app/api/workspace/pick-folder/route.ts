import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { workspaceStore } from "@/lib/workspaceStore";
import {
  pickNativeDirectory,
  type PickerOutcome,
} from "@/lib/nativeFolderPicker";
import { translateFor } from "@/i18n/server";

/**
 * 展开 `~` 并校验为绝对路径。
 *
 * 必须拒绝相对路径：服务进程的 cwd 是 CLI 运行时目录（node_modules 内），
 * 相对路径会被解析到那里，用户拿到的报错路径完全不可理解。
 */
function resolveUserPath(
  input: string,
  locale?: string
): { ok: true; path: string } | { ok: false; error: string } {
  const raw = input.trim();
  const expanded =
    raw === "~"
      ? os.homedir()
      : raw.startsWith("~/")
        ? path.join(os.homedir(), raw.slice(2))
        : raw;
  if (!path.isAbsolute(expanded)) {
    return {
      ok: false,
      error: translateFor(locale, "workspace.picker.invalidPath"),
    };
  }
  return { ok: true, path: path.normalize(expanded) };
}

/** 校验目录可用性：存在且确为目录（手输路径的主要失败面） */
async function inspectDirectory(
  dir: string,
  locale?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const stat = await fs.stat(dir);
    if (!stat.isDirectory()) {
      return { ok: false, error: translateFor(locale, "workspace.picker.notDirectory", { path: dir }) };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: translateFor(locale, "workspace.picker.missingDirectory", { path: dir }),
    };
  }
}

/**
 * 选择器在飞锁：同一时刻只允许一个原生框在等待，防止连点叠框
 * （叠框会让两个框互相抢焦点，双双立刻取消——vuagent 同款教训）。
 */
let pickerInFlight = false;

/** 复位选择器锁（测试专用：绕开 10 分钟超时窗口） */
export function resetPickerInFlightForTesting(): void {
  pickerInFlight = false;
}

/** 选中结果 → 校验 + 注册工作区（选择器与手输两条路径共用的收尾） */
async function registerPickedFolder(
  pickedPath: string,
  appId: string,
  locale?: string
): Promise<NextResponse> {
  const verdict = await inspectDirectory(pickedPath, locale);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.error }, { status: 400 });
  }
  const folderName = path.basename(pickedPath) || "workspace";
  const workspace = await workspaceStore.create({
    name: folderName,
    path: pickedPath,
    appId,
  });
  return NextResponse.json({ success: true, workspace });
}

/** 三态结果 → HTTP 契约（picked 已在调用点先行处理，此处只收取消/不可用） */
function pickerResponse(
  outcome: Exclude<PickerOutcome, { status: "picked" }>,
  locale?: string
): NextResponse {
  if (outcome.status === "cancelled") {
    return NextResponse.json({ canceled: true });
  }
  return NextResponse.json(
    {
      error: translateFor(locale, "workspace.picker.unavailableReason", {
        reason: outcome.reason,
      }),
      hint: outcome.hint,
      pickerUnavailable: true,
    },
    { status: 503 }
  );
}

/**
 * POST /api/workspace/pick-folder
 *
 * 两种入口（同一个端点，避免客户端分叉）：
 *  1. 传 `path` → 直接校验并注册（**全平台可用**，确定性入口）；
 *  2. 不传 → 弹系统原生文件夹选择框（macOS/Windows/Linux），三态：
 *     200 {canceled:true}      用户取消（前端静默；快速取消 = 框没弹出，前端回退手输）
 *     200 {success,workspace}  选中并创建
 *     409 PICKER_BUSY          已有一个选择框在等待操作
 *     503 pickerUnavailable    选择器不可用（error + 可执行 hint，前端回退手输）
 */
export async function POST(req: Request) {
  // 在 try 外声明：catch 分支的兜底文案同样需要它
  let locale: string | undefined;
  try {
    const body = await req.json().catch(() => ({}));
    const appId =
      typeof body?.appId === "string" && body.appId.trim()
        ? body.appId.trim()
        : "general";
    // 界面语言随请求透传：原生框标题与失败提示按此渲染（docs/i18n-plan.md §6 P2）
    locale = typeof body?.locale === "string" ? body.locale : undefined;

    // 1. 显式路径优先：不依赖 GUI 自动化，任何平台/任何焦点状态都可用
    const explicit = typeof body?.path === "string" ? body.path.trim() : "";
    if (explicit) {
      const resolved = resolveUserPath(explicit, locale);
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: 400 });
      }
      return await registerPickedFolder(resolved.path, appId, locale);
    }

    // 2. 原生选择器（三态 + 防叠框）
    if (pickerInFlight) {
      return NextResponse.json(
        {
          error: translateFor(locale, "workspace.picker.busy"),
          code: "PICKER_BUSY",
        },
        { status: 409 }
      );
    }
    pickerInFlight = true;
    try {
      const outcome = await pickNativeDirectory({ locale });
      if (outcome.status === "picked") {
        return await registerPickedFolder(outcome.path, appId, locale);
      }
      return pickerResponse(outcome, locale);
    } finally {
      pickerInFlight = false;
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : translateFor(locale, "workspace.picker.failed") },
      { status: 500 }
    );
  }
}

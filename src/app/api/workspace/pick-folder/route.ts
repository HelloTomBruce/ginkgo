import { NextResponse } from "next/server";
import { exec } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { workspaceStore } from "@/lib/workspaceStore";

const execAsync = promisify(exec);

/**
 * 原生选择器等待上限。GUI 对话框可能因权限/窗口层级问题拿不到焦点，
 * 无超时会让请求永久挂起（表现为「点了没反应」），故必须有界。
 */
const PICKER_TIMEOUT_MS = 180_000;

/**
 * 展开 `~` 并校验为绝对路径。
 *
 * 必须拒绝相对路径：服务进程的 cwd 是 CLI 运行时目录（node_modules 内），
 * 相对路径会被解析到那里，用户拿到的报错路径完全不可理解。
 */
function resolveUserPath(
  input: string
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
      error: "请填写绝对路径（例如 /Users/you/code/my-project 或 ~/code/my-project）",
    };
  }
  return { ok: true, path: path.normalize(expanded) };
}

/** 校验目录可用性：存在且确为目录（手输路径的主要失败面） */
async function inspectDirectory(
  dir: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const stat = await fs.stat(dir);
    if (!stat.isDirectory()) {
      return { ok: false, error: `不是目录：${dir}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: `目录不存在或不可访问：${dir}` };
  }
}

/**
 * 唤起 macOS 原生文件夹选择器。
 *
 * 关键事实：该对话框由服务进程（可能从终端 fork、无前台焦点）呼出，
 * 实测在拿不到焦点时会**未经用户操作直接返回 -128（取消）**。因此调用方
 * 必须把「取消」当作正常分支，并且始终提供手输路径作为确定性备选入口。
 */
type PickResult =
  | { kind: "picked"; path: string }
  | { kind: "canceled"; detail?: string }
  | { kind: "unavailable"; detail: string };

async function pickFolderViaOsascript(): Promise<PickResult> {
  // 先激活以便对话框尽量前置（无权限时忽略该步失败，不阻断选择）
  const script =
    `osascript -e 'tell application "System Events" to activate' ` +
    `-e 'POSIX path of (choose folder with prompt "选择工作区工程目录")'`;
  try {
    const { stdout } = await execAsync(script, { timeout: PICKER_TIMEOUT_MS });
    const picked = stdout.trim();
    if (!picked) return { kind: "canceled" };
    return { kind: "picked", path: picked.replace(/\/+$/, "") };
  } catch (err: unknown) {
    const msg = String(err);
    if (msg.includes("User canceled") || msg.includes("error number -128")) {
      return { kind: "canceled" };
    }
    // exec 超时/被杀时错误对象暴露 killed/signal（错误文本里通常不含这些词，
    // 只靠字符串匹配会漏判成「不可用」）
    const execErr = err as { killed?: boolean; signal?: string | null; message?: string };
    if (execErr?.killed || execErr?.signal) {
      return { kind: "canceled", detail: "选择器等待超时" };
    }
    return {
      kind: "unavailable",
      detail: (execErr?.message ?? msg).split("\n")[0] ?? "未知原因",
    };
  }
}

/**
 * POST /api/workspace/pick-folder
 *
 * 两种入口（同一个端点，避免客户端分叉）：
 *  1. 传 `path` → 直接校验并注册（**全平台可用**，确定性入口）；
 *  2. 不传 → 在 macOS 上唤起系统文件夹选择框（best-effort，失败/取消时客户端
 *     应回落到手输路径，而不是静默结束）。
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const appId =
      typeof body?.appId === "string" && body.appId.trim()
        ? body.appId.trim()
        : "general";

    // 1. 显式路径优先：不依赖 GUI 自动化，任何平台/任何焦点状态都可用
    const explicit = typeof body?.path === "string" ? body.path.trim() : "";
    if (explicit) {
      const resolved = resolveUserPath(explicit);
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: 400 });
      }
      const verdict = await inspectDirectory(resolved.path);
      if (!verdict.ok) {
        return NextResponse.json({ error: verdict.error }, { status: 400 });
      }
      const folderName = path.basename(resolved.path) || "workspace";
      const workspace = await workspaceStore.create({
        name: folderName,
        path: resolved.path,
        appId,
      });
      return NextResponse.json({ success: true, workspace });
    }

    // 2. 原生选择器（仅 macOS 提供）
    if (os.platform() !== "darwin") {
      return NextResponse.json(
        {
          error: "当前系统不支持原生文件夹对话框，请直接填写工作区绝对路径",
          pickerUnavailable: true,
        },
        { status: 400 }
      );
    }

    const picked = await pickFolderViaOsascript();
    if (picked.kind === "canceled") {
      return NextResponse.json({ canceled: true });
    }
    if (picked.kind === "unavailable") {
      return NextResponse.json(
        {
          error: `无法唤起系统文件夹选择器（${picked.detail ?? "未知原因"}），请直接填写绝对路径`,
          pickerUnavailable: true,
        },
        { status: 502 }
      );
    }

    const verdict = await inspectDirectory(picked.path);
    if (!verdict.ok) {
      return NextResponse.json({ error: verdict.error }, { status: 400 });
    }
    const folderName = path.basename(picked.path) || "workspace";
    const workspace = await workspaceStore.create({
      name: folderName,
      path: picked.path,
      appId,
    });
    return NextResponse.json({ success: true, workspace });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "文件夹选择失败" },
      { status: 500 }
    );
  }
}

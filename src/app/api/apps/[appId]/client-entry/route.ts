import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { NextResponse, connection } from "next/server";
import { appRegistry } from "@/lib/apps/registry";
import { getPluginsDir } from "@/lib/storagePaths";
import { isDevAppsEnabled, getDevLinkByAppId } from "@/lib/apps/devLinks";
import { appPackageDir } from "@/lib/apps/pluginTree";

/**
 * 第三方应用客户端入口下发（领域中立机制）
 * GET /api/apps/[appId]/client-entry
 *
 * 为什么要它：npm 安装的应用，其客户端插槽组件无法经 `clientProjection`
 * 纯数据投影送达浏览器（组件不可序列化）。应用在 manifest 声明
 * `clientEntry`（包内相对路径）后，宿主把该产物原样下发给浏览器，
 * 由加载器以 IIFE 执行并取回组件。
 *
 * 安全门禁（三重）：
 * 1. 仅已注册应用；
 * 2. 仅已启用应用（停用后不得再下发任意脚本）；
 * 3. 入口路径必须落在**该应用自己的包目录内**（防 `../../` 读取任意文件）。
 */
// 更新后「重启生效」语义的客户端半边（docs/app-update-plan.md §4.4）：
// 物理换入新包后，本路由若即时从盘上读 IIFE，会出现「新客户端 + 旧服务端」
// 混合窗口。按进程缓存首读内容——重启前一直服务旧版（与注册表同一生效
// 语义；dev-link 不钉：重建即重启进程，缓存天然失效且内容哈希 ETag 需实时读）。
const clientEntryCache = new Map<string, { source: string; etag: string }>();

/** 测试专用：清空钉住缓存（模拟新进程） */
export function resetClientEntryCacheForTesting(): void {
  clientEntryCache.clear();
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ appId: string }> }
) {
  const { appId } = await context.params;

  // 动态守卫：registry/客户端入口文件都是运行时事实，禁止构建期预渲染
  // （cacheComponents 会把无请求访问的 GET 静态化——registry 构建期为空，
  // 404 "no clientEntry" 被冻结，生产运行时一直命中——dev-status/metrics
  // 同款坑第三处，v0.4.0 升级路径实测）
  await connection();

  if (!appRegistry.has(appId)) {
    return NextResponse.json({ error: `App not found: ${appId}` }, { status: 404 });
  }
  if (!appRegistry.isAppEnabled(appId)) {
    return NextResponse.json({ error: `App disabled: ${appId}` }, { status: 403 });
  }

  const app = appRegistry.get(appId);
  const clientEntry = app?.manifest.clientEntry;
  const packageName = app?.manifest.package;
  if (!clientEntry || !packageName) {
    return NextResponse.json(
      { error: `App has no clientEntry: ${appId}` },
      { status: 404 }
    );
  }

  // 包根目录：dev-link 应用取链接目录；安装应用取 plugins 目录下的包目录
  const devLink = isDevAppsEnabled() ? getDevLinkByAppId(appId) : undefined;
  const packageRoot = devLink?.status === "ready"
    ? devLink.appRoot
    : appPackageDir(getPluginsDir(), packageName);
  const target = path.resolve(packageRoot, clientEntry);

  // 路径穿越守卫：解析结果必须在该包目录内
  const normalizedRoot = path.resolve(packageRoot) + path.sep;
  if (!target.startsWith(normalizedRoot)) {
    return NextResponse.json(
      { error: "clientEntry 解析越出应用包目录" },
      { status: 400 }
    );
  }

  try {
    // 进程内钉住（仅安装态应用）：首读后缓存，混合窗口归零。
    // 缓存键带 manifest.version——卸载→重装（注册表已是新定义、新版本）后
    // 键变化自然失效，不会继续服务旧 IIFE（反向混合窗口）；更新场景注册表
    // 版本不动，键不变，继续服务旧版直到重启（正向语义）。
    const cacheKey = `${appId}@${app?.manifest.version ?? "0"}`;
    const cached = devLink?.status !== "ready" ? clientEntryCache.get(cacheKey) : undefined;
    if (cached) {
      const request = _req;
      if (request.headers.get("if-none-match") === cached.etag) {
        return new Response(null, {
          status: 304,
          headers: { ETag: cached.etag, "Cache-Control": "no-cache" },
        });
      }
      return new Response(cached.source, {
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-cache",
          ETag: cached.etag,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const source = await fs.readFile(target, "utf-8");
    // 强校验器：应用版本变化即 ETag 变化（analytics IIFE ≈1.2MB，no-store 会让
    // 浏览器每次加载都全量重下重解析）。no-cache + ETag = 每次以 304 复核，
    // 升级后立刻失效——既拿到缓存收益，又保住「应用升级必须立刻生效」。
    // dev-link 应用版本号在开发期通常不变，改用**内容哈希**：重建即失效。
    const etag = devLink?.status === "ready"
      ? `W/"${appId}-dev-${createHash("sha1").update(source).digest("hex").slice(0, 16)}"`
      : `W/"${appId}-${app?.manifest.version ?? "0"}-${source.length}"`;
    // 首读入缓存（重启生效语义：服务端旧定义期间客户端也保持旧版）
    if (devLink?.status !== "ready") {
      clientEntryCache.set(cacheKey, { source, etag });
    }
    const request = _req;
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, "Cache-Control": "no-cache" },
      });
    }
    return new Response(source, {
      headers: {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-cache",
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json(
      { error: `clientEntry 文件不存在：${clientEntry}` },
      { status: 404 }
    );
  }
}

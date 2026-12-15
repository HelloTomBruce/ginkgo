/**
 * 预览会话注册表（会话级）：HyperFrames Studio 后台预览服务的启动/复用/停止。
 * wrapper 启动后台服务后设计上就自行退出——存活判定以 URL 探活为准；
 * XDG 状态目录按会话隔离（cliBridge.hyperframesChildEnv），工程真相归服务端。
 */
import type { ChildProcess } from "node:child_process";
import { killProcessTree, runHyperframes, spawnCliProcess } from "../cliBridge";

/**
 * 启动 L4 活预览服务的 CLI 参数。
 *
 * `--no-open` 必须保留：hyperframes preview 默认会在系统浏览器自动打开
 * Studio（--background 首次启动该工程时也会），平台要求由用户点击工作台
 * 链接才打开新窗口，不能让后台进程主动弹窗。
 */
export const HYPERFRAMES_PREVIEW_ARGS = [
  "preview",
  "--background",
  "--no-open",
] as const;

/** 预览会话输出尾带（诊断用：启动失败时动作网关据此回传原因） */
export function previewSessionOutputTail(sessionId: string): string {
  const s = previewSessions.get(sessionId);
  return s?.output ? s.output.slice(-300) : "";
}

/** video_render_status：查询后台渲染作业状态（纯内存查询，任意权限档可轮询） */


// ---------- 预览会话（L4 活预览：链接持久，跨轮次复用） ----------

interface PreviewSession {
  url?: string;
  /** 预览服务的目标工程名（从 wrapper 输出 #project/<name> 解析，工程真相归服务端） */
  project?: string;
  output: string;
  child?: ChildProcess;
  port?: number;
  /** 启动时的工程目录（releaseSessionResources 据此执行 preview --stop） */
  cwd?: string;
}

/** key = sessionId；预览服务是会话级长驻资源，只在 onSessionEnd 释放 */
const previewSessions = new Map<string, PreviewSession>();

/** 仅认本机回环地址的预览链接（该 URL 会进入前端 <a href>/复制面板，安全边界） */
const PREVIEW_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/\S*/;

function handlePreviewOutput(session: PreviewSession, d: unknown): void {
  session.output += String(d);
  if (session.output.length > 20_000) session.output = session.output.slice(-10_000);
  if (!session.url) {
    const hit = PREVIEW_URL_RE.exec(session.output);
    if (hit) session.url = hit[0].replace(/[)\].,]+$/, "");
  }
  if (!session.project) {
    const hit = /#project\/([\w.-]+)/.exec(session.output);
    if (hit) session.project = hit[1];
  }
}

/** 预览服务探活：HEAD 基地址（去 fragment），2s 超时 */
async function previewAlive(url: string): Promise<boolean> {
  return fetch(url.replace(/#.*$/, ""), { method: "HEAD", signal: AbortSignal.timeout(2_000) })
    .then((r) => r.ok)
    .catch(() => false);
}

async function waitPreviewUrl(key: string, timeoutMs = 30_000): Promise<string | undefined> {
  const session = previewSessions.get(key);
  if (!session) return undefined;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (session.url) return session.url;
    // `preview --background` 的 wrapper 正常行为就是启动分离的后台服务后自行退出：
    // 退出时若已捕获 URL 即为成功；给 300ms 容忍 stdout 尾包与 exit 事件的竞态
    if (session.child && session.child.exitCode != null) {
      await new Promise((r) => setTimeout(r, 300));
      return session.url;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return session.url;
}

/**
 * 启动（或复用）会话级 HyperFrames 预览服务，返回新窗口打开 / 控制面板展示的链接。
 *
 * 复用语义：wrapper 启动后台服务后**设计上就会退出**（exitCode != null 是常态），
 * 存活判定以「URL 探活」为准而非 wrapper 进程——有 URL 且探活通过即复用；
 * 否则重新拉起（CLI 自动选空闲端口，会话状态目录隔离）。
 */
export interface PreviewLinkResult {
  url: string;
  /** 目标工程名（工程真相归服务端；客户端不再自行拼 fragment） */
  project?: string;
}

/** 并发首调互斥：同一会话的多个并发首调只允许一个走 spawn（其余等待复用其结果） */
const ensureInFlight = new Map<string, Promise<PreviewLinkResult | undefined>>();

export async function ensurePreviewLink(
  sessionId: string,
  sandboxDir: string
): Promise<PreviewLinkResult | undefined> {
  const key = sessionId || "default";
  const inFlight = ensureInFlight.get(key);
  if (inFlight) return inFlight;
  const promise = ensurePreviewLinkInner(sessionId, sandboxDir).finally(() =>
    ensureInFlight.delete(key)
  );
  ensureInFlight.set(key, promise);
  return promise;
}

async function ensurePreviewLinkInner(
  sessionId: string,
  sandboxDir: string
): Promise<PreviewLinkResult | undefined> {
  const key = sessionId || "default";
  const existing = previewSessions.get(key);
  // 切工程守卫：已启动预览的目标工程与请求不一致时，先停旧再拉新——
  // 否则 Studio（按 cwd 记录工程）会展示旧工程，预览串台
  if (existing?.cwd && existing.cwd !== sandboxDir) {
    await stopPreviewSession(sessionId, existing.cwd);
  } else if (existing?.url && (await previewAlive(existing.url))) {
    return { url: existing.url, project: existing.project };
  }
  const session: PreviewSession = { output: "", cwd: sandboxDir };
  previewSessions.set(key, session);
  try {
    // 不指定 --port：CLI 自动选下一个空闲端口。会话级 XDG 状态目录
    //（hyperframesChildEnv(sessionId)）保证各会话的预览记录互相隔离——
    // 本会话首启即新实例，二次调用 wrapper attach 本会话自己的服务，
    // fragment 即正确工程，无跨项目串台面。
    const child = await spawnCliProcess(HYPERFRAMES_PREVIEW_ARGS, sandboxDir, sessionId);
    session.child = child;
    child.stdout?.on("data", (d) => handlePreviewOutput(session, d));
    child.stderr?.on("data", (d) => handlePreviewOutput(session, d));
    const url = await waitPreviewUrl(key, 30_000);
    if (url) {
      // 探活：死链接不外发（如 dev 重启后端口残留）
      const alive = await previewAlive(url);
      if (alive) {
        session.url = url;
        return { url, project: session.project };
      }
    }
  } catch {
    // 启动异常：保留诊断输出供动作网关回传
  }
  return undefined;
}

/** 停止会话的预览服务（控制面板「停止预览」动作）：CLI --stop + 清理会话注册表 */
export async function stopPreviewSession(sessionId: string, sandboxDir: string): Promise<void> {
  const key = sessionId || "default";
  const session = previewSessions.get(key);
  if (session?.child && session.child.exitCode == null) killProcessTree(session.child);
  previewSessions.delete(key);
  try {
    // sessionId 必须透传：XDG 状态目录按会话隔离，--stop 要命中发起会话的记录
    await runHyperframes(["preview", "--stop"], {
      cwd: session?.cwd ?? sandboxDir,
      timeoutMs: 30_000,
      sessionId,
    });
  } catch {
    // --stop 失败（如服务本就已死）不影响控制流
  }
}

/** video_snapshot_strip：确定性采样全故事板（一次调用覆盖全部场景） */



/** 会话结束时的预览资源清理：kill wrapper + 显式 preview --stop 后台服务 */
export async function releasePreviewResources(sessionId: string): Promise<void> {
  const session = previewSessions.get(sessionId);
  const cwd = session?.cwd;
  if (session?.child && session.child.exitCode == null) killProcessTree(session.child);
  previewSessions.delete(sessionId);
  if (cwd) {
    try {
      await runHyperframes(["preview", "--stop"], { cwd, timeoutMs: 30_000, sessionId });
    } catch {
      // 服务本就不在（或已被停止）时忽略
    }
  }
}

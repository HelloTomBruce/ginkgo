import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { resolveWorkspaceContext, resolveSafeWorkspacePath } from "@/lib/workspaceResolver";
import { sessionStore } from "@/lib/sessionStore";
import {
  DEFAULT_WORKSPACE_ID,
  workspaceStore,
  type WorkspaceRecord,
} from "@/lib/workspaceStore";
import type { AppWorkspaceContextInfo } from "@ginkgolab/app-sdk";

const execAsync = promisify(exec);

/** 压缩/二进制扩展名：git 差异与文件预览不读取内容（防大文件炸前端） */
const BINARY_ARTIFACT_EXTENSIONS = new Set([
  ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".zst",
  ".node", ".wasm", ".bin", ".dylib", ".so", ".dll", ".exe",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".avif",
  ".mp4", ".mov", ".webm", ".mp3", ".wav", ".flac",
  ".pdf", ".duckdb", ".db", ".sqlite", ".sqlite3",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".psd", ".ai", ".sketch", ".fig",
]);

function isBinaryArtifactPath(p: string): boolean {
  return BINARY_ARTIFACT_EXTENSIONS.has(path.extname(p).toLowerCase());
}

async function detectIsGitRepo(sandboxDir: string): Promise<boolean> {
  try {
    await execAsync("git rev-parse --is-inside-work-tree", { cwd: sandboxDir });
    return true;
  } catch {
    return false;
  }
}

export const DEFAULT_WORKSPACE_IGNORE_PATTERNS = new Set([
  // 1. 依赖与包管理 (Node / Python / Go / PHP / iOS)
  "node_modules",
  ".pnpm-store",
  ".yarn",
  "vendor",
  "Pods",
  ".venv",
  "venv",
  "env",
  "virtualenv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",

  // 2. 构建产物与打包输出 (Next.js / Vite / Webpack / Rust / Java / .NET)
  ".next",
  ".nuxt",
  ".output",
  ".astro",
  "dist",
  "build",
  "out",
  "target",
  "bin",
  "obj",
  ".turbo",
  ".parcel-cache",

  // 3. 版本控制与代码仓库元数据
  ".git",
  ".svn",
  ".hg",

  // 4. 测试与代码覆盖率报告
  "coverage",
  ".nyc_output",

  // 5. IDE、系统杂项与本地临时缓存
  ".idea",
  ".cache",
  "temp",
  "tmp",
  ".DS_Store",
  "Thumbs.db",

  // 6. 聊天图片附件（POST multipart 上传，经 /api/workspace 引用 URL 内联给视觉模型；
  //    不出现在工作台文件树，避免与产物文件混排）
  "attachments",
]);

/** 聊天附件白名单（扩展名 → MIME）：SVG 不在内——与 raw 分支同判（Stored-XSS 防线） */
const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** magic bytes 魔数校验（防扩展名伪装）：仅认 PNG/JPEG/WebP/GIF 文件签名 */
function detectImageMime(head: Buffer): string | null {
  if (head.length < 12) return null;
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  const gif = head.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  return null;
}

/**
 * 聊天附件上传（POST multipart/form-data）：
 * 落盘 <sandboxDir>/attachments/<时间戳>-<随机>-<消毒名>.<ext>，返回引用 URL
 * （与 diagram_check 的 previewUrl 同族的只读投影路径，供消息历史持久化与
 * 服务端内联器按需读取）。
 */
async function handleAttachmentUpload(req: Request): Promise<Response> {
  const form = await req.formData();
  const appId = String(form.get("appId") || "general");
  const sessionId = String(form.get("sessionId") || "default");
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "缺少 file 字段" }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `图片超过大小上限（${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB）` },
      { status: 413 }
    );
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  const mime = detectImageMime(buffer);
  if (!mime) {
    return NextResponse.json(
      { error: "仅支持 PNG / JPEG / WebP / GIF 图片（已按文件签名校验，不接受伪装扩展名）" },
      { status: 415 }
    );
  }

  let customRootDir: string | undefined;
  if (sessionId && sessionId !== "default") {
    const sessionRecord = await sessionStore.get(sessionId);
    if (sessionRecord?.workspaceId) {
      const wsRecord = await workspaceStore.get(sessionRecord.workspaceId);
      if (wsRecord?.path) {
        customRootDir = wsRecord.path;
      }
    }
  }
  const ws = await resolveWorkspaceContext({ appId, sessionId, customRootDir });

  const ext = Object.entries(ATTACHMENT_MIME_BY_EXT).find(([, value]) => value === mime)?.[0] ?? ".png";
  const sanitizedBase =
    (file.name || "image")
      .replace(/\.[^.]*$/, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64) || "image";
  const storedName = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}-${sanitizedBase}${ext}`;
  const relativePath = `attachments/${storedName}`;
  await fs.mkdir(path.join(ws.sandboxDir, "attachments"), { recursive: true });
  await fs.writeFile(await resolveSafeWorkspacePath(ws.sandboxDir, relativePath), buffer);

  const url =
    `/api/workspace?appId=${encodeURIComponent(appId)}` +
    `&sessionId=${encodeURIComponent(sessionId)}` +
    `&filePath=${encodeURIComponent(relativePath)}`;
  return NextResponse.json({
    ok: true,
    path: relativePath,
    url,
    contentType: mime,
    bytes: buffer.byteLength,
  });
}

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
  ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar",
  ".woff", ".woff2", ".ttf", ".eot",
  ".mp3", ".mp4", ".mov", ".wasm", ".exe", ".bin",
]);

const MAX_SCAN_ITEMS = 1000;

interface WorkspaceFileItem {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  updatedAt: number;
}

/**
 * GET /api/workspace
 * 查询工作区文件树或单个文件内容
 * - ?appId=general&sessionId=xxx : 返回文件树列表
 * - ?appId=general&sessionId=xxx&filePath=src/index.ts : 返回文件文本内容
 *
 * 安全线约束：工作区根目录一律由服务端从 sessionStore→workspaceStore
 * 按 sessionId 解析（或回落默认沙箱），不接受客户端透传的文件系统路径。
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const appId = searchParams.get("appId") || "general";
    const sessionId = searchParams.get("sessionId") || "default";
    const filePath = searchParams.get("filePath");
    const raw = searchParams.get("raw") === "true";
    const action = searchParams.get("action");

    let customRootDir: string | undefined;
    let wsRecord: WorkspaceRecord | null = null;
    if (sessionId && sessionId !== "default") {
      const sessionRecord = await sessionStore.get(sessionId);
      if (sessionRecord?.workspaceId) {
        wsRecord = await workspaceStore.get(sessionRecord.workspaceId);
        if (wsRecord?.path) {
          customRootDir = wsRecord.path;
        }
      }
    }

    const ws = await resolveWorkspaceContext({ appId, sessionId, customRootDir });

    // 0a. 工作区元信息上下文查询（供 WorkspaceSlot 注入 AppWorkspaceProps.workspace）
    if (action === "context") {
      const isGitRepo = await detectIsGitRepo(ws.sandboxDir);
      const workspace: AppWorkspaceContextInfo = {
        id: wsRecord?.id ?? DEFAULT_WORKSPACE_ID,
        name: wsRecord?.name ?? "默认工作区",
        ...(wsRecord?.path ? { path: wsRecord.path } : {}),
        sandboxDir: ws.sandboxDir,
        isGitRepo,
      };
      return NextResponse.json({ workspace });
    }

    // 0b. Git 状态查询分支
    if (action === "git_status") {
      const isGit = await detectIsGitRepo(ws.sandboxDir);
      if (!isGit) {
        return NextResponse.json({
          isGitRepo: false,
          branch: "",
          changes: [],
        });
      }

      let branch = "main";
      try {
        const { stdout } = await execAsync("git branch --show-current", { cwd: ws.sandboxDir });
        branch = stdout.trim() || "HEAD";
      } catch {
        // 忽略分支获取异常
      }

      const { stdout: statusOut } = await execAsync("git status --porcelain=v1", { cwd: ws.sandboxDir });
      const lines = statusOut.split("\n").filter(Boolean);
      const changes: Array<{
        path: string;
        status: "modified" | "added" | "deleted" | "untracked";
        diff?: string;
      }> = [];

      for (const line of lines) {
        const code = line.slice(0, 2);
        const relPath = line.slice(3).trim();
        let status: "modified" | "added" | "deleted" | "untracked" = "modified";
        if (code.includes("?")) status = "untracked";
        else if (code.includes("A")) status = "added";
        else if (code.includes("D")) status = "deleted";

        // 压缩/二进制文件不取 diff 内容：untracked 的全量 readFile 会把
        // zip 等二进制塞进响应炸前端；tracked 的 git diff 对二进制仅输出
        // "Binary files differ" 一行，无爆炸风险，保留
        let diff: string | undefined;
        let isBinary = false;
        if (isBinaryArtifactPath(relPath)) {
          isBinary = true;
        } else {
          try {
            if (status === "untracked") {
              const abs = path.join(ws.sandboxDir, relPath);
              const stat = await fs.stat(abs).catch(() => null);
              if (stat && stat.size > 512 * 1024) {
                isBinary = true; // 大文件（>512KB）不预览内容
              } else {
                const buf = await fs.readFile(abs).catch(() => Buffer.alloc(0));
                // NUL 字节嗅探：扩展名伪装的二进制同样拦截
                if (buf.subarray(0, 8192).includes(0)) {
                  isBinary = true;
                } else {
                  diff = buf
                    .toString("utf-8")
                    .split("\n")
                    .map((l) => `+${l}`)
                    .join("\n");
                }
              }
            } else {
              const { stdout: diffOut } = await execAsync(`git diff HEAD -- "${relPath}"`, {
                cwd: ws.sandboxDir,
              });
              diff = diffOut || undefined;
            }
          } catch {
            // 忽略单个文件的 diff 获取失败
          }
        }

        changes.push({
          path: relPath,
          status,
          ...(isBinary ? { binary: true } : {}),
          ...(diff !== undefined ? { diff } : {}),
        });
      }

      return NextResponse.json({
        isGitRepo: true,
        branch,
        changes,
      });
    }

    // 1. 若指定了 filePath，读取文件内容
    if (filePath) {
      let relFilePath = filePath;
      // 容错处理：若为绝对路径或携带完整前缀，规范化为相对工作区路径
      if (path.isAbsolute(filePath)) {
        if (filePath.startsWith(ws.sandboxDir)) {
          relFilePath = path.relative(ws.sandboxDir, filePath);
        } else {
          const match = filePath.match(/(screenshots\/[^/\\]+\.(?:png|jpg|jpeg|webp|gif))$/i);
          if (match) {
            relFilePath = match[1];
          }
        }
      }
      const ext = path.extname(relFilePath).toLowerCase();
      const safeFile = await resolveSafeWorkspacePath(ws.sandboxDir, relFilePath);

      // 支持 raw=true 直接输出二进制或原始文件体（如浏览器截图预览、图片展示）
      if (raw) {
        try {
          const stat = await fs.stat(safeFile);
          if (!stat.isFile()) {
            return new Response("Not a file", { status: 400 });
          }
          // 注意：SVG 可携带 <script>，同源内联输出等同 Stored-XSS 通路，刻意不提供
          // image/svg+xml 内联类型——未命中类型一律回落 octet-stream（配合 nosniff 以下载处理）
          const mimeTypes: Record<string, string> = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
            ".pdf": "application/pdf",
            // 视频产物（应用工作台内嵌播放）：惰性媒体类型，无脚本执行面
            ".mp4": "video/mp4",
            ".webm": "video/webm",
            ".mov": "video/quicktime",
          };
          const mime = mimeTypes[ext] || "application/octet-stream";
          // 媒体播放强依赖 Range 请求：浏览器 <video> 先发 bytes=0- 探测，
          // 服务端只回 200 全量且无 Accept-Ranges 时 Safari 拒播（duration=0）。
          // RFC 7233：bytes=-N 为后缀区间（末 N 字节）；start 越界回 416。
          // 多区间头（bytes=0-1,5-9）取整段首个区间正则静默降级为单区间——
          // 浏览器媒体播放器实际只发单区间请求，完整多区间语义不在本端点职责内。
          const rangeHeader = req.headers.get("range");
          const rangeMatch = rangeHeader ? /bytes=(\d*)-(\d*)/.exec(rangeHeader) : null;
          if (rangeHeader && rangeMatch && stat.size > 0) {
            const [, startRaw, endRaw] = rangeMatch;
            let start: number;
            let end: number;
            if (startRaw === "" && endRaw !== "") {
              // 后缀区间 bytes=-N：末 N 字节
              const suffix = Number.parseInt(endRaw, 10);
              if (!Number.isFinite(suffix) || suffix <= 0) {
                return new Response("Invalid range", {
                  status: 416,
                  headers: { "Content-Range": `bytes */${stat.size}` },
                });
              }
              start = Math.max(0, stat.size - suffix);
              end = stat.size - 1;
            } else {
              start = startRaw === "" ? 0 : Number.parseInt(startRaw, 10);
              end = endRaw === "" ? stat.size - 1 : Math.min(Number.parseInt(endRaw, 10), stat.size - 1);
            }
            if (!Number.isFinite(start) || start >= stat.size || start > end) {
              // 起点越界/区间非法：416 + 明确可满足范围（协议要求）
              return new Response("Range not satisfiable", {
                status: 416,
                headers: { "Content-Range": `bytes */${stat.size}` },
              });
            }
            // 流式输出：按 [start, end] 精确读盘，不做整文件内存读
            const fileStream = createReadStream(safeFile, { start, end });
            return new Response(Readable.toWeb(fileStream) as ReadableStream, {
              status: 206,
              headers: {
                "Content-Type": mime,
                "Content-Length": String(end - start + 1),
                "Content-Range": `bytes ${start}-${end}/${stat.size}`,
                "Accept-Ranges": "bytes",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, max-age=60",
              },
            });
          }
          return new Response(Readable.toWeb(createReadStream(safeFile)) as ReadableStream, {
            headers: {
              "Content-Type": mime,
              "Content-Length": String(stat.size),
              "X-Content-Type-Options": "nosniff",
              "Accept-Ranges": "bytes",
              // 会话私有产物：禁止共享缓存语义
              "Cache-Control": "private, max-age=60",
            },
          });
        } catch {
          return new Response("File not found", { status: 404 });
        }
      }

      if (BINARY_EXTENSIONS.has(ext)) {
        return NextResponse.json({
          path: filePath,
          size: 0,
          updatedAt: Date.now(),
          content: "[二进制文件，暂不支持纯文本预览]",
          isBinary: true,
        });
      }

      try {
        const stat = await fs.stat(safeFile);
        if (!stat.isFile()) {
          return NextResponse.json({ error: "目标路径不是普通文件" }, { status: 400 });
        }
        // 文件大小超过 20MB 时避免直接加载到内存（预览 headroom：本地部署下内联配图 deck 的宽裕上限）
        if (stat.size > 20 * 1024 * 1024) {
          return NextResponse.json({
            path: filePath,
            size: stat.size,
            updatedAt: stat.mtimeMs,
            content: `[文件过大 (${Math.round(stat.size / 1024)} KB)，超出工作台在线预览限制 (20MB)]`,
            isBinary: false,
          });
        }
        const content = await fs.readFile(safeFile, "utf-8");
        return NextResponse.json({
          path: filePath,
          size: stat.size,
          updatedAt: stat.mtimeMs,
          content,
        });
      } catch {
        return NextResponse.json({ error: "文件不存在或无法读取" }, { status: 404 });
      }
    }

    // 2. 未指定 filePath，扫描工作区文件树（带条目熔断保护）
    let totalItems = 0;
    async function scan(currentDir: string, depth = 1): Promise<WorkspaceFileItem[]> {
      if (depth > 8 || totalItems >= MAX_SCAN_ITEMS) return [];
      const dirEntries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
      const items: WorkspaceFileItem[] = [];

      for (const entry of dirEntries) {
        if (totalItems >= MAX_SCAN_ITEMS) break;
        if (DEFAULT_WORKSPACE_IGNORE_PATTERNS.has(entry.name)) continue;
        // 以 "." 开头的目录/文件一律过滤（.git/.next 之外的隐藏产物同样
        // 会淹没文件树——如 .esbuild/.cache 变体、.env 系列、点开头的工具缓存）
        if (entry.name.startsWith(".")) continue;
        const full = path.join(currentDir, entry.name);
        const rel = path.relative(ws.sandboxDir, full);

        if (entry.isDirectory()) {
          totalItems++;
          items.push({
            name: entry.name,
            path: rel,
            type: "directory",
            updatedAt: Date.now(),
          });
          const sub = await scan(full, depth + 1);
          items.push(...sub);
        } else if (entry.isFile()) {
          totalItems++;
          const stat = await fs.stat(full).catch(() => null);
          items.push({
            name: entry.name,
            path: rel,
            type: "file",
            size: stat?.size,
            updatedAt: stat?.mtimeMs ?? Date.now(),
          });
        }
      }
      return items;
    }

    const files = await scan(ws.sandboxDir);
    return NextResponse.json({
      appId,
      sessionId,
      sandboxDir: ws.sandboxDir,
      count: files.length,
      truncated: totalItems >= MAX_SCAN_ITEMS,
      files,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "工作区查询失败" },
      { status: 500 }
    );
  }
}

/**
 * POST /api/workspace
 * - multipart/form-data：聊天图片附件上传（落 attachments/，返回引用 URL）
 * - application/json：在工作区沙箱执行轻量终端交互指令（如 git、测试、查看日志）
 */
export async function POST(req: Request) {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    return handleAttachmentUpload(req);
  }
  try {
    const body = await req.json();
    const appId = body.appId || "general";
    const sessionId = body.sessionId || "default";
    const command = String(body.command || "").trim();

    if (!command) {
      return NextResponse.json({ error: "命令不能为空" }, { status: 400 });
    }

    // 安全检查高危破坏指令
    const DANGEROUS = [
      /\brm\s+-[rf]{1,2}\s+(\/|~|\$HOME|\.\.)(\s|$)/i,
      /\bmkfs\b/i,
      /\bshutdown\b/i,
      /\breboot\b/i,
      /\bdd\s+if=/i,
      /\b:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/i,
    ];
    for (const pattern of DANGEROUS) {
      if (pattern.test(command)) {
        return NextResponse.json(
          { error: `安全策略拦截：命令包含潜在的高危破坏性指令 (${command})` },
          { status: 403 }
        );
      }
    }

    let customRootDir: string | undefined;
    if (sessionId && sessionId !== "default") {
      const sessionRecord = await sessionStore.get(sessionId);
      if (sessionRecord?.workspaceId) {
        const wsRecord = await workspaceStore.get(sessionRecord.workspaceId);
        if (wsRecord?.path) {
          customRootDir = wsRecord.path;
        }
      }
    }

    const ws = await resolveWorkspaceContext({ appId, sessionId, customRootDir });
    await fs.mkdir(ws.sandboxDir, { recursive: true });

    const startTime = Date.now();
    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd: ws.sandboxDir,
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      return NextResponse.json({
        success: true,
        command,
        stdout,
        stderr,
        exitCode: 0,
        durationMs: Date.now() - startTime,
      });
    } catch (execErr: unknown) {
      const err = execErr as { stdout?: string; stderr?: string; code?: number; message?: string };
      return NextResponse.json({
        success: false,
        command,
        stdout: err.stdout || "",
        stderr: err.stderr || err.message || "",
        exitCode: typeof err.code === "number" ? err.code : 1,
        durationMs: Date.now() - startTime,
      });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "命令执行失败" },
      { status: 500 }
    );
  }
}


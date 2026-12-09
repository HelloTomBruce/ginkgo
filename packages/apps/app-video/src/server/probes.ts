/**
 * 环境探测单一实现（零网络、秒级）：envCheck（安装期浅探测）与 health
 * （运行期深探测）共用——同一探测逻辑两处消费，文案与判定不漂移。
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { isNodeSupported } from "../cliBridge";

const execFileAsync = promisify(execFile);

/** Node 版本（纯内存）：HyperFrames 渲染栈硬门槛（高于平台 engines） */
export function probeNode(): { ok: boolean; detail: string } {
  return isNodeSupported();
}

/** ffmpeg（快 spawn；缺失仅降级——CLI 会自行下载静态构建） */
export async function probeFfmpeg(timeoutMs = 3_000): Promise<{ ok: boolean; detail: string }> {
  try {
    const r = await execFileAsync("ffmpeg", ["-version"], { timeout: timeoutMs });
    return { ok: true, detail: (r.stdout.split("\n")[0] ?? "").trim() };
  } catch (err: unknown) {
    return {
      ok: false,
      detail:
        err instanceof Error && err.message.includes("ENOENT")
          ? "PATH 中未找到 ffmpeg"
          : err instanceof Error
            ? err.message
            : String(err),
    };
  }
}

/** 渲染浏览器（纯 fs 探测；缺失仅降级——CLI 经 @puppeteer/browsers 自管） */
export function probeBrowser(): { ok: boolean; detail: string } {
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app",
          "/Applications/Chromium.app",
          "/Applications/Microsoft Edge.app",
        ]
      : process.platform === "linux"
        ? [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ]
        : []; // Windows 交由 CLI 自管（@puppeteer/browsers 自动下载）
  const found = candidates.find((p) => existsSync(p));
  return {
    ok: Boolean(found) || process.platform === "win32",
    detail: found
      ? found
      : "未发现本机浏览器，首次渲染将由 CLI 自动下载 Chrome for Testing",
  };
}

import {
  buildEnvCheckReport,
  type EnvCheckItem,
  type EnvCheckReport,
} from "@ginkgolab/app-sdk";
import { probeBrowser, probeFfmpeg, probeNode } from "./server/probes";
import { HYPERFRAMES_FLOOR, HYPERFRAMES_SPEC, REQUIRED_NODE, resolveHyperframesBin } from "./cliBridge";

/**
 * 安装期环境校验（应用侧写探测逻辑，底座负责执行时机与守卫）。
 *
 * 浅探测纪律（安装面板秒级出结果的保证）：总耗时目标 < 2s、**不发起任何
 * 网络请求**——探测实现统一走 server/probes（与运行期 healthCheck 共用，
 * 深探测/慢探测由 healthCheck 补齐），本模块只负责把探测事实映射为矩阵项。
 * hyperframes 已随本应用作为常规 npm 依赖安装：不再探测 npx。
 */

/** ① Node 版本（纯内存，零开销）：HyperFrames 渲染栈硬门槛 */
export function nodeVersionItem(): EnvCheckItem {
  const check = probeNode();
  return {
    id: "node-version",
    title: "Node.js 版本",
    status: check.ok ? "ready" : "missing",
    required: true,
    detail: check.detail,
    remediationGuide: check.ok
      ? undefined
      : `升级 Node.js ≥ ${REQUIRED_NODE.major}.${REQUIRED_NODE.minor}.0（HyperFrames 渲染栈要求，高于平台 engines）`,
  };
}

/** ② hyperframes 依赖就位（纯进程内解析，零 spawn）：CLI 随包安装 */
export function hyperframesDepItem(): EnvCheckItem {
  const bin = resolveHyperframesBin();
  return {
    id: "hyperframes-dep",
    title: "HyperFrames CLI（应用依赖）",
    status: bin ? "ready" : "missing",
    required: true,
    detail: bin ?? "依赖树中未找到 hyperframes",
    remediationGuide: bin
      ? undefined
      : "重新安装本应用（安装过程会一并安装 hyperframes ≥ " + HYPERFRAMES_FLOOR + "）",
  };
}

/** ③ ffmpeg（缺失仅降级——CLI 会自行下载静态构建） */
function ffmpegItem(p: { ok: boolean; detail: string }): EnvCheckItem {
  return {
    id: "ffmpeg",
    title: "ffmpeg（视频编码）",
    status: p.ok ? "ready" : "degraded",
    required: false,
    detail: p.detail,
    remediationGuide: p.ok
      ? undefined
      : "brew install ffmpeg，或允许 HyperFrames CLI 首次渲染时自动下载静态构建",
  };
}

/** ④ 渲染浏览器（缺失仅降级——CLI 经 @puppeteer/browsers 自管） */
function browserItem(p: { ok: boolean; detail: string }): EnvCheckItem {
  return {
    id: "browser",
    title: "渲染浏览器（Chrome/Chromium）",
    status: p.ok ? "ready" : "degraded",
    required: false,
    detail: p.detail,
    remediationGuide: p.ok
      ? undefined
      : "安装 Chrome，或保持网络可用以允许 CLI 自动下载",
  };
}

/**
 * 安装期环境校验入口（AppServerContract.checkEnvironment）。
 * 执行探测（ffmpeg 为唯一异步项 await 之，其余同步），单项失败不影响其余项；总耗时随附 meta.durationMs。
 * 形参缺失是有意的：浅探测不消费宿主上下文（0 参函数对契约签名仍类型兼容）。
 */
export async function checkVideoEnvironment(): Promise<EnvCheckReport> {
  const startedAt = Date.now();
  const ffmpeg = await probeFfmpeg();
  const items: EnvCheckItem[] = [
    nodeVersionItem(),
    hyperframesDepItem(),
    ffmpegItem(ffmpeg),
    browserItem(probeBrowser()),
  ];
  return buildEnvCheckReport(items, { durationMs: Date.now() - startedAt });
}

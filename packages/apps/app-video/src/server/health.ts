import type { AppHealthCheckResult } from "@ginkgolab/app-sdk";
import { probeBrowser, probeFfmpeg, probeNode } from "./probes";
import {
  HYPERFRAMES_FLOOR,
  isVersionAtLeast,
  readHyperframesVersion,
} from "../cliBridge";

/**
 * 运行期健康自检（AppServerContract.healthCheck，深探测）：
 * 探测实现统一走 server/probes + cliBridge（与安装期 checkEnvironment 同源）；
 * hyperframes 版本直接从依赖树 package.json 读取（零 spawn、零网络）；
 * ffmpeg 只降级不阻断（CLI 有静态构建兜底）。
 */
export async function checkVideoHealth(): Promise<AppHealthCheckResult> {
  const missing: string[] = [];
  const remediation: string[] = [];
  const notes: string[] = [];

  // ① Node 硬门槛（渲染栈要求，高于平台 engines）
  const node = probeNode();
  if (!node.ok) {
    missing.push(`cli:node>=22.19`);
    remediation.push(
      `升级 Node.js ≥ 22.19.0（HyperFrames 渲染栈要求；实测 ${node.detail}）`
    );
  }

  // ② CLI 依赖就位 + 版本达标（纯依赖树读取，零 spawn；区分「未安装」与「依赖损坏」）
  const cli = readHyperframesVersion();
  if (!cli.ok) {
    missing.push("cli:hyperframes");
    remediation.push(
      cli.reason === "not-installed"
        ? `依赖树中未找到 hyperframes（≥${HYPERFRAMES_FLOOR}）：请重新安装本应用，或运行健康检查查看修复指引`
        : "hyperframes 依赖损坏（package.json 不可读），请重装应用"
    );
  } else if (!isVersionAtLeast(cli.version, HYPERFRAMES_FLOOR)) {
    missing.push("cli:hyperframes");
    remediation.push(
      `hyperframes ${cli.version} 低于安全下限 ${HYPERFRAMES_FLOOR}，请升级 @ginkgolab/app-video`
    );
  } else {
    notes.push(`HyperFrames CLI ${cli.version} 就绪（依赖直连）`);
  }

  // ③ ffmpeg（缺失降级——CLI 首次渲染会自动下载静态构建）
  const ffmpeg = await probeFfmpeg();
  notes.push(ffmpeg.ok ? ffmpeg.detail : "PATH 中无 ffmpeg：CLI 将在首次渲染时自动下载静态构建（需网络）");

  // ④ 浏览器（缺失降级——CLI 自动下载 Chrome for Testing）
  const browser = probeBrowser();
  notes.push(browser.ok ? `浏览器：${browser.detail}` : "未发现本机浏览器：CLI 将自动下载 Chrome for Testing（需网络）");

  return {
    healthy: missing.length === 0,
    status: missing.length > 0 ? "missing_deps" : "ready",
    missingCapabilities: missing.length > 0 ? missing : undefined,
    remediationGuide: remediation.length > 0 ? remediation.join("；") : undefined,
    message: notes.length > 0 ? notes.join("；") : undefined,
  };
}

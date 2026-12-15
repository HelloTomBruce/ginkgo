import { execFile, spawn, type ChildProcess } from "node:child_process";
import { resolvePackageRoot } from "@ginkgolab/app-sdk/package-resolution";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);

/**
 * HyperFrames CLI 版本契约单点（应用侧唯一事实来源）。
 *
 * 为什么 pin 带下限的 spec 而不是裸 `hyperframes`：npx 缓存可能存在低于
 * 安全下限的旧版本（实测出现过 0.9.87），裸包名会命中旧缓存。`^0.10.17`
 * 保证解析结果 ≥ 0.10.17——该版本起才带有对「接收自他人工程」的防护
 * （与技能侧启动器 plugin-cli.mjs 的 CLI_FLOOR 对齐）。
 */
export const HYPERFRAMES_SPEC = "hyperframes@^0.10.17";
export const HYPERFRAMES_FLOOR = "0.10.17";

// ---------- 依赖图解析（首选路径） ----------

let hyperframesRootCache: string | undefined;

/**
 * 解析 hyperframes/package.json 的绝对路径。
 *
 * 统一走 L0 `@ginkgolab/app-sdk/package-resolution`：Next/Turbopack dev 会把
 * 本模块打进 `.next` chunk，不能依赖 `import.meta.url` 的包相对解析；共享
 * 定位器自带 runtime → 锚定包 → workspace → plugins 的兜底顺序。
 */
function resolveHyperframesPackageJson(): string | undefined {
  return resolvePackageRoot("hyperframes", { from: "@ginkgolab/app-video" })
    ?.packageJson;
}

/**
 * hyperframes 已是本应用的**常规 npm 依赖**（package.json dependencies）——
 * 经 createRequire 从本包出发解析其安装根，得到确定性的 CLI 入口。
 * 依赖路径直连后：零 npx、零 registry 往返、零缓存写入、版本由 lockfile 固定——
 * 一次性消灭 npx 缓存扫描 / ^range 漂移 / ~/.npm 损坏缓存 EPERM 的整类问题。
 * 未随依赖安装时返回 undefined，调用方回落缓存扫描 / npx 兜底。
 */
export function resolveHyperframesRoot(): string | undefined {
  if (hyperframesRootCache && existsSync(hyperframesRootCache)) return hyperframesRootCache;
  try {
    const pkgPath = resolveHyperframesPackageJson();
    if (!pkgPath) return undefined;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      name?: string;
      version?: string;
      bin?: Record<string, string>;
    };
    const binRel = typeof pkg.bin === "object" ? pkg.bin.hyperframes : undefined;
    if (pkg.name !== "hyperframes" || !binRel) return undefined;
    if (!pkg.version || !isVersionAtLeast(pkg.version, HYPERFRAMES_FLOOR)) return undefined;
    hyperframesRootCache = path.dirname(pkgPath);
    return hyperframesRootCache;
  } catch {
    return undefined; // 不在依赖树中（如仅 npx 缓存形态）→ 回落缓存扫描
  }
}

/**
 * 解析 hyperframes 依赖树自带的 vendor GSAP（dist/vendor/npm/gsap@<版本>/dist/gsap.min.js）。
 *
 * 工程动画的确定性供给源：渲染契约禁止网络请求（CDN 不可用），工程必须本地引用
 * GSAP——供给你一份与 CLI 同树、版本锁定的权威拷贝，杜绝模型在文件系统里搜罗
 * 来路不明的 gsap 文件（实测出现过失效占位文件被塞进工程）。找不到返回 undefined。
 */
export function resolveGsapAsset(): string | undefined {
  const root = resolveHyperframesRoot();
  if (!root) return undefined;
  const vendorDir = path.join(root, "dist", "vendor", "npm");
  try {
    const versions = readdirSync(vendorDir)
      .filter((n) => n.startsWith("gsap@"))
      .sort()
      .reverse(); // 字典序对 gsap@3.x 语义足够（同主版本下高版本靠后）
    for (const v of versions) {
      const candidate = path.join(vendorDir, v, "dist", "gsap.min.js");
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 依赖解析出的 CLI 入口绝对路径（依赖就位时），否则 undefined */
export function resolveHyperframesBin(): string | undefined {
  const root = resolveHyperframesRoot();
  if (!root) return undefined;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      bin?: Record<string, string>;
    };
    const binRel = typeof pkg.bin === "object" ? pkg.bin.hyperframes : undefined;
    const bin = binRel ? path.join(root, binRel) : undefined;
    return bin && existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * HyperFrames 渲染栈的 Node 硬门槛（CLI engines：>=22.19.0）。
 * 注意：高于平台 engines（>=22.13）——健康检查与环境校验都必须按本门槛
 * 拦截，而不是按平台 engines。
 */
export const REQUIRED_NODE = { major: 22, minor: 19 } as const;

export interface HyperframesRunResult {
  stdout: string;
  stderr: string;
}

// ---------- CLI 入口解析缓存（性能关键路径） ----------

/**
 * 每次都经 `npx --yes pkg@^range` 有两重开销：
 *   ① range 解析需要 registry 网络往返（实测冷 28.8s / 暖 4.6s）；
 *   ② range 每次可能选中不同版本（漂移）。
 * 因此首次调用解析出精确版本并定位 npx 缓存里的 CLI 入口文件后缓存下来，
 * 后续直接 `node <cli.mjs>` 运行——亚秒级且版本恒定；缓存失效自动回落 npx。
 */
const cliBinCache: { bin?: string; version?: string } = {};

// ---------- 子进程环境（状态目录可写性降级） ----------

const childEnvCache = new Map<string, NodeJS.ProcessEnv>();

function writableProbe(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * CLI 子进程环境：HyperFrames 会在 ~/.local/state 与 ~/.cache 写状态/锁/字体缓存，
 * 个别机器上这些 HOME 侧目录不可写（属主异常或沙箱策略）——探测不可写时把
 * XDG_STATE_HOME / XDG_CACHE_HOME / HYPERFRAMES_RENDER_LOCK_DIR 重定向到存储根
 * 下的可写目录。正常机器返回原 env（零行为变化，全局字体缓存照常复用）。
 *
 * 状态目录按 sessionId 隔离：预览服务的项目记录（port/url）写在状态里，
 * 共享状态会让 A 会话的记录污染 B 会话（实测：B 会话拿到 A 的 #project/plugins）。
 * 字体缓存与渲染锁保持全局（跨会话复用/互斥）。
 */
export function hyperframesChildEnv(sessionId?: string): NodeJS.ProcessEnv {
  const key = sessionId || "shared";
  const hit = childEnvCache.get(key);
  if (hit) return hit;
  const env = { ...process.env };
  const homeState = path.join(os.homedir(), ".local", "state", "hyperframes");
  const homeCache = path.join(os.homedir(), ".cache", "hyperframes");
  if (!writableProbe(homeState) || !writableProbe(homeCache)) {
    const base = process.env.GINKGO_HOME?.trim()
      ? path.join(process.env.GINKGO_HOME.trim(), "data", "hyperframes-home")
      : path.join(process.cwd(), "data", "hyperframes-home");
    if (writableProbe(base)) {
      env.XDG_STATE_HOME = path.join(base, "state", key);
      env.XDG_CACHE_HOME = path.join(base, "cache");
      env.HYPERFRAMES_RENDER_LOCK_DIR = path.join(base, "locks");
    }
    // base 也不可写（极端环境）：保留原 env，让 CLI 自己的报错浮出
  }
  childEnvCache.set(key, env);
  return env;
}

/** 进程组击杀：CLI 会派生 chromium/ffmpeg 等孙进程，只杀直接子进程会留孤儿。
 *  POSIX：spawn 时 detached 使子进程为组长，process.kill(-pid) 组级 SIGKILL；
 *  Windows：无进程组语义，退回 child.kill（孙进程树由 CLI 自管兜底）。
 *  注册表（renderJobs/previewSession）与超时路径统一走本助手，禁止直接 child.kill。 */
export function killProcessTree(child: ChildProcess): boolean {
  if (child.pid && process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return true;
    } catch {
      // 进程组不存在（进程已退出）——退回直接 kill，无害
    }
  }
  return child.kill("SIGKILL");
}

/**
 * 会话结束释放其缓存的子进程环境（onSessionEnd 链路挂接）：
 * 整份 process.env 拷贝按 sessionId 无淘汰缓存，长生命周期服务下随会话数
 * 无界增长（单条数 KB）——会话终止即清，shared 键保留（跨会话复用）。
 */
export function clearSessionEnvCache(sessionId?: string): void {
  if (!sessionId) return;
  childEnvCache.delete(sessionId);
}

/**
 * 解析 CLI 入口：hyperframes 是本应用的常规 npm 依赖——经依赖图
 * （createRequire）定位安装根与 bin，路径确定、版本由 lockfile 固定。
 * 依赖未就位（未安装/版本低于安全下限）时返回 undefined——runHyperframes
 * 据此抛出明确错误，healthCheck 的 remediation 覆盖安装指引。
 */
export function resolveCliBin(): string | undefined {
  if (cliBinCache.bin && existsSync(cliBinCache.bin)) return cliBinCache.bin;
  const bin = resolveHyperframesBin();
  if (bin) {
    cliBinCache.bin = bin;
    return bin;
  }
  return undefined;
}

/**
 * 运行 HyperFrames CLI 子命令（`node <cli.mjs>` 直连依赖图入口，不经过 npx）。
 *
 * cwd 必须是会话沙箱内经收敛的工程目录；timeoutMs 按命令类别设置。
 * 依赖未就位时抛出明确错误（由上层工具/动作转译为失败结果并触发
 * healthCheck remediation 提示），不做静默降级。
 */
export async function runHyperframes(
  args: readonly string[],
  opts: { cwd: string; timeoutMs?: number; sessionId?: string }
): Promise<HyperframesRunResult> {
  const bin = resolveCliBin();
  if (!bin) {
    throw new Error(
      "hyperframes CLI 未就位：依赖树中未找到 hyperframes（≥" +
        HYPERFRAMES_FLOOR +
        "）。请重新安装本应用（安装过程会一并安装 hyperframes 依赖），或运行健康检查查看修复指引。"
    );
  }
  // sessionId 透传：XDG 状态目录按会话隔离（预览 --stop 必须命中发起会话的状态目录）
  const env = hyperframesChildEnv(opts.sessionId);
  return execFileAsync(process.execPath, [bin, ...args], {
    cwd: opts.cwd,
    env,
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

/** 从命令输出中提取 semver 版本号（容错：可能混有 npx 安装日志） */
export function parseVersion(text: string): string | undefined {
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/.exec(text);
  return m?.[1];
}

/** 三段式版本比较（无第三方依赖；semver 规则：release 三段相等时预发布 < 正式发布） */
export function isVersionAtLeast(version: string, floor: string): boolean {
  const parse = (v: string): { core: number[]; pre?: string } => {
    const noBuild = v.split("+")[0];
    const dashIdx = noBuild.indexOf("-");
    const coreOf = (s: string) =>
      s.split(".").map((p) => Number.parseInt(p, 10) || 0);
    if (dashIdx === -1) return { core: coreOf(noBuild) };
    return { core: coreOf(noBuild.slice(0, dashIdx)), pre: noBuild.slice(dashIdx + 1) };
  };
  const [a, b] = [parse(version), parse(floor)];
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i += 1) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  // 0.10.17-beta.1 不因字典序被误判为 ≥ 0.10.17（预发布低于同名正式发布）
  if (a.pre && !b.pre) return false;
  return true;
}

/** 当前 Node 是否满足 HyperFrames 渲染栈硬门槛 */
export function isNodeSupported(
  nodeVersion = process.version
): { ok: boolean; detail: string } {
  const m = /^v(\d+)\.(\d+)\.(\d+)/.exec(nodeVersion);
  if (!m) return { ok: false, detail: `无法解析 Node 版本：${nodeVersion}` };
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const ok =
    major > REQUIRED_NODE.major ||
    (major === REQUIRED_NODE.major && minor >= REQUIRED_NODE.minor);
  return {
    ok,
    detail: `${nodeVersion}（要求 ≥ ${REQUIRED_NODE.major}.${REQUIRED_NODE.minor}.0）`,
  };
}


export async function spawnCliProcess(
  args: readonly string[],
  cwd: string,
  sessionId?: string
): Promise<ChildProcess> {
  const bin = resolveCliBin();
  const env = hyperframesChildEnv(sessionId);
  if (bin) {
    // detached：子进程为进程组长，失败路径可进程组击杀（含 chromium/ffmpeg 孙进程）
    return spawn(process.execPath, [bin, ...args], {
      cwd,
      env,
      detached: process.platform !== "win32",
    });
  }
  // 兜底回落 npx（--yes 拉取 HYPERFRAMES_SPEC range 钉版）。取舍说明：与
  // runHyperframes 的「不做静默降级」相反——本入口服务渲染/预览**长驻进程**，
  // 可用性优先；版本漂移由 range 下限与 healthCheck 版本门槛兜住。
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  console.warn(
    `[app-video] spawnCliProcess: 依赖图解析 CLI 失败，回落 npx（${HYPERFRAMES_SPEC}）`
  );
  return spawn(command, ["--yes", HYPERFRAMES_SPEC, ...args], { cwd, env });
}

// 从 check --json 输出解析 lint error 数（不可解析返回 null；供渲染预检与工具层共用）

export function parseCheckErrorCount(stdout: string): number | null {
  if (!stdout?.trim()) return null;
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const data = JSON.parse(stdout.slice(start, end + 1)) as { lint?: { errorCount?: number } };
    return typeof data.lint?.errorCount === "number" ? data.lint.errorCount : null;
  } catch {
    return null;
  }
}

/** 依赖树读取结果：not-installed = 依赖不存在；unreadable = 目录在但 package.json 损坏/缺版本 */
export type HyperframesVersionResult =
  | { ok: true; version: string }
  | { ok: false; reason: "not-installed" | "unreadable" };

/** 依赖解析出的 hyperframes 版本（区分「未安装」与「依赖损坏」，健康检查按因给指引） */
export function readHyperframesVersion(): HyperframesVersionResult {
  const root = resolveHyperframesRoot();
  if (!root) return { ok: false, reason: "not-installed" };
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      version?: string;
    };
    if (!pkg.version) return { ok: false, reason: "unreadable" };
    return { ok: true, version: pkg.version };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

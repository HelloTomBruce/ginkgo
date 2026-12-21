import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { loadAppsConfig } from "./appConfigServer";
import { getAppRuntimeState, loadAppsState } from "./appStateStore";
import { appPackageDir } from "./pluginTree";
import { isSeededEntry } from "./registry";
import { getPluginsDir } from "@/lib/storagePaths";
import { compareAppVersions } from "./appUpdater";

const execFileAsync = promisify(execFile);

/**
 * 检查更新服务（**只读**——自动化面到此为止，更新动作永远用户发起，
 * docs/app-update-plan.md §4.5）。
 *
 * - `npm view <pkg> version`：走用户 npmrc（私有 registry 天然支持）；
 *   cwd 固定中性目录（npm view 不消费项目依赖树，但固定 cwd 免受
 *   项目级 registry 配置意外干扰）；
 * - registry 源应用才可查（tarball 源显式 packageSpec 更新、种子随 CLI）；
 * - 并发上限 + TTL 缓存：打开应用中心不应变成对 registry 的扇出轰炸；
 * - 离线/私有源鉴权失败降级 error（列表渲染不阻断）。
 */

export interface AppUpdateInfo {
  appId: string;
  packageName: string;
  /** 盘上已安装版本（package.json 事实） */
  currentVersion?: string;
  /** registry 最新版本（查询失败时缺省） */
  latestVersion?: string;
  hasUpdate: boolean;
  /** 跳过原因（种子 / tarball 源 / 无 package） */
  skipped?: string;
  /** 查询失败原因（离线 / 鉴权 / 不存在）——列表渲染不阻断 */
  error?: string;
}

/** TTL 缓存（进程内；5 分钟内重复打开应用中心不再扇出 npm view） */
const CHECK_TTL_MS = 5 * 60_000;
/** 失败（离线/鉴权/异常）结果用短 TTL：瞬时故障不该吃满 5 分钟不再重试 */
const CHECK_ERROR_TTL_MS = 15_000;
/** 缓存容量上限（包名数天然有界，此为防御性兜底——超限按 LRU 近似淘汰最旧） */
const CHECK_CACHE_MAX = 128;
const checkCache = new Map<
  string,
  { at: number; info: AppUpdateInfo; ttl: number }
>();
const NPM_VIEW_TIMEOUT_MS = 20_000;
/** 批量检查并发上限（registry 友好） */
const CHECK_CONCURRENCY = 4;

/** 测试专用：清空 TTL 缓存 */
export function resetUpdateCheckCacheForTesting(): void {
  checkCache.clear();
}

async function readDiskVersion(
  packageName: string
): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(
      path.join(appPackageDir(getPluginsDir(), packageName), "package.json"),
      "utf-8"
    );
    return (JSON.parse(raw) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/** `npm view <pkg> version`（registry latest；失败抛出含分类原因的错误） */
async function npmLatestVersion(packageName: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "npm",
    ["view", packageName, "version", "--json"],
    {
      timeout: NPM_VIEW_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      cwd: os.tmpdir(),
      env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
    }
  );
  const text = String(stdout).trim();
  if (!text) throw new Error("npm view 无输出");
  // --json 输出带引号的字符串字面量
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== "string" || !parsed.trim()) {
    throw new Error(`npm view 输出非版本字符串: ${text.slice(0, 80)}`);
  }
  return parsed.trim();
}

function classifyViewError(err: unknown): string {
  const e = err as { code?: string; stderr?: string; message?: string };
  const detail = `${e.stderr ?? ""}\n${e.message ?? ""}`;
  if (/\bE404\b|Not Found|is not in this registry/i.test(detail)) {
    return "包在 registry 上不存在（可能从未发布该包名）";
  }
  if (/E401|E403|ENEEDAUTH|authentication/i.test(detail)) {
    return "registry 鉴权失败（私有源令牌未配置或已过期）";
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network|timed out/i.test(detail)) {
    return "无法连接 registry（离线或被代理拦截）";
  }
  if (e.code === "ENOENT") {
    return "未找到 npm";
  }
  return detail.trim().split("\n").slice(-1)[0] || String(err);
}

/** 单应用检查更新（只读；TTL 缓存命中时不再查询 registry） */
export async function checkAppUpdate(appId: string): Promise<AppUpdateInfo> {
  const config = await loadAppsConfig();
  const entry = config.apps.find((item) => item.id === appId);
  const currentVersion = entry?.package
    ? await readDiskVersion(entry.package)
    : undefined;

  const base = {
    appId,
    packageName: entry?.package ?? "",
    ...(currentVersion ? { currentVersion } : {}),
  };

  if (!entry?.package) {
    return { ...base, hasUpdate: false, skipped: "应用未声明 package（无法定位更新源）" };
  }
  if (isSeededEntry(entry)) {
    return { ...base, hasUpdate: false, skipped: "种子应用随 CLI 版本升级（首启幂等预装）" };
  }
  // 安装来源在运行态 state（D2 分离）；config 条目残留字段兜底（迁移窗口）
  const { installSource } = await getAppRuntimeState(appId, entry);
  if (installSource === "tarball") {
    return {
      ...base,
      hasUpdate: false,
      skipped: "本地 tarball 安装不支持自动检查——更新请显式提供新包路径",
    };
  }

  // TTL 缓存（键 = 包名；命中后仍以盘上 currentVersion 实时计算 hasUpdate）
  const cached = checkCache.get(entry.package);
  if (cached && Date.now() - cached.at < cached.ttl) {
    const { info } = cached;
    const latestVersion = info.latestVersion;
    return {
      ...base,
      ...(latestVersion ? { latestVersion } : {}),
      hasUpdate: Boolean(
        latestVersion && currentVersion && compareAppVersions(latestVersion, currentVersion) > 0
      ),
      ...(info.error ? { error: info.error } : {}),
      ...(info.skipped ? { skipped: info.skipped } : {}),
    };
  }

  let latestVersion: string | undefined;
  let error: string | undefined;
  try {
    latestVersion = await npmLatestVersion(entry.package);
  } catch (err: unknown) {
    error = classifyViewError(err);
  }

  const info: AppUpdateInfo = {
    ...base,
    ...(latestVersion ? { latestVersion } : {}),
    hasUpdate: Boolean(
      latestVersion && currentVersion && compareAppVersions(latestVersion, currentVersion) > 0
    ),
    ...(error ? { error } : {}),
  };
  // 失败结果短 TTL（瞬时离线可快速重试）；容量上限近似 LRU（超限删最旧键）
  const ttl = error ? CHECK_ERROR_TTL_MS : CHECK_TTL_MS;
  if (checkCache.size >= CHECK_CACHE_MAX) {
    let oldestKey: string | undefined;
    let oldestAt = Infinity;
    for (const [k, v] of checkCache) {
      if (v.at < oldestAt) {
        oldestAt = v.at;
        oldestKey = k;
      }
    }
    if (oldestKey) checkCache.delete(oldestKey);
  }
  checkCache.set(entry.package, { at: Date.now(), info, ttl });
  return info;
}

/** 批量检查（registry 源应用；并发上限，互不阻断） */
export async function checkAllAppUpdates(): Promise<AppUpdateInfo[]> {
  const config = await loadAppsConfig();
  const state = await loadAppsState();
  const targets = config.apps.filter(
    (entry) =>
      entry.package &&
      !isSeededEntry(entry) &&
      // 安装来源在运行态 state（D2 分离）；config 条目残留字段兜底（迁移窗口）
      (state.apps[entry.id]?.installSource ?? entry.installSource) !== "tarball"
  );

  const results: AppUpdateInfo[] = [];
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(CHECK_CONCURRENCY, targets.length) },
    async () => {
      while (cursor < targets.length) {
        const entry = targets[cursor++];
        results.push(await checkAppUpdate(entry.id));
      }
    }
  );
  await Promise.all(workers);

  // 稳定输出顺序（按 config 顺序；未进 targets 的应用补 skipped 条目）
  const byId = new Map(results.map((r) => [r.appId, r]));
  return config.apps.map((entry) => {
    const found = byId.get(entry.id);
    if (found) return found;
    // D2：安装来源在 state（config 残留兜底）
    const installSource = state.apps[entry.id]?.installSource ?? entry.installSource;
    return {
      appId: entry.id,
      packageName: entry.package ?? "",
      hasUpdate: false,
      skipped: entry.package
        ? isSeededEntry(entry)
          ? "种子应用随 CLI 版本升级（首启幂等预装）"
          : installSource === "tarball"
            ? "本地 tarball 安装不支持自动检查——更新请显式提供新包路径"
            : "应用未声明 package（无法定位更新源）"
        : "应用未声明 package（无法定位更新源）",
    };
  });
}

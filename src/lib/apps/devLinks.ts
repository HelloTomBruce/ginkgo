import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getConfigDir } from "@/lib/storagePaths";

/**
 * Dev Link（本地开发链接）运行时状态与配置读取。
 *
 * 设计见 docs/cli-local-dev-plan.md：外仓应用经 `ginkgo dev <dir>`（CLI supervisor）
 * 以构建产物形态接入平台。宿主只在 `GINKGO_DEV_APPS=1` 时读取链接并加载构建后的
 * install 定义；普通 `ginkgo` / `ginkgo start` 完全忽略本地链接。
 *
 * 职责边界：
 * - 本模块只维护「链接了哪些目录、各自解析到哪个入口文件、加载状态」与
 *   devRevision 计算（供浏览器轮询刷新）；
 * - 应用定义的解析/校验/注册在 devAppLoader + bootstrap；
 * - 链接不写 config/apps.json、不进 plugins 树，属于纯运行期覆盖。
 */

export const DEV_APPS_ENV = "GINKGO_DEV_APPS";
export const DEV_APP_PATHS_ENV = "GINKGO_DEV_APP_PATHS";

/** dev 门禁：只有显式 `GINKGO_DEV_APPS=1` 才启用本地链接加载 */
export function isDevAppsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[DEV_APPS_ENV] === "1";
}

/** dev-apps.json 的落盘 schema（CLI `ginkgo link` 写入，宿主只读） */
export interface DevLinksConfigFile {
  version: 1;
  links: Array<{ path: string; addedAt?: string }>;
}

export function devLinksConfigPath(configDir = getConfigDir()): string {
  return path.join(configDir, "dev-apps.json");
}

/**
 * 读取持久链接配置。损坏/形态非法时返回空配置并附原因（不抛错——
 * dev 链接是开发辅助，配置坏了不应让平台起不来）。
 */
export async function readDevLinksConfig(
  configFile: string = devLinksConfigPath()
): Promise<{ links: string[]; warning?: string }> {
  let raw: string;
  try {
    raw = await fs.readFile(configFile, "utf-8");
  } catch {
    return { links: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { links: [], warning: `dev-apps.json 不是合法 JSON：${configFile}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { links: [], warning: `dev-apps.json 形态非法（应为对象）：${configFile}` };
  }
  const links = (parsed as { links?: unknown }).links;
  if (!Array.isArray(links)) {
    return { links: [], warning: `dev-apps.json 缺少 links 数组：${configFile}` };
  }
  const paths: string[] = [];
  const invalid: string[] = [];
  for (const entry of links) {
    if (entry && typeof entry === "object" && typeof (entry as { path?: unknown }).path === "string" && (entry as { path: string }).path.trim()) {
      paths.push((entry as { path: string }).path.trim());
    } else {
      invalid.push(String(entry));
    }
  }
  return {
    links: paths,
    ...(invalid.length > 0
      ? { warning: `dev-apps.json 含非法条目（已忽略）：${invalid.join("、")}` }
      : {}),
  };
}

export type DevLinkSource = "env" | "config" | "none";

export interface ResolvedDevLinkPaths {
  paths: string[];
  source: DevLinkSource;
  /** 配置解析过程中的非致命告警（损坏条目等），供诊断展示 */
  warnings: string[];
}

/**
 * 解析本次进程要加载的链接目录。
 *
 * 优先级（docs/cli-local-dev-plan.md §4.2）：
 * 1. `GINKGO_DEV_APP_PATHS` 显式设置（含空数组）→ 只用临时路径，不读持久配置；
 * 2. 否则读 `<home>/config/dev-apps.json`；
 * 3. 都没有 → 空。
 *
 * 路径统一 realpath 归一化并去重；单个路径失效（不存在等）降级为告警不阻断其余。
 */
export async function resolveDevLinkPaths(
  env: Record<string, string | undefined> = process.env,
  configDir: string = getConfigDir()
): Promise<ResolvedDevLinkPaths> {
  const warnings: string[] = [];
  const rawEnv = env[DEV_APP_PATHS_ENV];
  let rawPaths: string[] | undefined;
  let source: DevLinkSource = "none";

  if (rawEnv !== undefined) {
    source = "env";
    try {
      const parsed: unknown = JSON.parse(rawEnv);
      if (
        !Array.isArray(parsed) ||
        parsed.some((item) => typeof item !== "string")
      ) {
        throw new Error("应为字符串数组");
      }
      rawPaths = parsed as string[];
    } catch (err) {
      warnings.push(
        `${DEV_APP_PATHS_ENV} 解析失败（${err instanceof Error ? err.message : String(err)}），已忽略`
      );
      rawPaths = [];
    }
  } else if (isDevAppsEnabled(env)) {
    const { links, warning } = await readDevLinksConfig(
      devLinksConfigPath(configDir)
    );
    if (warning) warnings.push(warning);
    rawPaths = links;
    source = links.length > 0 ? "config" : "none";
  }

  if (rawPaths === undefined) return { paths: [], source, warnings };

  // realpath 归一化 + 去重；不存在的路径保留原值占位（loader 会给出可读错误，
  // 且 revision 计算需要稳定的排序键）
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const raw of rawPaths) {
    if (!raw.trim()) continue;
    let resolved = raw;
    try {
      resolved = await fs.realpath(raw);
    } catch {
      warnings.push(`链接路径不存在（保留占位，待构建产物出现后重试）：${raw}`);
    }
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    paths.push(resolved);
  }
  return { paths, source, warnings };
}

// ---------- 运行时状态（进程内单例；宿主只在启动 bootstrap 期间写入） ----------

export interface DevLinkRecord {
  /** 链接目录（realpath）——记录主键 */
  appRoot: string;
  /** 加载成功后回填 */
  appId?: string;
  packageName?: string;
  /** 构建后的 server install 入口（绝对路径） */
  entryPath?: string;
  /** manifest.clientEntry 解析出的绝对路径（可缺失） */
  clientEntryPath?: string;
  status: "ready" | "error";
  error?: string;
  /** 是否覆盖了同 id 的已安装（非种子）应用 */
  overrideInstalled?: boolean;
  /** 是否覆盖了同 id 的种子应用（显式 dev-link 即意图；config 种子标记不动） */
  overrideSeeded?: boolean;
}

const devLinkRecords = /* 遵循仓库 globalThis 单例惯例（registry/datasources 同款）：
    Turbopack 下 instrumentation 与各 route bundle 是独立模块图，模块级 Map
    会被复制成多份——bootstrap（instrumentation 图）写入的链接状态在 route
    图里读不到。挂在 globalThis 上让所有图共享同一份。 */
  ((globalThis as unknown as {
    __ginkgo_dev_link_records__?: Map<string, DevLinkRecord>;
  }).__ginkgo_dev_link_records__ ??= new Map<string, DevLinkRecord>());

/** 记录/更新一条链接状态（按 appRoot 去重；bootstrap 启动期调用） */
export function recordDevLink(record: DevLinkRecord): void {
  devLinkRecords.set(record.appRoot, record);
}

/** 按 appId 查链接记录（仅 status=ready 的记录有 appId） */
export function getDevLinkByAppId(appId: string): DevLinkRecord | undefined {
  for (const record of devLinkRecords.values()) {
    if (record.appId === appId) return record;
  }
  return undefined;
}

/** 全部链接记录（含失败）——诊断/列表合并用 */
export function listDevLinks(): DevLinkRecord[] {
  return [...devLinkRecords.values()];
}

/** 测试专用：清空运行时链接状态 */
export function resetDevLinksForTesting(): void {
  devLinkRecords.clear();
}

/**
 * devRevision：所有链接关键产物的稳定指纹（realpath + mtimeMs + size）。
 *
 * 变化语义：任何 server 入口 / clientEntry 重建（内容变化会体现为 mtime/size
 * 变化）都会改变 revision → 浏览器轮询到新值即整页刷新。
 * 返回 null 表示 dev 模式未启用或没有链接（浏览器据此不轮询）。
 */
export async function computeDevRevision(): Promise<string | null> {
  if (!isDevAppsEnabled() || devLinkRecords.size === 0) return null;
  const parts: string[] = [];
  for (const record of [...devLinkRecords.values()].sort((a, b) =>
    a.appRoot.localeCompare(b.appRoot)
  )) {
    const targets = [record.entryPath, record.clientEntryPath].filter(
      (target): target is string => Boolean(target)
    );
    if (targets.length === 0) {
      // 入口解析失败：以目录占位参与指纹——产物落盘后 loader 重跑（进程重启）
      // 前 revision 至少会因占位变化而不同
      parts.push(`${record.appRoot}:missing`);
      continue;
    }
    for (const target of targets) {
      try {
        const stat = await fs.stat(target);
        parts.push(`${target}:${stat.mtimeMs}:${stat.size}`);
      } catch {
        parts.push(`${target}:gone`);
      }
    }
  }
  if (parts.length === 0) return null;
  return createHash("sha1").update(parts.join("\n")).digest("hex").slice(0, 16);
}

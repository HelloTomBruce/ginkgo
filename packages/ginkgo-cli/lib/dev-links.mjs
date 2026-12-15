import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";

/**
 * Dev Link（本地开发链接）CLI 侧助手——纯函数/IO 封装，供 ginkgo.mjs 的
 * dev / link / unlink / links 子命令消费，可被单测覆盖。
 *
 * 职责：dev-apps.json 读写、`ginkgo dev` 参数拆分、链接目录的构建产物目标
 * 解析（server install 入口 + 监听目录）。**不执行应用代码**——manifest 校验
 * 由宿主加载器完成（docs/cli-local-dev-plan.md §4.3 / §5.3）。
 */

export const DEV_LINKS_CONFIG_VERSION = 1;

/**
 * 拆分 `ginkgo dev` 参数：位置参数（不以 `-` 开头）为链接目录，其余原样
 * 传给 start 共享解析器（-p / -H / --home / --env / --no-open / --local）。
 */
export function splitDevCommandArgs(args) {
  const dirs = [];
  const startArgs = [];
  let expectValue = false;
  for (const arg of args) {
    if (expectValue) {
      // 前一个 flag 需要值：无论形态都归 start 参数
      startArgs.push(arg);
      expectValue = false;
      continue;
    }
    if (arg === "-p" || arg === "--port" || arg === "-H" || arg === "--host" || arg === "--home" || arg === "--env" || arg === "--build-cmd") {
      startArgs.push(arg);
      expectValue = true;
      continue;
    }
    if (arg.startsWith("-")) {
      startArgs.push(arg);
      continue;
    }
    dirs.push(arg);
  }
  return { dirs, startArgs };
}

/** 读取 dev-apps.json（损坏返回空 + warning，不抛错） */
export async function readDevLinksConfig(configFile) {
  let raw;
  try {
    raw = await fs.readFile(configFile, "utf-8");
  } catch {
    return { links: [], warning: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { links: [], warning: `dev-apps.json 不是合法 JSON：${configFile}` };
  }
  const links = Array.isArray(parsed?.links) ? parsed.links : null;
  if (!links) {
    return { links: [], warning: `dev-apps.json 缺少 links 数组：${configFile}` };
  }
  const normalized = [];
  const invalid = [];
  for (const entry of links) {
    if (entry && typeof entry.path === "string" && entry.path.trim()) {
      normalized.push({ path: entry.path.trim(), addedAt: entry.addedAt });
    } else {
      invalid.push(JSON.stringify(entry));
    }
  }
  return {
    links: normalized,
    warning: invalid.length > 0 ? `已忽略非法条目：${invalid.join("、")}` : null,
  };
}

async function writeDevLinksConfig(configFile, links) {
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  const payload = {
    version: DEV_LINKS_CONFIG_VERSION,
    links: links.map((entry) => ({
      path: entry.path,
      addedAt: entry.addedAt ?? new Date().toISOString(),
    })),
  };
  await fs.writeFile(configFile, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
}

/** 保存链接（已存在时幂等跳过）；返回最新 links 与是否新增 */
export async function addDevLink(configFile, absPath) {
  const { links, warning } = await readDevLinksConfig(configFile);
  if (links.some((entry) => entry.path === absPath)) {
    return { links, added: false, warning };
  }
  const next = [...links, { path: absPath }];
  await writeDevLinksConfig(configFile, next);
  return { links: next, added: true, warning };
}

/** 移除链接（不存在时幂等）；返回最新 links 与是否移除 */
export async function removeDevLink(configFile, absPath) {
  const { links, warning } = await readDevLinksConfig(configFile);
  const next = links.filter((entry) => entry.path !== absPath);
  if (next.length === links.length) {
    return { links, removed: false, warning };
  }
  await writeDevLinksConfig(configFile, next);
  return { links: next, removed: true, warning };
}

/**
 * 解析链接目录的构建产物目标。
 *
 * 从 package.json 的 `publishConfig.exports` 收集所有出口文件：
 * - server 入口（"." 的 import/default）与其它顶层出口一起参与监听；
 * - 监听目录 = 各出口文件的父目录去重（dist 内的 client-runtime IIFE 天然覆盖）；
 * - publishConfig 缺失时回退 dist/（约定俗成的输出目录）。
 */
export async function resolveDevBuildTargets(appRoot) {
  let pkgJson;
  try {
    pkgJson = JSON.parse(
      await fs.readFile(path.join(appRoot, "package.json"), "utf-8")
    );
  } catch (err) {
    return {
      ok: false,
      error: `读取 package.json 失败：${err?.message ?? err}`,
      entryPaths: [],
      watchDirs: [],
    };
  }
  if (typeof pkgJson.name !== "string" || !pkgJson.name.trim()) {
    return { ok: false, error: "package.json 缺少 name", entryPaths: [], watchDirs: [] };
  }

  const entryPaths = [];
  const publishExports = pkgJson.publishConfig?.exports;
  if (publishExports && typeof publishExports === "object") {
    for (const value of Object.values(publishExports)) {
      const record = typeof value === "object" && value !== null ? value : {};
      const candidate = record.import ?? record.default ?? (typeof value === "string" ? value : null);
      if (typeof candidate !== "string") continue;
      // 所有出口只收 JS 产物（类型/样式出口忽略）
      if (!/\.(?:m?js)$/i.test(candidate)) continue;
      entryPaths.push(path.resolve(appRoot, candidate));
    }
  }
  if (entryPaths.length === 0) {
    // 回退：约定 dist 目录（存在才监听）
    const fallbackDist = path.join(appRoot, "dist");
    if (fssync.existsSync(fallbackDist)) {
      return {
        ok: true,
        packageName: pkgJson.name,
        entryPaths: [],
        watchDirs: [fallbackDist],
        warning: "package.json 缺少 publishConfig.exports，回退监听 dist/（无法在重启前校验入口存在性）",
      };
    }
    return {
      ok: false,
      error:
        "无法确定构建输出：package.json 缺少 publishConfig.exports 且不存在 dist/——请先按接入规范构建应用",
      entryPaths: [],
      watchDirs: [],
    };
  }

  const watchDirs = [...new Set(entryPaths.map((entry) => path.dirname(entry)))];
  return { ok: true, packageName: pkgJson.name, entryPaths, watchDirs };
}

/** 重启前检查：所有 server 入口文件都存在（构建中途产物被删除时跳过重启） */
export function allEntriesExist(entryPaths) {
  if (entryPaths.length === 0) return true;
  return entryPaths.every((entry) => fssync.existsSync(entry));
}

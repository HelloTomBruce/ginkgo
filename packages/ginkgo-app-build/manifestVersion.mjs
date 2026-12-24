import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";

const VERSION_RE = /\bversion\s*:\s*["']([^"']+)["']/;

/**
 * 从产物 manifestMeta.js 源码静态提取 version 字面量（提取失败 → undefined）。
 * 与宿主 pluginTree.parseManifestMetaStatic 同族正则口径——产物是纯数据
 * 字面量（构建管线约定），顶层字段静态提取稳定可靠。
 */
export function parseVersionFromDist(source) {
  const m = VERSION_RE.exec(source);
  return m?.[1];
}

/**
 * 断言 manifest.version 与 package.json version 一致；不一致直接 throw
 * （tsup onSuccess 里抛错即构建失败，与 assertBundledDeps 同模式）。
 *
 * 为什么在构建期硬拦：npm 包版本是唯一事实来源（应用中心展示、client-entry
 * 缓存键、安装/更新握手都以它为准）——manifestMeta 的 version 是构建期
 * 字面量且与 package.json 无同步机制，漂移包发布后会在平台安装/更新握手
 * 被拒（用户侧死锁）。构建期是发布者能行动的最早闸门。
 *
 * @param {{ cwd?: string, distDir?: string }} [options]
 * @returns {Promise<{ manifestVersion: string, pkgVersion: string }>}
 */
export async function assertManifestVersionConsistency(options = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const distDir = path.resolve(cwd, options.distDir ?? "dist");

  let pkgVersion;
  try {
    const pkg = JSON.parse(
      fssync.readFileSync(path.join(cwd, "package.json"), "utf-8")
    );
    pkgVersion = pkg.version;
  } catch {
    throw new Error(
      "[app-build] 版本一致性断言：无法读取 package.json——发布前必须声明 version 并与 manifest 对齐"
    );
  }
  if (typeof pkgVersion !== "string" || !pkgVersion) {
    throw new Error(
      "[app-build] 版本一致性断言：package.json 缺少 version——npm 发布前提，必须与 manifest 对齐"
    );
  }

  let source;
  try {
    source = await fs.readFile(path.join(distDir, "manifestMeta.js"), "utf-8");
  } catch {
    throw new Error(
      `[app-build] 版本一致性断言：未找到 ${options.distDir ?? "dist"}/manifestMeta.js` +
        "——serverInstallBuild 未产出 manifestMeta 产物（入口被裁剪？）"
    );
  }

  const manifestVersion = parseVersionFromDist(source);
  if (manifestVersion !== pkgVersion) {
    throw new Error(
      `[app-build] manifest.version (${manifestVersion ?? "(缺失)"}) 与 package.json version (${pkgVersion}) 不一致——\n` +
        "  应用中心展示、client-entry 缓存键、安装/更新握手都以包版本为准，漂移包会在平台侧被拒绝；\n" +
        "  请同步 src/manifestMeta.ts 的 version 与 package.json 后重新构建（建议发布前跑 ginkgo app validate 预检）。"
    );
  }

  return { manifestVersion, pkgVersion };
}

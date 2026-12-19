#!/usr/bin/env node
// ginkgo link / unlink / links：本地开发链接管理（bin/ginkgo.mjs 拆分）。
import fssync from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  readDevLinksConfig,
  addDevLink,
  removeDevLink,
} from "../dev-links.mjs";
import { positionalArgs } from "./shared.mjs";

export function resolveDevCommandHome(args) {
  let homeDir =
    process.env.GINKGO_HOME ||
    process.env.GINKGO_DATA_DIR ||
    path.join(os.homedir(), ".ginkgo");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home") {
      homeDir = path.resolve(process.cwd(), args[++i]);
    }
  }
  return homeDir;
}

/** link/unlink 共享：拆出位置参数（跳过 --home 的值），剩余为选项 */

export async function handleLink(args) {
  const positional = positionalArgs(args);
  if (positional.length !== 1) {
    console.error("用法: ginkgo link <应用目录> [--home <存储根>]");
    process.exit(1);
  }
  const abs = path.resolve(process.cwd(), positional[0]);
  if (!fssync.existsSync(path.join(abs, "package.json"))) {
    console.error(`\x1b[31m[错误] ${abs} 不是应用目录（缺 package.json）\x1b[0m`);
    process.exit(1);
  }
  let appRoot = abs;
  try {
    appRoot = fssync.realpathSync(abs);
  } catch {
    // realpath 失败沿用 abs
  }
  const homeDir = resolveDevCommandHome(args);
  const configFile = path.join(homeDir, "config", "dev-apps.json");
  const { added, warning } = await addDevLink(configFile, appRoot);
  if (warning) console.warn(`\x1b[33m[link] ${warning}\x1b[0m`);
  if (added) {
    console.log(`\x1b[32m✓ 已保存开发链接: ${appRoot}\x1b[0m`);
    console.log(`\x1b[90m  配置文件: ${configFile}\x1b[0m`);
    console.log(`\x1b[90m  使用 "ginkgo dev"（无参数）即可加载保存的链接\x1b[0m`);
  } else {
    console.log(`[link] 该目录已在保存的开发链接中: ${appRoot}`);
  }
}


export async function handleUnlink(args) {
  const positional = positionalArgs(args);
  if (positional.length !== 1) {
    console.error("用法: ginkgo unlink <应用目录> [--home <存储根>]");
    process.exit(1);
  }
  let target = path.resolve(process.cwd(), positional[0]);
  try {
    target = fssync.realpathSync(target);
  } catch {
    // 目录可能已删除：按原值匹配移除
  }
  const homeDir = resolveDevCommandHome(args);
  const configFile = path.join(homeDir, "config", "dev-apps.json");
  const { removed, warning } = await removeDevLink(configFile, target);
  if (warning) console.warn(`\x1b[33m[unlink] ${warning}\x1b[0m`);
  if (removed) {
    console.log(`\x1b[32m✓ 已移除开发链接: ${target}\x1b[0m`);
    console.log(`\x1b[90m  若同 id 应用仍处于链接覆盖状态，重启平台后回退到已安装版本\x1b[0m`);
  } else {
    console.log(`[unlink] 该目录不在保存的开发链接中: ${target}`);
  }
}


export async function handleLinks(args) {
  const homeDir = resolveDevCommandHome(args);
  const configFile = path.join(homeDir, "config", "dev-apps.json");
  const { links, warning } = await readDevLinksConfig(configFile);
  if (warning) console.warn(`\x1b[33m[links] ${warning}\x1b[0m`);
  console.log(`dev-link 配置: ${configFile}`);
  if (links.length === 0) {
    console.log("（空）——使用 ginkgo link <应用目录> 保存");
    return;
  }
  for (const entry of links) {
    const hasPkg = fssync.existsSync(path.join(entry.path, "package.json"));
    console.log(`  ${entry.path}${hasPkg ? "" : "  (目录缺失 package.json)"}`);
  }
}


export async function savedDevDirs(homeDir) {
  const configFile = path.join(homeDir, "config", "dev-apps.json");
  const { links, warning } = await readDevLinksConfig(configFile);
  if (warning) console.warn(`\x1b[33m[dev] ${warning}\x1b[0m`);
  return links.map((entry) => entry.path);
}


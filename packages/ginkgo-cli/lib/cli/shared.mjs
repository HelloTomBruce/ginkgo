#!/usr/bin/env node
// CLI 共享基建（bin/ginkgo.mjs 拆分——命令模块经此取常量与工具）。
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { spawn } from "node:child_process";
import { readEnvFile } from "../env-file.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(__dirname, "..", "..");
export const RUNTIME_DIR = path.join(PKG_ROOT, "runtime");
export const SERVER_ENTRY = path.join(RUNTIME_DIR, "server.js");
export const SEEDS_DIR = path.join(PKG_ROOT, "seeds");

// 读取 package.json 获取版本（读取失败时诚实显示 unknown，避免硬编码版本号随发版漂移）
let pkgVersion = "unknown";
try {
  const pkgContent = JSON.parse(
    await fs.readFile(path.join(PKG_ROOT, "package.json"), "utf-8")
  );
  pkgVersion = pkgContent.version || pkgVersion;
} catch {
  // 保持默认
}
export { pkgVersion };

export function openBrowser(url) {
  try {
    let child;
    if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else if (process.platform === "win32") {
      // start 是 cmd 内建命令，必须经 cmd /c；"" 是 start 要求的窗口标题占位
      child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.unref();
  } catch {
    // 打不开浏览器不阻断服务启动
  }
}

/** 检测端口在 IPv4 和 IPv6 上是否可用 */

export async function isPortAvailable(port, host) {
  const check = (h) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.once("listening", () => {
        server.close(() => resolve(true));
      });
      server.listen(port, h);
    });

  if (host === "localhost") {
    const v4 = await check("127.0.0.1");
    let v6 = true;
    try {
      v6 = await check("::1");
    } catch {
      // 某些环境不支持 IPv6
    }
    return v4 && v6;
  }
  return check(host);
}

/** 轮询等待服务 HTTP 200 就绪 */

export async function waitForHttpReady(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { method: "GET" });
      if (res.status === 200 || res.status === 404) {
        return true;
      }
    } catch {
      // 尚未连接上，继续重试
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/** 初始化 ~/.ginkgo 存储根与种子文件 */

export async function ensureGinkgoHome(homeDir) {
  const configDir = path.join(homeDir, "config");
  const dataDir = path.join(homeDir, "data");
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });

  if (fssync.existsSync(SEEDS_DIR)) {
    try {
      const seedFiles = await fs.readdir(SEEDS_DIR, { withFileTypes: true });
      for (const entry of seedFiles) {
        // 只拷贝顶层 .json 配置；seeds/apps/（种子应用 tarball）由宿主
        // 种子预装器经 GINKGO_SEEDS_DIR 消费，不落存储根
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const dest = path.join(configDir, entry.name);
        if (!fssync.existsSync(dest)) {
          await fs.copyFile(path.join(SEEDS_DIR, entry.name), dest);
        }
      }
    } catch {
      // 容错：种子目录若为空不阻断
    }
  }
}

/** 环境变量文件路径：--env 参数 > GINKGO_ENV_FILE > <存储根>/.env */

export function resolveEnvFilePath(homeDir, explicitPath) {
  const candidate = explicitPath || process.env.GINKGO_ENV_FILE;
  if (candidate && String(candidate).trim()) {
    return path.resolve(process.cwd(), String(candidate).trim());
  }
  return path.join(homeDir, ".env");
}

/** 加载环境变量文件（失败不阻断启动，只在 stderr 提示） */

export async function loadEnvFileSafe(filePath, { explicit = false } = {}) {
  try {
    const result = await readEnvFile(filePath);
    if (!result.exists && explicit) {
      // 用户显式指定了文件却不存在：静默忽略会让人误以为已生效
      console.warn(`\x1b[33m[环境变量文件] 指定的文件不存在：${filePath}\x1b[0m`);
    }
    for (const warning of result.warnings) {
      console.warn(`\x1b[33m[环境变量文件] ${filePath} ${warning}\x1b[0m`);
    }
    const values = Object.fromEntries(result.values);
    return { loaded: result.exists && result.values.size > 0, count: result.values.size, values };
  } catch (err) {
    console.warn(`\x1b[33m[环境变量文件] 读取 ${filePath} 失败：${err?.message ?? err}\x1b[0m`);
    return { loaded: false, count: 0, values: {} };
  }
}

/**
 * start/dev 共享选项解析：host/port/home/env 文件/auto-open。
 * 返回值直接喂给 launchPlatform；dev 命令在此基础上叠加 dev-link 语义。
 */

export function positionalArgs(args) {
  const positional = [];
  let skipValue = false;
  for (const arg of args) {
    if (skipValue) {
      skipValue = false;
      continue;
    }
    if (arg === "--home") {
      skipValue = true;
      continue;
    }
    if (!arg.startsWith("-")) positional.push(arg);
  }
  return positional;
}


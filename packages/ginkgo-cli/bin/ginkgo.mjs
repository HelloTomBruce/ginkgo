#!/usr/bin/env node
import { fork, spawn } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import os from "node:os";
import { readEnvFile, ENV_FILE_TEMPLATE } from "../lib/env-file.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const RUNTIME_DIR = path.join(PKG_ROOT, "runtime");
const SERVER_ENTRY = path.join(RUNTIME_DIR, "server.js");
const SEEDS_DIR = path.join(PKG_ROOT, "seeds");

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

function printHelp() {
  console.log(`
🌱 Ginkgo 智能体应用平台 CLI (v${pkgVersion})

用法:
  ginkgo [命令] [选项]

默认命令:
  start                  启动平台服务并自动打开浏览器

命令列表:
  start                  启动 Ginkgo 服务
  config                 查看当前存储目录与配置信息
  doctor [--dry-run]     存储体检：占用统计 + 保留策略清理计划（--dry-run 只看不做）
  version, -v, --version 打印版本号
  help, -h, --help       显示帮助信息

选项 (用于 start 命令):
  -p, --port <number>    服务监听端口 (默认: 3006, 环境变量: PORT)
  -H, --host <string>    服务监听地址 (默认: localhost, 环境变量: GINKGO_HOST; 局域网访问用 0.0.0.0)
      --home <path>      指定数据与配置存储根目录 (默认: ~/.ginkgo, 环境变量: GINKGO_HOME)
      --no-open          启动完成后不自动打开浏览器
      --env <path>       指定环境变量文件 (默认: <存储根>/.env, 环境变量: GINKGO_ENV_FILE)

环境变量文件:
  <存储根>/.env 会在启动时自动加载（KEY=VALUE 每行一项，支持 # 注释）。
  同名系统环境变量优先。运行 "ginkgo config" 查看路径与模板。
`);
}

/** 跨平台在默认浏览器中打开指定 URL（spawn 数组参数，避免 URL 拼进 shell 字符串） */
function openBrowser(url) {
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
async function isPortAvailable(port, host) {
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
async function waitForHttpReady(url, timeoutMs = 20000) {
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
async function ensureGinkgoHome(homeDir) {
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
function resolveEnvFilePath(homeDir, explicitPath) {
  const candidate = explicitPath || process.env.GINKGO_ENV_FILE;
  if (candidate && String(candidate).trim()) {
    return path.resolve(process.cwd(), String(candidate).trim());
  }
  return path.join(homeDir, ".env");
}

/** 加载环境变量文件（失败不阻断启动，只在 stderr 提示） */
async function loadEnvFileSafe(filePath, { explicit = false } = {}) {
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

async function handleStart(args) {
  if (!fssync.existsSync(SERVER_ENTRY)) {
    console.error(`\x1b[31m[错误] 未找到 Ginkgo 独立运行时 (${SERVER_ENTRY})\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整，或在仓库内先执行 pnpm build && node scripts/assemble-cli.mjs`);
    process.exit(1);
  }

  // 解析参数。
  // 注意：host 不继承 process.env.HOSTNAME——Docker/部分 CI 会把它设成容器 id 等
  // 非 localhost 值，一旦该名字无法解析为本机地址，端口探测会全部误判为"被占用"。
  // 绑定地址只走显式来源：--host 参数 > GINKGO_HOST 环境变量 > localhost。
  let port = Number(process.env.PORT) || 3006;
  let host = process.env.GINKGO_HOST || "localhost";
  let homeSource = process.env.GINKGO_HOME
    ? "GINKGO_HOME"
    : process.env.GINKGO_DATA_DIR
      ? "GINKGO_DATA_DIR"
      : "默认 ~/.ginkgo";
  let homeDir =
    process.env.GINKGO_HOME ||
    process.env.GINKGO_DATA_DIR ||
    path.join(os.homedir(), ".ginkgo");
  let autoOpen = true;
  let envFileArg = null;
  let localStorage = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-p" || arg === "--port") {
      port = Number(args[++i]);
    } else if (arg === "-H" || arg === "--host") {
      host = args[++i];
    } else if (arg === "--home") {
      homeDir = path.resolve(process.cwd(), args[++i]);
      homeSource = "--home";
    } else if (arg === "--local") {
      // 显式声明"数据就放当前目录"（等价 GINKGO_LOCAL_STORAGE=1）
      localStorage = true;
      homeDir = process.cwd();
      homeSource = "--local";
    } else if (arg === "--no-open") {
      autoOpen = false;
    } else if (arg === "--env") {
      envFileArg = args[++i];
    }
  }

  if (localStorage) process.env.GINKGO_LOCAL_STORAGE = "1";
  console.log(`[storage] 数据根: ${homeDir}（来源: ${homeSource}）`);
  // 旧布局（cwd 有 ./data 或 ./config）自 0.3.0 起不再被隐式采用：只提示，不自动搬家
  if (!localStorage && !process.env.GINKGO_HOME && !process.env.GINKGO_DATA_DIR) {
    const legacy =
      fssync.existsSync(path.join(process.cwd(), "data")) ||
      fssync.existsSync(path.join(process.cwd(), "config"));
    if (legacy) {
      console.warn(
        "[storage] 检测到当前目录有旧布局（./data 或 ./config），但 0.3.0 起默认使用 ~/.ginkgo。" +
          " 如需继续用当前目录，请加 --local（或 GINKGO_LOCAL_STORAGE=1）；" +
          " 如需把旧数据并入新根，运行 ginkgo storage:migrate（先复制、校验后再删源）。"
      );
    }
  }

  // 检测端口（自动递增尝试）
  let portTryCount = 0;
  while (!(await isPortAvailable(port, host)) && portTryCount < 10) {
    console.warn(`\x1b[33m[提示] 端口 ${port} 已被占用，正在尝试端口 ${port + 1}...\x1b[0m`);
    port = port + 1;
    portTryCount++;
  }

  // 递增耗尽后仍不可用：明确报错退出，而不是带着占用的端口去 fork 一个必然
  // EADDRINUSE 崩溃的 server（原始报错对用户没有指向性）。
  if (!(await isPortAvailable(port, host))) {
    console.error(`\x1b[31m[错误] 无法在 ${host}:${port} 启动服务\x1b[0m`);
    console.error(`可能原因:`);
    console.error(`  1. 连续 11 个端口（${port - portTryCount}~${port}）均被占用 —— 用 -p 指定其他端口;`);
    console.error(`  2. 主机名 ${host} 无法解析为本机地址 —— 用 -H 指定，如 -H localhost 或 -H 0.0.0.0;`);
    process.exit(1);
  }

  await ensureGinkgoHome(homeDir);

  console.log(`\x1b[32m🌱 正在启动 Ginkgo 智能体平台...\x1b[0m`);
  console.log(`\x1b[90m   存储主目录: ${homeDir}\x1b[0m`);
  console.log(`\x1b[90m   监听地址:   http://${host}:${port}\x1b[0m`);

  // 环境变量文件：shell 显式设置优先（进程 env 覆盖文件值），文件只补空缺
  const envFilePath = resolveEnvFilePath(homeDir, envFileArg);
  const explicitEnvFile = Boolean(envFileArg || process.env.GINKGO_ENV_FILE);
  const fileEnv = await loadEnvFileSafe(envFilePath, { explicit: explicitEnvFile });
  if (fileEnv.loaded) {
    console.log(`\x1b[90m   环境变量文件: ${envFilePath}（${fileEnv.count} 项）\x1b[0m`);
  }

  const childEnv = {
    ...fileEnv.values,
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: host,
    GINKGO_HOME: homeDir,
    GINKGO_RESOLVED_HOME: homeDir,
  };
  // 种子应用 tarball 目录（单一应用模型 Phase 4）：宿主首启预装器据此幂等安装
  // seeded 应用。**始终显式赋值或删除**——若仅在存在时覆盖，继承来的
  // GINKGO_SEEDS_DIR（shell env / 用户 .env）会漏进来，让预装器信任一个任意
  // 目录里的 tarball 作为"平台种子"。
  const seedsAppsDir = path.join(SEEDS_DIR, "apps");
  if (fssync.existsSync(seedsAppsDir)) {
    childEnv.GINKGO_SEEDS_DIR = seedsAppsDir;
  } else {
    delete childEnv.GINKGO_SEEDS_DIR;
  }

  const child = fork(SERVER_ENTRY, [], {
    cwd: RUNTIME_DIR,
    env: childEnv,
    stdio: "inherit",
  });

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // 忽略
    }
  };

  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  child.on("exit", (code) => {
    process.exit(code ?? 0);
  });

  // 轮询服务就绪
  const displayHost = host === "0.0.0.0" ? "localhost" : host;
  const accessUrl = `http://${displayHost}:${port}`;

  const ready = await waitForHttpReady(accessUrl, 25000);
  if (ready) {
    console.log(`\n\x1b[1m\x1b[36m✨ Ginkgo 平台服务已就绪！\x1b[0m`);
    console.log(`\x1b[1m👉 访问地址: \x1b[4m\x1b[34m${accessUrl}\x1b[0m\n`);
    if (autoOpen) {
      openBrowser(accessUrl);
    }
  }
}

async function handleConfig() {
  const homeDir =
    process.env.GINKGO_HOME ||
    process.env.GINKGO_DATA_DIR ||
    path.join(os.homedir(), ".ginkgo");

  const envFilePath = resolveEnvFilePath(homeDir, null);
  const envFile = await readEnvFile(envFilePath).catch(() => ({
    exists: false,
    values: new Map(),
    warnings: [],
  }));

  console.log(`
🌱 Ginkgo 配置与存储状态:
  - CLI 版本:       v${pkgVersion}
  - 存储根路径:     ${homeDir}
  - 配置文件目录:   ${path.join(homeDir, "config")}
  - 会话数据目录:   ${path.join(homeDir, "data", "sessions")}
  - 插件扩展目录:   ${path.join(homeDir, "plugins")}
  - 环境变量文件:   ${envFilePath} ${envFile.exists ? `（已加载 ${envFile.values.size} 项）` : "（未创建）"}
`);

  if (envFile.exists) {
    if (envFile.values.size > 0) {
      console.log(`已生效的变量（仅显示名称）: ${[...envFile.values.keys()].join(", ")}\n`);
    }
    for (const warning of envFile.warnings) {
      console.warn(`[环境变量文件] ${warning}`);
    }
  } else {
    console.log(`如需长期维护环境变量（如 GINKGO_ALLOW_APP_INSTALL），创建该文件即可：\n`);
    console.log(envFilePath);
    console.log(`\n可复制以下模板：\n`);
    console.log(ENV_FILE_TEMPLATE);
  }
}


/** doctor 子命令的 --home 解析（与 start 同语义） */
function resolveDoctorHome(args) {
  let home = process.env.GINKGO_HOME || process.env.GINKGO_DATA_DIR || path.join(os.homedir(), ".ginkgo");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home") home = path.resolve(process.cwd(), args[++i]);
  }
  return home;
}

/** 存储体检：各目录占用 + 保留策略计划（--dry-run / 默认只报告，不删除） */
async function handleDoctor(args, { homeDir }) {
  const dryRun = !args.includes("--apply");
  const dirSize = async (dir) => {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      let total = 0;
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) total += await dirSize(full);
        else {
          const st = await fs.stat(full).catch(() => null);
          total += st?.size ?? 0;
        }
      }
      return total;
    } catch {
      return 0;
    }
  };
  const fmt = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const stat = async (label, dir) => {
    const size = await dirSize(dir);
    console.log(`  ${label.padEnd(12)} ${fmt(size).padStart(10)}  ${dir}`);
    return size;
  };

  console.log(`[doctor] 存储根: ${homeDir}${dryRun ? "（dry-run：只报告，不删除；加 --apply 执行清理）" : ""}`);
  let total = 0;
  total += await stat("config/", path.join(homeDir, "config"));
  total += await stat("secrets/", path.join(homeDir, "secrets"));
  total += await stat("data/", path.join(homeDir, "data"));
  total += await stat("plugins/", path.join(homeDir, "plugins"));
  console.log(`  ${"合计".padEnd(12)} ${fmt(total).padStart(10)}`);

  // 保留策略计划（读取 config/storage.json，与服务器同一语义）
  const workspacesFile = path.join(homeDir, "data", "workspaces", "items");
  try {
    const files = await fs.readdir(workspacesFile).catch(() => []);
    const records = [];
    for (const f of files.filter((f) => f.endsWith(".json") && !f.startsWith("_"))) {
      try {
        const r = JSON.parse(await fs.readFile(path.join(workspacesFile, f), "utf-8"));
        records.push({ id: r.id ?? f.replace(/\.json$/, ""), name: r.name ?? r.id, path: r.path, updatedAt: r.updatedAt ?? 0 });
      } catch {}
    }
    const storageJson = path.join(homeDir, "config", "storage.json");
    let config = {};
    try {
      config = JSON.parse(await fs.readFile(storageJson, "utf-8"));
    } catch {}
    const ws = config.workspaces ?? {};
    if (!ws.maxAgeDays && !ws.maxCount) {
      console.log("[doctor] 未配置保留策略（config/storage.json）——不做清理。示例：");
      console.log('  { "workspaces": { "maxAgeDays": 90, "maxCount": 200 } }');
    } else {
      const DAY = 86400000;
      const now = Date.now();
      const candidates = records.filter((r) => r.id !== "ws_default" && !r.path);
      const stale = candidates.filter((r) => ws.maxAgeDays && r.updatedAt < now - ws.maxAgeDays * DAY);
      const kept = candidates.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(0, ws.maxCount ?? Infinity));
      const over = candidates.filter((r) => !kept.some((k) => k.id === r.id));
      const ids = new Set([...stale.map((r) => r.id), ...over.map((r) => r.id)].filter(Boolean));
      console.log(`[doctor] 保留策略命中 ${ids.size} 个工作区沙箱（将删除沙箱目录并移除记录）`);
      for (const r of candidates.filter((r) => ids.has(r.id))) {
        console.log(`  - ${r.id}  ${r.name}`);
      }
      if (!dryRun) {
        for (const id of ids) {
          await fs
            .rm(path.join(homeDir, "data", "workspaces", "sandbox", id), { recursive: true, force: true })
            .catch(() => {});
          await fs
            .rm(path.join(homeDir, "data", "workspaces", "items", `${id}.json`), { force: true })
            .catch(() => {});
        }
        console.log(`[doctor] 已清理 ${ids.size} 个（--apply）`);
      }
    }
  } catch (err) {
    console.warn(`[doctor] 工作区扫描异常（已忽略）: ${String(err)}`);
  }
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const first = rawArgs[0];

  if (!first || first === "start") {
    await handleStart(first === "start" ? rawArgs.slice(1) : rawArgs);
  } else if (first === "-v" || first === "--version" || first === "version") {
    console.log(`v${pkgVersion}`);
  } else if (first === "-h" || first === "--help" || first === "help") {
    printHelp();
  } else if (first === "doctor") {
    await handleDoctor(rawArgs.slice(1), { homeDir: resolveDoctorHome(rawArgs.slice(1)) });
  } else if (first === "config") {
    await handleConfig();
  } else {
    // 默认当作启动选项处理（例如用户执行 `ginkgo -p 8080`）
    await handleStart(rawArgs);
  }
}

main().catch((err) => {
  console.error(`\x1b[31m[CLI 运行异常]:\x1b[0m`, err);
  process.exit(1);
});

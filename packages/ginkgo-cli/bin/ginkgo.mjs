#!/usr/bin/env node
import { fork, spawn } from "node:child_process";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import os from "node:os";
import { readEnvFile, ENV_FILE_TEMPLATE } from "../lib/env-file.mjs";
import {
  splitDevCommandArgs,
  readDevLinksConfig,
  addDevLink,
  removeDevLink,
  resolveDevBuildTargets,
  allEntriesExist,
} from "../lib/dev-links.mjs";
import {
  parseCreateArgs,
  normalizeAppId,
  loadPlatformContract,
  resolveTemplateDir,
  validateCreateInput,
  assertTargetDirEmpty,
  buildTokens,
  createApp,
  detectPackageManager,
  nextStepsMessage,
  readReactVersion,
} from "../lib/create-app.mjs";
import {
  loadCapabilityCatalog,
  parseCapabilitiesArgs,
  renderCatalogList,
  renderCatalogEntry,
  suggestCatalogIds,
} from "../lib/capabilities.mjs";
import readline from "node:readline/promises";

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
  create <目录>          创建应用开发脚手架（ginkgo create my-app --yes 全默认值）
      --id <appId>       应用 id（默认：目录名规范化）
      --name <显示名>     应用展示名
      --package <@scope/name> npm 包名（默认 @local/<目录名>，发布前换成你的 scope）
      --description <描述>
      --template <名称>   模板（当前仅 basic）
      --install          创建后立即安装依赖
  capabilities [条目id]  应用能力目录（可注入的能力与可开发的扩展点；--json 输出机读形态）
  app validate <目录>    应用静态预检（manifest 词汇/兼容声明/出口形态/产物存在性；不构建）
  dev [目录...]          以本地开发（dev-link）模式启动：加载外仓应用构建产物并监听变化自动重启
      --build-cmd <cmd>  自动拉起应用构建命令（如 --build-cmd "pnpm dev"；每链接目录一个）
  link <目录>            把应用目录保存为长期开发链接（配合 "ginkgo dev" 使用）
  unlink <目录>          移除保存的开发链接
  links                  列出保存的开发链接
  config                 查看当前存储目录与配置信息
  doctor [--dry-run]     存储体检：占用统计 + 保留策略清理计划（--dry-run 只看不做）
  version, -v, --version 打印版本号
  help, -h, --help       显示帮助信息

选项 (用于 start / dev 命令):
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

/**
 * start/dev 共享选项解析：host/port/home/env 文件/auto-open。
 * 返回值直接喂给 launchPlatform；dev 命令在此基础上叠加 dev-link 语义。
 */
async function resolveStartOptions(args) {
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

  return { port, host, homeDir, autoOpen, envFileArg, fileEnv };
}

/**
 * 启动平台子进程（dev 模式下兼任 supervisor：监听链接应用构建产物，
 * 变化后自动重启平台）。
 *
 * dev 语义：
 * - 注入 GINKGO_DEV_APPS=1 + GINKGO_DEV_APP_PATHS（显式目录时）；
 * - 监听各链接目录的构建输出目录，debounce 后先校验 server 入口存在
 *   （构建中途产物被删时跳过，等构建完成的事件再重启）再重启 child；
 * - NODE_ENV 保持 production（dev 通道由独立门禁控制，不依赖 NODE_ENV）。
 */
async function launchPlatform({ port, host, homeDir, autoOpen, fileEnv, devMode = false, devDirs = [], buildCmd = null }) {
  // dev 可变状态：saved-links 模式下随 dev-apps.json 变化更新（P2-3）
  const savedLinksMode = devMode && devDirs.length === 0;
  let currentDevPaths = [];
  let watchState = { dirs: [], entryPaths: [] };
  const watchers = [];
  let configWatcher = null;
  const buildChildren = [];

  const buildChildEnv = () => {
    const env = {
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
      env.GINKGO_SEEDS_DIR = seedsAppsDir;
    } else {
      delete env.GINKGO_SEEDS_DIR;
    }
    // dev-link 门禁：链接路径显式下发（saved-links 模式也走 env，与宿主的
    // 「env 优先于持久配置」语义一致，重启后新链接立即生效）
    if (devMode) {
      env.GINKGO_DEV_APPS = "1";
      env.GINKGO_DEV_APP_PATHS = JSON.stringify(currentDevPaths);
    }
    return env;
  };

  /** 汇总链接目录的监听目标（构建输出目录 + server 入口文件） */
  const computeWatchState = async (paths) => {
    const state = { dirs: [], entryPaths: [] };
    for (const dir of paths) {
      const targets = await resolveDevBuildTargets(dir);
      if (!targets.ok) {
        console.warn(`\x1b[33m[dev] ${dir}: ${targets.error}\x1b[0m`);
        continue;
      }
      if (targets.warning) console.warn(`\x1b[33m[dev] ${dir}: ${targets.warning}\x1b[0m`);
      state.dirs.push(...targets.watchDirs);
      state.entryPaths.push(...targets.entryPaths);
    }
    return state;
  };

  if (devMode) {
    currentDevPaths = devDirs.length > 0 ? devDirs.slice() : await savedDevDirs(homeDir);
    watchState = await computeWatchState(currentDevPaths);
    if (watchState.dirs.length > 0) {
      console.log(`\x1b[90m   dev-link 监听: ${[...new Set(watchState.dirs)].join(", ")}\x1b[0m`);
    } else {
      console.log(`\x1b[90m   dev-link: 未发现可监听的构建输出目录（产物就绪后重启 ginkgo dev 即可）\x1b[0m`);
    }
    if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
      console.warn(
        `\x1b[33m[dev] 安全提示：dev-link 模式会执行本地应用代码，不建议绑定非 loopback 地址共享使用\x1b[0m`
      );
    }
    // P2-4：--build-cmd 自动拉起应用自身的构建 watcher（每个链接目录一个）
    if (buildCmd) {
      for (const dir of currentDevPaths) {
        console.log(`[dev] 启动构建命令（cwd=${dir}）: ${buildCmd}`);
        const buildChild = spawn(buildCmd, [], {
          shell: true,
          cwd: dir,
          stdio: "inherit",
        });
        buildChildren.push(buildChild);
        buildChild.on("exit", (code, signal) => {
          // 正常收尾（SIGINT/SIGTERM 转发）不告警
          if (shuttingDown || signal) return;
          console.warn(
            `\x1b[33m[dev] 构建命令异常退出（code=${code}）——构建产物将不再更新；请检查命令后重新 ginkgo dev\x1b[0m`
          );
        });
      }
    }
  }

  let child = fork(SERVER_ENTRY, [], {
    cwd: RUNTIME_DIR,
    env: buildChildEnv(),
    stdio: "inherit",
  });

  let shuttingDown = false;
  let restarting = false;

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // 忽略
    }
  };

  process.on("SIGINT", () => {
    shuttingDown = true;
    forwardSignal("SIGINT");
  });
  process.on("SIGTERM", () => {
    shuttingDown = true;
    forwardSignal("SIGTERM");
  });

  child.on("exit", (code) => {
    if (shuttingDown || restarting) return;
    // 非预期崩溃：打印退出码并结束（避免崩溃重启死循环），修复代码后重新 ginkgo dev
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

  if (!devMode) return;

  // ---------- dev supervisor：监听 → 重启 ----------

  const waitChildExit = (target, sig) =>
    new Promise((resolve) => {
      // 必须闭包捕获被重启的旧子进程：外层 child 变量在 fork 新进程后已重绑，
      // 超时兜底若引用外层变量会把刚拉起的新进程 SIGKILL（实测导致 dev 模式退出）
      const killer = setTimeout(() => {
        try {
          target.kill("SIGKILL");
        } catch {
          // 忽略
        }
      }, 3500);
      const onExit = () => {
        clearTimeout(killer);
        resolve();
      };
      target.once("exit", onExit);
      try {
        target.kill(sig);
      } catch {
        // 忽略
      }
    });

  const restartForChange = async (changedPath) => {
    if (restarting || shuttingDown) return;
    // 构建中途产物被删：跳过本轮，等构建完成的事件再重启
    if (!allEntriesExist(watchState.entryPaths)) {
      console.log(`[dev] 检测到变化（${changedPath}）但构建入口暂缺失，等待构建完成...`);
      return;
    }
    restarting = true;
    console.log(`\x1b[36m[dev] 检测到变化（${changedPath}），正在重启平台服务...\x1b[0m`);
    await waitChildExit(child, "SIGTERM");
    child = fork(SERVER_ENTRY, [], {
      cwd: RUNTIME_DIR,
      env: buildChildEnv(),
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      if (shuttingDown || restarting) return;
      process.exit(code ?? 0);
    });
    const up = await waitForHttpReady(accessUrl, 25000);
    restarting = false;
    if (up) {
      console.log(`\x1b[36m[dev] 平台已重启并加载最新链接/产物 ✓\x1b[0m`);
    }
  };

  // debounce：tsup/构建器一次构建会写多个文件，300ms 内的变化合并为一次重启
  let debounceTimer = null;
  const scheduleRestart = (label) => {
    if (restarting || shuttingDown) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void restartForChange(label);
    }, 300);
  };

  const closeWatchers = () => {
    for (const watcher of watchers.splice(0)) {
      try {
        watcher.close();
      } catch {
        // 忽略
      }
    }
  };

  const applyWatchers = () => {
    closeWatchers();
    for (const dir of [...new Set(watchState.dirs)]) {
      try {
        watchers.push(
          fssync.watch(dir, { recursive: true }, (_eventType, filename) => {
            scheduleRestart(filename || dir);
          })
        );
      } catch (err) {
        console.warn(`\x1b[33m[dev] 无法监听 ${dir}：${err?.message ?? err}\x1b[0m`);
      }
    }
    // package.json 是构建入口声明的来源（publishConfig.exports）——修改它（如
    // 修正出口路径）也必须触发重启；对单文件建独立 watcher（不递归监听应用根，
    // 避免把 src/、node_modules 拉进监听面）。
    for (const dir of currentDevPaths) {
      try {
        watchers.push(
          fssync.watch(path.join(dir, "package.json"), () => {
            scheduleRestart(path.join(path.basename(dir), "package.json"));
          })
        );
      } catch {
        // 目录/package.json 缺失：loader 已有可读报错，此处静默
      }
    }
  };
  applyWatchers();

  // P2-3：saved-links 模式监听 dev-apps.json——ginkgo link/unlink 不重启平台即生效
  if (savedLinksMode) {
    const configDir = path.join(homeDir, "config");
    let configTimer = null;
    try {
      configWatcher = fssync.watch(configDir, (_eventType, filename) => {
        if (filename !== "dev-apps.json" || restarting || shuttingDown) return;
        if (configTimer) clearTimeout(configTimer);
        configTimer = setTimeout(async () => {
          configTimer = null;
          const next = await savedDevDirs(homeDir);
          const same =
            next.length === currentDevPaths.length &&
            next.every((p, i) => p === currentDevPaths[i]);
          if (same) return; // 触碰/格式化：链接集合未变，不重启
          currentDevPaths = next;
          watchState = await computeWatchState(currentDevPaths);
          applyWatchers();
          console.log(
            `\x1b[36m[dev] 开发链接已变更（${currentDevPaths.length} 个），正在按新链接重启平台...\x1b[0m`
          );
          void restartForChange("dev-apps.json");
        }, 300);
      });
    } catch {
      // config 目录缺失（理论上有 ensureGinkgoHome 兜底）：忽略
    }
  }

  const cleanupDev = () => {
    closeWatchers();
    if (configWatcher) {
      try {
        configWatcher.close();
      } catch {
        // 忽略
      }
    }
    for (const buildChild of buildChildren) {
      try {
        buildChild.kill("SIGTERM");
      } catch {
        // 忽略
      }
    }
  };
  process.on("SIGINT", cleanupDev);
  process.on("SIGTERM", cleanupDev);
  process.on("exit", cleanupDev);
}

/** dev 模式下读取持久链接目录（无显式目录参数时使用） */
async function savedDevDirs(homeDir) {
  const configFile = path.join(homeDir, "config", "dev-apps.json");
  const { links, warning } = await readDevLinksConfig(configFile);
  if (warning) console.warn(`\x1b[33m[dev] ${warning}\x1b[0m`);
  return links.map((entry) => entry.path);
}

async function handleStart(args) {
  if (!fssync.existsSync(SERVER_ENTRY)) {
    console.error(`\x1b[31m[错误] 未找到 Ginkgo 独立运行时 (${SERVER_ENTRY})\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整，或在仓库内先执行 pnpm build && node scripts/assemble-cli.mjs`);
    process.exit(1);
  }
  const opts = await resolveStartOptions(args);
  await launchPlatform(opts);
}

async function handleDev(args) {
  if (!fssync.existsSync(SERVER_ENTRY)) {
    console.error(`\x1b[31m[错误] 未找到 Ginkgo 独立运行时 (${SERVER_ENTRY})\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整，或在仓库内先执行 pnpm build && node scripts/assemble-cli.mjs`);
    process.exit(1);
  }
  const { dirs, startArgs } = splitDevCommandArgs(args);
  // --build-cmd <命令>：自动拉起应用自身的构建 watcher（每个链接目录一个）
  let buildCmd = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--build-cmd") {
      buildCmd = args[i + 1];
      if (!buildCmd || buildCmd.startsWith("-")) {
        console.error('\x1b[31m[错误] --build-cmd 需要一个命令字符串，如 --build-cmd "pnpm dev"\x1b[0m');
        process.exit(1);
      }
    }
  }
  const devDirs = [];
  for (const dir of dirs) {
    const abs = path.resolve(process.cwd(), dir);
    if (!fssync.existsSync(path.join(abs, "package.json"))) {
      console.error(`\x1b[31m[错误] ${abs} 不是应用目录（缺 package.json）\x1b[0m`);
      process.exit(1);
    }
    devDirs.push(abs);
  }

  console.log(`\x1b[32m🌱 开发模式（dev-link）：外仓应用以构建产物形态接入\x1b[0m`);
  if (devDirs.length > 0) {
    console.log(`\x1b[90m   临时链接: ${devDirs.join(", ")}\x1b[0m`);
  } else {
    console.log(`\x1b[90m   临时链接: 无（将读取保存的开发链接，可用 ginkgo link <目录> 保存）\x1b[0m`);
  }
  console.log(`\x1b[90m   提示: 修改代码后请保持应用自身的构建监听（如 tsup --watch）运行\x1b[0m`);

  const opts = await resolveStartOptions(startArgs);
  await launchPlatform({ ...opts, devMode: true, devDirs, buildCmd });
}

/** dev-link home 解析（link/unlink/links 与 start 同语义） */
function resolveDevCommandHome(args) {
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
function positionalArgs(args) {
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

async function handleLink(args) {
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

async function handleUnlink(args) {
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

async function handleLinks(args) {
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

  // 保留策略计划（批次 E W5d）：清理对象 = 会话沙箱目录（<appId>/<sessionId>，
  // 按 mtime 判龄）；工作区记录只是元数据不动。与服务器同一语义
  // （src/lib/storageRetention.ts planSandboxRetention）。
  try {
    const root = path.join(homeDir, "data", "workspaces");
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
      const dirs = [];
      for (const appId of await fs.readdir(root).catch(() => [])) {
        const appDir = path.join(root, appId);
        for (const sessId of await fs.readdir(appDir).catch(() => [])) {
          const abs = path.join(appDir, sessId);
          const st = await fs.stat(abs).catch(() => null);
          if (st?.isDirectory()) dirs.push({ rel: `${appId}/${sessId}`, abs, mtimeMs: st.mtimeMs });
        }
      }
      const flagged = new Map();
      if (ws.maxAgeDays > 0) {
        const cutoff = now - ws.maxAgeDays * DAY;
        for (const d of dirs) {
          if (d.mtimeMs < cutoff) flagged.set(d.rel, d);
        }
      }
      if (ws.maxCount > 0) {
        const kept = dirs.slice().sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, ws.maxCount).map((d) => d.rel);
        for (const d of dirs) if (!kept.includes(d.rel)) flagged.set(d.rel, d);
      }
      console.log(`[doctor] 保留策略命中 ${flagged.size}/${dirs.length} 个会话沙箱目录`);
      for (const [rel] of flagged) console.log(`  - ${rel}`);
      if (!dryRun && flagged.size > 0) {
        for (const [rel] of flagged) {
          await fs.rm(path.join(root, rel), { recursive: true, force: true }).catch(() => {});
        }
        console.log(`[doctor] 已清理 ${flagged.size} 个（--apply）`);
      }
    }
  } catch (err) {
    console.warn(`[doctor] 工作区扫描异常（已忽略）: ${String(err)}`);
  }
}

/**
 * ginkgo create：应用脚手架初始化（docs/cli-create-app-plan.md §3）。
 * 纯逻辑在 lib/create-app.mjs；本函数只负责交互收集与输出。
 */
async function handleCreate(args) {
  const parsed = parseCreateArgs(args);
  if (parsed.error) {
    console.error(`\x1b[31m[错误] ${parsed.error}\x1b[0m`);
    process.exit(1);
  }
  const { options } = parsed;
  const targetDir = path.resolve(process.cwd(), parsed.dir);

  const templateDir = await resolveTemplateDir(PKG_ROOT, options.template);
  if (!templateDir) {
    console.error(`\x1b[31m[错误] 未找到应用模板（templates/app）\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整；仓库内开发请先执行 pnpm cli:assemble 同步模板`);
    process.exit(1);
  }

  const contract = await loadPlatformContract(PKG_ROOT);
  if (contract.warning) {
    console.warn(`\x1b[33m[create] ${contract.warning}\x1b[0m`);
  }

  // 默认值（--yes 或全默认值回车即完成）
  const dirBase =
    parsed.dir === "." ? path.basename(process.cwd()) : path.basename(targetDir);
  const appIdDefault = normalizeAppId(dirBase);
  const answers = {
    appId: options.id ?? appIdDefault,
    appName: options.name ?? dirBase,
    packageName: options.packageName ?? `@local/${appIdDefault}`,
    description:
      options.description ?? `基于 ginkgo create 创建的 Ginkgo 应用`,
  };

  // 交互式收集（TTY 且未 --yes 时逐项询问；CI/脚本场景 --yes 全默认值）
  if (!options.yes && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const ask = async (label, current) => {
        const input = (await rl.question(`${label}（${current}）: `)).trim();
        return input || current;
      };
      answers.appId = await ask("应用 id", answers.appId);
      answers.appName = await ask("显示名", answers.appName);
      answers.packageName = await ask("npm 包名（@scope/name）", answers.packageName);
      answers.description = await ask("描述", answers.description);
    } finally {
      rl.close();
    }
  }

  const errors = validateCreateInput({
    appId: answers.appId,
    packageName: answers.packageName,
    template: options.template,
    name: answers.appName,
    description: answers.description,
  });
  if (errors.length > 0) {
    for (const error of errors) console.error(`\x1b[31m[错误] ${error}\x1b[0m`);
    process.exit(1);
  }

  try {
    await assertTargetDirEmpty(targetDir);
  } catch (err) {
    console.error(`\x1b[31m[错误] ${err?.message ?? err}\x1b[0m`);
    process.exit(1);
  }

  const tokens = buildTokens({
    appId: answers.appId,
    appName: answers.appName,
    packageName: answers.packageName,
    description: answers.description,
    cliVersion: pkgVersion,
    contract,
    reactVersion: await readReactVersion(PKG_ROOT),
  });
  let result;
  try {
    result = await createApp({ targetDir, templateDir, tokens });
  } catch (err) {
    console.error(`\x1b[31m[错误] 应用创建失败：${err?.message ?? err}\x1b[0m`);
    process.exit(1);
  }

  console.log(`\x1b[32m✓ 应用已创建：${targetDir}\x1b[0m`);
  console.log(`\x1b[90m  模板: ${options.template} · ${result.written.length} 个文件 · 契约 ${contract.platformRange} / clientAbi ${contract.clientAbi}（${contract.source}）\x1b[0m`);
  if (result.leftovers.length > 0) {
    // 模板出现 token 表之外的占位符 = 模板漂移（守卫测试应早已拦截），大声告警
    console.warn(
      `\x1b[33m[create] 模板含未替换的占位符：${result.leftovers.join(", ")}——请升级 CLI 或上报模板漂移\x1b[0m`
    );
  }

  const packageManager = detectPackageManager();
  if (options.install) {
    console.log(`[create] 安装依赖（${packageManager} install，cwd=${targetDir}）…`);
    const installChild = spawn(packageManager, ["install"], {
      cwd: targetDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    const code = await new Promise((resolve) => {
      installChild.on("exit", (c) => resolve(c ?? 1));
      installChild.on("error", () => resolve(1));
    });
    if (code !== 0) {
      console.warn(`\x1b[33m[create] 依赖安装失败（exit ${code}）——请手动执行 ${packageManager} install\x1b[0m`);
    }
  }

  // CONTRACT.md：能力契约速查（由 CAPABILITY_CATALOG 渲染 + 模板已用接缝标注）
  try {
    const { renderContractDoc, loadContractCatalog } = await import("../lib/contract-doc.mjs");
    const contractCatalog = await loadContractCatalog(PKG_ROOT);
    await fs.writeFile(
      path.join(targetDir, "CONTRACT.md"),
      renderContractDoc({
        catalog: contractCatalog,
        cliVersion: pkgVersion,
        platformRange: contract.platformRange,
        clientAbi: contract.clientAbi,
      }) + "\n",
      "utf-8"
    );
  } catch (err) {
    console.warn(
      `\x1b[33m[create] CONTRACT.md 生成失败（不影响工程）: ${err?.message ?? err}\x1b[0m`
    );
  }

  console.log(nextStepsMessage({ targetDir, packageName: answers.packageName, packageManager }));
}

/**
 * ginkgo capabilities：能力目录自省（docs/cli-create-app-plan.md §4.3 投影一）。
 * 数据源 = 运行时解析到的 app-sdk CAPABILITY_CATALOG（版本与平台一致）。
 */
async function handleCapabilities(args) {
  const parsed = parseCapabilitiesArgs(args);
  if (parsed.error) {
    console.error(`\x1b[31m[错误] ${parsed.error}\x1b[0m`);
    process.exit(1);
  }
  const { catalog, warning } = await loadCapabilityCatalog(PKG_ROOT);
  if (!catalog) {
    console.error(`\x1b[31m[错误] ${warning}\x1b[0m`);
    process.exit(1);
  }
  if (parsed.json) {
    if (parsed.id !== undefined) {
      const entry = catalog.find((item) => item.id === parsed.id);
      if (!entry) {
        console.error(`\x1b[31m[错误] 未知条目：${parsed.id}\x1b[0m`);
        const suggestions = suggestCatalogIds(catalog, parsed.id);
        if (suggestions.length > 0) {
          console.error(`相近候选：${suggestions.join(", ")}`);
        }
        process.exit(1);
      }
      console.log(JSON.stringify(entry, null, 2));
    } else {
      console.log(JSON.stringify(catalog, null, 2));
    }
    return;
  }
  if (parsed.id !== undefined) {
    const entry = catalog.find((item) => item.id === parsed.id);
    if (!entry) {
      console.error(`\x1b[31m[错误] 未知条目：${parsed.id}\x1b[0m`);
      const suggestions = suggestCatalogIds(catalog, parsed.id);
      if (suggestions.length > 0) {
        console.error(`相近候选：${suggestions.join(", ")}`);
      }
      process.exit(1);
    }
    console.log(renderCatalogEntry(entry));
    return;
  }
  console.log(renderCatalogList(catalog));
}

/**
 * ginkgo app validate：应用静态预检（docs/cli-create-app-plan.md §4.4）。
 * 只读 package.json + src/manifestMeta.ts，不构建、不执行应用代码。
 */
async function handleApp(args) {
  const [subcommand, ...rest] = args;
  if (subcommand !== "validate") {
    console.error("用法: ginkgo app validate <应用目录>");
    console.error("当前仅支持 validate 子命令（静态预检：manifest 词汇/兼容声明/出口形态/产物存在性）");
    process.exit(1);
  }
  const positional = positionalArgs(rest);
  if (positional.length !== 1) {
    console.error("用法: ginkgo app validate <应用目录>");
    process.exit(1);
  }
  const { validateApp, formatViolations, loadPlatformContractForValidate } =
    await import("../lib/validate-app.mjs");
  const target = path.resolve(process.cwd(), positional[0]);
  if (!fssync.existsSync(path.join(target, "package.json"))) {
    console.error(`\x1b[31m[错误] ${target} 不是应用目录（缺 package.json）\x1b[0m`);
    process.exit(1);
  }
  const { contract, source } = await loadPlatformContractForValidate(PKG_ROOT);
  if (source === "fallback") {
    console.warn(
      `\x1b[33m[validate] 未能从当前平台解析契约常量，已回退静态值判定兼容声明——结果可能不准，请确认 CLI 安装完整\x1b[0m`
    );
  }
  const violations = await validateApp(target, contract);
  console.log(formatViolations(violations, target));
  process.exit(violations.length === 0 ? 0 : 1);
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
  } else if (first === "dev") {
    await handleDev(rawArgs.slice(1));
  } else if (first === "create") {
    await handleCreate(rawArgs.slice(1));
  } else if (first === "capabilities") {
    await handleCapabilities(rawArgs.slice(1));
  } else if (first === "app") {
    await handleApp(rawArgs.slice(1));
  } else if (first === "link") {
    await handleLink(rawArgs.slice(1));
  } else if (first === "unlink") {
    await handleUnlink(rawArgs.slice(1));
  } else if (first === "links") {
    await handleLinks(rawArgs.slice(1));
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

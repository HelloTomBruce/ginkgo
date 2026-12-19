#!/usr/bin/env node
// ginkgo start / ginkgo dev：平台启动编排（bin/ginkgo.mjs 拆分）。
import { fork, spawn } from "node:child_process";
import fssync from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  splitDevCommandArgs,
  resolveDevBuildTargets,
  allEntriesExist,
} from "../dev-links.mjs";
import {
  RUNTIME_DIR,
  SERVER_ENTRY,
  SEEDS_DIR,
  openBrowser,
  isPortAvailable,
  waitForHttpReady,
  ensureGinkgoHome,
  resolveEnvFilePath,
  loadEnvFileSafe,
} from "./shared.mjs";

export async function resolveStartOptions(args) {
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

export async function launchPlatform({ port, host, homeDir, autoOpen, fileEnv, devMode = false, devDirs = [], buildCmd = null }) {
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

export async function handleStart(args) {
  if (!fssync.existsSync(SERVER_ENTRY)) {
    console.error(`\x1b[31m[错误] 未找到 Ginkgo 独立运行时 (${SERVER_ENTRY})\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整，或在仓库内先执行 pnpm build && node scripts/assemble-cli.mjs`);
    process.exit(1);
  }
  const opts = await resolveStartOptions(args);
  await launchPlatform(opts);
}


export async function handleDev(args) {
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

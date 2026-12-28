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
import { savedDevDirs } from "./links.mjs";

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
  // 缺省序与宿主 storagePaths.resolveGinkgoHomeDir 规范一致（含
  // GINKGO_LOCAL_STORAGE=cwd——此前只有 --local flag 认它，env 形态下
  // start/stop 各自解析会失配）
  let homeDir =
    process.env.GINKGO_HOME ||
    process.env.GINKGO_DATA_DIR ||
    (process.env.GINKGO_LOCAL_STORAGE === "1" ? process.cwd() : null) ||
    path.join(os.homedir(), ".ginkgo");
  let autoOpen = true;
  let envFileArg = null;
  let localStorage = false;
  let daemon = false;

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
    } else if (arg === "--daemon") {
      // 后台运行：写 PID 文件（<存储根>/ginkgo.pid），`ginkgo stop` 关闭
      daemon = true;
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

  return { port, host, homeDir, autoOpen, envFileArg, fileEnv, daemon };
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

/**
 * 组装 server 子进程环境（launchPlatform 与 launchDaemon 共用——两处必须
 * 同构，否则前台/后台行为漂移）。种子目录与 dev-link 门禁的显式赋值/删除
 * 语义见各注释。
 */
export function buildServerChildEnv({ fileEnv, port, host, homeDir, devMode = false, currentDevPaths = [] }) {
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
}

// ---------- 后台运行（ginkgo start --daemon / ginkgo stop） ----------

const DAEMON_PID_FILE = "ginkgo.pid";
const DAEMON_LOG_FILE = "ginkgo-daemon.log";

function pidFilePath(homeDir) {
  return path.join(homeDir, DAEMON_PID_FILE);
}

function readPidFile(homeDir) {
  try {
    const parsed = JSON.parse(fssync.readFileSync(pidFilePath(homeDir), "utf-8"));
    const pid = Number(parsed.pid);
    // 畸形防护：NaN/0 会让 kill(pid, 0) 归零到进程组 0（误探活整组进程）
    if (!Number.isFinite(pid) || pid <= 0) return null;
    return {
      pid,
      port: Number(parsed.port),
      host: typeof parsed.host === "string" ? parsed.host : "localhost",
    };
  } catch {
    return null;
  }
}

/** 进程探活（kill(pid, 0)：无副作用，仅权限/存在性检查） */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH = 进程不存在（真死）；EPERM = 活但无权限（不得当死处理）
    return err?.code !== "ESRCH";
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 后台启动：detached spawn server 子进程（脱离终端进程组，CLI 退出后独立
 * 存活），输出重定向到 <存储根>/ginkgo-daemon.log（追加），PID 写
 * <存储根>/ginkgo.pid，就绪探测通过后 CLI 即退出。
 *
 * dev 监听 / --build-cmd 需要前台 supervisor 语义，明确不支持后台化。
 * PID 复用的残余风险（旧 PID 被无关新进程占用）：stop 侧以「进程活 + 端口
 * 健康探测」双重确认后再杀，误杀概率可忽略。
 */
export async function launchDaemon({ port, host, homeDir, autoOpen, fileEnv }) {
  const existing = readPidFile(homeDir);
  if (existing && isAlive(existing.pid)) {
    // 占用判定与 stop 同款双重确认：进程活 + 端口有响应才是真「在运行」；
    // 端口无响应 = 陈旧记录（PID 复用/上次启动失败残留）→ 清理后正常启动
    const probeHost = existing.host === "0.0.0.0" ? "localhost" : existing.host;
    const httpAlive = await fetch(`http://${probeHost}:${existing.port}/`, {
      signal: AbortSignal.timeout(2000),
    })
      .then(() => true)
      .catch(() => false);
    if (httpAlive) {
      console.log(`\x1b[33m服务已在后台运行（PID ${existing.pid}，端口 ${existing.port}）。关闭：ginkgo stop\x1b[0m`);
      return;
    }
    console.log(`\x1b[33mPID 文件指向的进程存活但端口 ${existing.port} 无服务响应（陈旧记录），重新启动...\x1b[0m`);
  }
  if (existing) {
    fssync.rmSync(pidFilePath(homeDir), { force: true }); // 陈旧 PID 文件
  }
  await ensureGinkgoHome(homeDir);

  const logPath = path.join(homeDir, DAEMON_LOG_FILE);
  const logFd = fssync.openSync(logPath, "a");
  // 用 spawn 而非 fork：fork 的 IPC 通道会把父进程事件循环挂住
  // （unref 不够，实测 CLI 不退出）——server 无需 IPC，spawn + detached
  // + unref 后父进程探测完就绪即退出。
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: RUNTIME_DIR,
    env: buildServerChildEnv({ fileEnv, port, host, homeDir }),
    stdio: ["ignore", logFd, logFd, "ignore"],
    detached: true,
  });
  child.unref();
  // flag "wx"：并发 start --daemon 的竞态保护——第二个写入者立即失败退出，
  // 不覆盖第一个服务的 PID（否则 stop 会丢失真实 PID；其自身子进程随后被
  // 端口占用冲突自然终结）
  try {
    fssync.writeFileSync(
      pidFilePath(homeDir),
      JSON.stringify({ pid: child.pid, port, host, startedAt: new Date().toISOString() }, null, 2),
      { flag: "wx" }
    );
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // 忽略
    }
    console.error(`\x1b[33m服务正在启动中（PID 文件已存在）。稍后可用 ginkgo stop 关闭。\x1b[0m`);
    process.exit(1);
  }

  const displayHost = host === "0.0.0.0" ? "localhost" : host;
  const accessUrl = `http://${displayHost}:${port}`;
  const ready = await waitForHttpReady(accessUrl, 25000);
  if (!ready) {
    try {
      child.kill("SIGKILL");
    } catch {
      // 忽略
    }
    fssync.rmSync(pidFilePath(homeDir), { force: true });
    console.error(`\x1b[31m[daemon] 后台启动失败（25s 内未就绪），日志: ${logPath}\x1b[0m`);
    process.exit(1);
  }
  console.log(`\x1b[1m\x1b[36m✨ Ginkgo 平台已在后台启动！\x1b[0m`);
  console.log(`\x1b[1m👉 访问地址: \x1b[4m\x1b[34m${accessUrl}\x1b[0m`);
  console.log(`   日志: ${logPath}`);
  console.log(`   关闭: \x1b[4mginkgo stop\x1b[0m\n`);
  if (autoOpen) {
    openBrowser(accessUrl);
  }
  fssync.closeSync(logFd); // 子进程持有自身句柄；父进程句柄即刻回收
}

/**
 * 优雅关闭后台服务：SIGTERM（server 有信号处理，正常收尾）→ 轮询 8s →
 * 仍活 SIGKILL → 清理 PID 文件。
 */
export async function handleStop(args) {
  // 存储根解析与 start/宿主规范序完全一致（resolveGinkgoHomeDir 同序）：
  // 显式 --home > GINKGO_HOME > GINKGO_DATA_DIR > --local/GINKGO_LOCAL_STORAGE
  // （→ cwd）> ~/.ginkgo——任一组合失配都会让 stop 找不到 start 写的 PID 文件
  let homeDir = null;
  let localStorage = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home") homeDir = path.resolve(process.cwd(), args[++i]);
    if (args[i] === "--local") localStorage = true;
  }
  if (!homeDir) homeDir = process.env.GINKGO_HOME || null;
  if (!homeDir) homeDir = process.env.GINKGO_DATA_DIR || null;
  if (!homeDir && (localStorage || process.env.GINKGO_LOCAL_STORAGE === "1")) {
    homeDir = process.cwd();
  }
  if (!homeDir) homeDir = path.join(os.homedir(), ".ginkgo");

  const existing = readPidFile(homeDir);
  if (!existing) {
    console.log(
      fssync.existsSync(pidFilePath(homeDir))
        ? `PID 文件存在但无法读取（内容损坏）：${pidFilePath(homeDir)}。按无服务处理（可删除该文件后重试）。`
        : `未找到后台服务（${pidFilePath(homeDir)} 不存在）。前台运行的服务直接在终端 Ctrl+C 关闭。`
    );
    return;
  }
  if (!isAlive(existing.pid)) {
    // 并发保护：若文件已被并发 start 换入新 PID，不得误删新服务的记录
    if (readPidFile(homeDir)?.pid === existing.pid) {
      fssync.rmSync(pidFilePath(homeDir), { force: true });
    }
    console.log(`服务已不在运行（清理陈旧 PID 文件）。`);
    return;
  }
  // 双重确认（PID 复用防护）：进程活但端口已非本服务（HTTP 不通）→ 视为
  // 陈旧记录，只清文件不杀进程（杀错无关进程是不可逆伤害）
  const probeHost = existing.host === "0.0.0.0" ? "localhost" : existing.host;
  const httpAlive = await fetch(`http://${probeHost}:${existing.port}/`, {
    signal: AbortSignal.timeout(2000),
  })
    .then(() => true)
    .catch(() => false);
  if (!httpAlive) {
    if (readPidFile(homeDir)?.pid === existing.pid) {
      fssync.rmSync(pidFilePath(homeDir), { force: true });
    }
    console.log(`PID ${existing.pid} 存活但其端口 ${existing.port} 无服务响应（疑似 PID 复用）：仅清理 PID 文件，不终止该进程。`);
    return;
  }

  console.log(`正在关闭后台服务（PID ${existing.pid}，端口 ${existing.port}）...`);
  try {
    process.kill(existing.pid, "SIGTERM");
  } catch {
    // 忽略
  }
  // 清理前重读 PID 文件：并发 start --daemon 可能已写入新服务的 PID——
  // 删掉会让新 daemon 变孤儿（stop 杀的是旧 pid，新服务失去管理入口）
  const pidUnchanged = () => readPidFile(homeDir)?.pid === existing.pid;
  const cleanup = () => {
    if (pidUnchanged()) fssync.rmSync(pidFilePath(homeDir), { force: true });
  };
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (!isAlive(existing.pid)) {
      cleanup();
      console.log(`\x1b[32m✅ 服务已关闭\x1b[0m`);
      return;
    }
    await sleep(250);
  }
  try {
    process.kill(existing.pid, "SIGKILL");
  } catch {
    // 忽略
  }
  cleanup();
  console.log(
    isAlive(existing.pid)
      ? `服务未响应 SIGTERM，SIGKILL 后仍存活（可能权限不足，如跨用户进程）；已清理 PID 文件。`
      : `服务未响应 SIGTERM，已 SIGKILL 强制关闭。`
  );
}

export async function launchPlatform({ port, host, homeDir, autoOpen, fileEnv, devMode = false, devDirs = [], buildCmd = null }) {
  // dev 可变状态：saved-links 模式下随 dev-apps.json 变化更新（P2-3）
  const savedLinksMode = devMode && devDirs.length === 0;
  let currentDevPaths = [];
  let watchState = { dirs: [], entryPaths: [] };
  const watchers = [];
  let configWatcher = null;
  const buildChildren = [];

  const buildChildEnv = () =>
    buildServerChildEnv({ fileEnv, port, host, homeDir, devMode, currentDevPaths });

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

  // dev 模式也写 PID 文件：`ginkgo stop` 是前台 supervisor 的可靠停机通道
  // （stop 双重确认：进程活 + 端口响应；SIGTERM 走本进程处理器优雅收尾）
  if (devMode) {
    try {
      fssync.writeFileSync(
        pidFilePath(homeDir),
        JSON.stringify({ pid: process.pid, port, host, startedAt: new Date().toISOString(), dev: true }, null, 2),
        { flag: "wx" },
      );
    } catch {
      // 并发 dev 的竞态：端口占用冲突会让后启动者自然失败，不覆盖 PID
    }
  }

  let shuttingDown = false;
  let restarting = false;

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // 忽略
    }
  };

  /** 停机收尾：清 PID 文件并退出。supervisor 挂着 fs watcher（dev-link 产物
   * 监听），子进程退出后若不显式 exit，事件循环永不空转 → 终端 Ctrl+C 后
   * 进程假死（实测 dev 实例「Ctrl+C 关不掉」的根因——child exit 处理器在
   * shuttingDown 时直接 return，无人跟随退出）。exitCode 130 = 128+SIGINT 惯例。 */
  const finalizeShutdown = (exitCode) => {
    try {
      fssync.rmSync(pidFilePath(homeDir), { force: true });
    } catch {
      // 忽略
    }
    process.exit(exitCode);
  };

  const shutdown = (sig, force = false) => {
    shuttingDown = true;
    if (force) {
      // 第二次 Ctrl+C / 再信号：优雅路径卡死时的强制逃生门（标准 supervisor
      // 惯例——第一次优雅，第二次强杀）
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略
      }
      for (const c of buildChildren) {
        try {
          c.kill("SIGKILL");
        } catch {
          // 忽略
        }
      }
      finalizeShutdown(130);
    }
    forwardSignal(sig);
    // 跟随子进程退出；3.5s 未退（优雅收尾卡住）→ SIGKILL 兜底再退
    const killer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略
      }
      finalizeShutdown(130);
    }, 3500);
    child.once("exit", () => {
      clearTimeout(killer);
      finalizeShutdown(130);
    });
  };

  process.on("SIGINT", () => {
    // 已在优雅停机中 → 再次信号 = 强制逃生门
    shutdown("SIGINT", shuttingDown);
  });
  process.on("SIGTERM", () => {
    shutdown("SIGTERM", shuttingDown);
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
  if (opts.daemon) {
    await launchDaemon(opts);
    return;
  }
  await launchPlatform(opts);
}


export async function handleDev(args) {
  if (args.includes("--daemon")) {
    console.error(`\x1b[31m[错误] dev 模式需要前台 supervisor（监听构建产物自动重启），不支持 --daemon。\x1b[0m`);
    process.exit(1);
  }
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

#!/usr/bin/env node
// Ginkgo CLI 入口（薄分发器）——命令实现按域拆分在 lib/cli/*。
// 拆分原则：bin 只保留 版本/帮助/config（与分发强耦合的小命令）与 main 路由；
// 启动编排、链接管理、体检、脚手架、能力自省各归其模块。
import path from "node:path";
import os from "node:os";
import { readEnvFile, ENV_FILE_TEMPLATE } from "../lib/env-file.mjs";
import { pkgVersion, resolveEnvFilePath } from "../lib/cli/shared.mjs";
import { handleStart, handleDev, handleStop } from "../lib/cli/start.mjs";
import { handleLink, handleUnlink, handleLinks } from "../lib/cli/links.mjs";
import { resolveDoctorHome, handleDoctor } from "../lib/cli/doctor.mjs";
import { handleCreate } from "../lib/cli/create.mjs";
import { handleCapabilities, handleApp } from "../lib/cli/app-cmds.mjs";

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
  app verify <目录>      双形态 conformance 校验（O8/TASK-130）
      --mode <m>         source（静态契约）/ build（构建+IIFE 求值）/ tarball（安装流+装配断言）/ all（默认）
      --skip-build       build 模式跳过构建直接验已有 dist
      --json             机读输出
  dev [目录...]          以本地开发（dev-link）模式启动：加载外仓应用构建产物并监听变化自动重启
      --build-cmd <cmd>  自动拉起应用构建命令（如 --build-cmd "pnpm dev"；每链接目录一个）
  link <目录>            把应用目录保存为长期开发链接（配合 "ginkgo dev" 使用）
  unlink <目录>          移除保存的开发链接
  links                  列出保存的开发链接
  stop [--home <path>]   关闭后台服务（配合 "ginkgo start --daemon"；默认 SIGTERM 优雅关）
  config                 查看当前存储目录与配置信息
  doctor [--dry-run]     存储体检：占用统计 + 保留策略清理计划（--dry-run 只看不做）
  version, -v, --version 打印版本号
  help, -h, --help       显示帮助信息

选项 (用于 start / dev 命令):
  -p, --port <number>    服务监听端口 (默认: 3006, 环境变量: PORT)
  -H, --host <string>    服务监听地址 (默认: localhost, 环境变量: GINKGO_HOST; 局域网访问用 0.0.0.0)
      --home <path>      指定数据与配置存储根目录 (默认: ~/.ginkgo, 环境变量: GINKGO_HOME)
      --no-open          启动完成后不自动打开浏览器
      --daemon           后台运行（写 PID 文件与日志，ginkgo stop 关闭；dev 模式不支持）
      --env <path>       指定环境变量文件 (默认: <存储根>/.env, 环境变量: GINKGO_ENV_FILE)

环境变量文件:
  <存储根>/.env 会在启动时自动加载（KEY=VALUE 每行一项，支持 # 注释）。
  同名系统环境变量优先。运行 "ginkgo config" 查看路径与模板。
`);
}

/** 跨平台在默认浏览器中打开指定 URL（spawn 数组参数，避免 URL 拼进 shell 字符串） */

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
  } else if (first === "stop") {
    await handleStop(rawArgs.slice(1));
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

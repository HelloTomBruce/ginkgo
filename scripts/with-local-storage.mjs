#!/usr/bin/env node
/**
 * 在"显式本地存储"模式下运行一条命令（仓库内开发 / 生产预览）。
 *
 * 为什么需要它：0.3.0 起存储根不再"看目录内容猜"——默认一律 `~/.ginkgo`，只有显式
 * `GINKGO_LOCAL_STORAGE=1` 才会落在当前目录。仓库内开发要继续用 `./config`、`./data`，
 * 就必须把这件事说清楚，而不是靠 `./data` 恰好存在。
 *
 * 用 node 包一层而不是在 package.json 里写 `GINKGO_LOCAL_STORAGE=1 next dev`：
 * 后者在 Windows cmd 下不成立（没有 shell 前缀赋值），且跨平台引号差异是历史坑。
 *
 * 用法：node scripts/with-local-storage.mjs <command> [args...]
 */
import { spawn } from "node:child_process";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("用法: node scripts/with-local-storage.mjs <command> [args...]");
  process.exit(2);
}

const child = spawn(command, args, {
  stdio: "inherit",
  env: { ...process.env, GINKGO_LOCAL_STORAGE: "1" },
});
const forward = (signal) => child.kill(signal);
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});

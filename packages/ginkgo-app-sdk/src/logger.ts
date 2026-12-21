import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";

/**
 * @ginkgolab/app-sdk · 应用日志实现（子出口 `./logger`，S4）。
 *
 * NDJSON 追加写 `<GINKGO_HOME>/logs/apps/<appId>.log`，自动带 appId/ts/level；
 * 10MB 触发轮转：.log → .1 → .2 → .3 → .4（连同当前文件共 5 份，最旧丢弃）。
 * 刻意**不设权限门**
 * （对比 app.storage）：日志不含用户授权数据、写入量有轮转上界——零摩擦换
 * 文档红线「日志里不得写秘密」。写入串行化（实例内 Promise 链）防交错。
 *
 * 存储根解析同 `./storage`（GINKGO_RESOLVED_HOME → GINKGO_HOME → ~/.ginkgo）。 * GINKGO_RESOLVED_HOME 依赖前提：宿主 instrumentation 启动期先行下发；脱离宿主引导序单独使用本出口时仅回退 GINKGO_HOME/~/.ginkgo（与 GINKGO_DATA_DIR/GINKGO_LOCAL_STORAGE 宿主别名不联动的分叉风险已知）。

 */

const MAX_LOG_BYTES = 10 * 1024 * 1024;
/** 轮转保留份数（.1–.4；加当前 .log 共 5 份） */
const MAX_ROTATED_INDEX = 4;

export type AppLogLevel = "info" | "warn" | "error";

export interface AppLogger {
  info(msg: string, data?: unknown): void;
  warn(msg: string, data?: unknown): void;
  error(msg: string, data?: unknown): void;
}

function resolveLogsRoot(): string {
  for (const env of [process.env.GINKGO_RESOLVED_HOME, process.env.GINKGO_HOME]) {
    const dir = env?.trim();
    if (dir) return path.resolve(dir, "logs", "apps");
  }
  return path.join(os.homedir(), ".ginkgo", "logs", "apps");
}

export function createAppLogger(opts: { appId: string }): AppLogger {
  const appId = opts.appId?.trim() ?? "";
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(appId)) {
    throw new Error(
      `[app-logger] appId 非法: ${JSON.stringify(opts.appId)}（须匹配 ^[a-z0-9][a-z0-9_-]{0,63}$）`
    );
  }
  const file = path.join(resolveLogsRoot(), `${appId}.log`);
  // 实例内串行化：并发 appendFile 交错会破坏 NDJSON 行完整性
  let chain: Promise<void> = Promise.resolve();

  const rotateIfNeeded = async (): Promise<void> => {
    let size = 0;
    try {
      size = (await fsp.stat(file)).size;
    } catch {
      return; // 不存在 → 无需轮转
    }
    if (size < MAX_LOG_BYTES) return;
    // .3 → .4，.2 → .3 … .log → .1；.4 之外的最旧文件被顶掉
    for (let i = MAX_ROTATED_INDEX; i >= 1; i -= 1) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      const to = `${file}.${i}`;
      await fsp.rename(from, to).catch(() => {});
    }
  };

  const append = (level: AppLogLevel, msg: string, data?: unknown): void => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      appId,
      msg,
      ...(data !== undefined ? { data } : {}),
    });
    chain = chain
      .then(async () => {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await rotateIfNeeded();
        await fsp.appendFile(file, line + "\n", "utf-8");
      })
      .catch(() => {
        // 日志失败静默（不反噬业务）；保链不断
      });
  };

  return {
    info: (msg, data) => append("info", msg, data),
    warn: (msg, data) => append("warn", msg, data),
    error: (msg, data) => append("error", msg, data),
  };
}

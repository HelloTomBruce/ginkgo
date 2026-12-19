import fs from "node:fs/promises";
import path from "node:path";
import { ensurePluginsDir } from "./appSpec";

/**
 * 安装/更新事务锁（plugins 树写入的互斥基建，与写入者解耦）。
 *
 * 两层锁语义（历史见 packageManager D4）：
 * - `withInstallLock`：进程内互斥（Promise 链），避免并发安装竞争同一树；
 * - `withPluginsDirLock`：跨进程锁（多副本共享 storage root 时防止并发写
 *   同一目录）。O_EXCL 创建 + 轮询等待 + 陈旧抢占；种子预装器与安装/更新
 *   写同一棵树与同一个 package.json，必须共用同一把锁。
 */

// ========== 进程内安装互斥：避免并发安装竞争同一 plugins 目录 ==========

let installChain: Promise<unknown> = Promise.resolve();

export function withInstallLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = installChain.then(fn, fn);
  installChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// ========== 跨进程安装锁（D4：多副本共享 storage root 的并发防护） ==========

const INSTALL_LOCK_STALE_MS = 120_000;
const INSTALL_LOCK_WAIT_MAX_MS = 180_000;
const INSTALL_LOCK_POLL_MS = 250;

export async function withPluginsDirLock<T>(fn: () => Promise<T>): Promise<T> {
  const pluginsDir = await ensurePluginsDir();
  const lockPath = path.join(pluginsDir, ".install-lock");
  const startedAt = Date.now();

  let handle: fs.FileHandle | undefined;
  for (;;) {
    handle = await fs.open(lockPath, "wx").catch(() => undefined);
    if (handle) break;
    if (Date.now() - startedAt > INSTALL_LOCK_WAIT_MAX_MS) {
      throw new Error("安装锁等待超时（另一安装进程长时间持锁）");
    }
    const stamp = await fs
      .readFile(lockPath, "utf-8")
      .then((s) => Number(s.split(" ")[1] ?? 0))
      .catch(() => 0);
    if (stamp > 0 && Date.now() - stamp > INSTALL_LOCK_STALE_MS) {
      await fs.rm(lockPath, { force: true }).catch(() => {});
      continue;
    }
    await new Promise((r) => setTimeout(r, INSTALL_LOCK_POLL_MS));
  }
  try {
    await handle.write(`${process.pid} ${Date.now()}`);
  } catch {
    /* 写时间戳失败不影响锁语义 */
  }

  try {
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(lockPath, { force: true }).catch(() => {});
  }
}

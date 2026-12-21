import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { AppJsonCollection, AppStorageChannel } from "./contracts/storage";

/**
 * @ginkgolab/app-sdk · 应用私有存储实现（子出口 `./storage`，S2）。
 *
 * Node-only（import node:fs）——与 `./secrets` 同款子出口纪律。存储根解析与 * GINKGO_RESOLVED_HOME 依赖前提：宿主 instrumentation 启动期先行下发；脱离宿主引导序单独使用本出口时仅回退 GINKGO_HOME/~/.ginkgo（与 GINKGO_DATA_DIR/GINKGO_LOCAL_STORAGE 宿主别名不联动的分叉风险已知）。

 * package-resolution 同款顺序：GINKGO_RESOLVED_HOME（宿主 instrumentation 下发）
 * → GINKGO_HOME → ~/.ginkgo。
 */

/** manifest id 同款词汇（路径注入防线） */
const APP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** secrets GROUP_PATTERN 同款词汇（collection 名 → 文件名主干） */
const COLLECTION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function resolveStorageRoot(): string {
  for (const env of [process.env.GINKGO_RESOLVED_HOME, process.env.GINKGO_HOME]) {
    const dir = env?.trim();
    if (dir) return path.resolve(dir);
  }
  return path.join(os.homedir(), ".ginkgo");
}

function assertSafeCollectionName(name: string): void {
  if (!COLLECTION_RE.test(name)) {
    throw new Error(
      `[app-storage] collection 名非法: ${JSON.stringify(name)}（允许 [A-Za-z0-9._-]，≤64 字符）`
    );
  }
}

/** 单文档原子写（tmp + fsync + rename；rename 失败清理 tmp——与宿主 writeJsonAtomic 同语义） */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await fsp.open(tmp, "w");
  try {
    await handle.writeFile(JSON.stringify(value, null, 2), "utf-8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function createAppStorage(opts: { appId: string }): AppStorageChannel {
  const appId = opts.appId?.trim() ?? "";
  if (!APP_ID_RE.test(appId)) {
    throw new Error(
      `[app-storage] appId 非法: ${JSON.stringify(opts.appId)}（须匹配 ^[a-z0-9][a-z0-9_-]{0,63}$）`
    );
  }
  // 路径监狱：data/apps/<appId>/（appId 已过词汇校验，无路径符）
  const appDir = path.join(resolveStorageRoot(), "data", "apps", appId);

  // 实例级串行化（评审 R1）：get→fn→set 的读改写窗口内并发 update 会静默丢更新
  // ——与 appStateStore / logger 同款 Promise 链纪律。**单进程互斥**：多副本共享
  // 存储根需外置锁（与宿主 appConfigServer 同一边界）。
  let chain: Promise<unknown> = Promise.resolve();
  const withLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  const collection = <T>(name: string): AppJsonCollection<T> => {
    assertSafeCollectionName(name);
    const file = path.join(appDir, `${name}.json`);
    const read = async (): Promise<T | undefined> => {
      try {
        return JSON.parse(await fsp.readFile(file, "utf-8")) as T;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw err;
      }
    };
    return {
      get: () => withLock(read),
      set: (value: T) => withLock(() => writeJsonAtomic(file, value)),
      update: (fn: (prev: T | undefined) => T) =>
        withLock(async () => {
          const next = fn(await read());
          await writeJsonAtomic(file, next);
          return next;
        }),
    };
  };

  return { collection };
}

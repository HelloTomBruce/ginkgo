// @vitest-environment node
// @vitest pool=forks（worker 不支持 process.chdir）
/**
 * datasources canonical 单例接缝（迁出后宿主侧半边）：
 *   宿主组合根（src/lib/datasources.ts）把管理器挂在 globalThis.__ginkgo_datasources__
 *   ——应用安装形态（迁出后的 analytics 等，经各自 install 的
 *   getInstalledDatasourceManager）优先消费同一键，进程内即同一实例
 *   （同一配置缓存/连接缓存/secrets 接线）。
 *
 * 应用侧消费行为由 ginkgo-apps 仓的应用测试覆盖；本文件锁定宿主侧契约：
 * 公开命名空间键存在、指向 getDatasources() 返回的同一实例。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

let tmpHome: string;

beforeAll(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-singleton-"));
  process.env.GINKGO_HOME = tmpHome;
  const { resetStorageRootCacheForTesting } = await import("@/lib/storagePaths");
  resetStorageRootCacheForTesting();
});

afterAll(async () => {
  delete process.env.GINKGO_HOME;
  const { resetStorageRootCacheForTesting } = await import("@/lib/storagePaths");
  resetStorageRootCacheForTesting();
  await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
});

it("宿主 canonical datasources 管理器挂在公开命名空间键（迁出应用共享接缝）", async () => {
  const { getDatasources } = await import("@/lib/datasources");
  const host = getDatasources();

  // 接缝键：应用 install 侧 getInstalledDatasourceManager 优先读它
  const shared = (globalThis as Record<string, unknown>).__ginkgo_datasources__;
  expect(shared).toBe(host);
});

// @vitest-environment node
// @vitest pool=forks（worker 不支持 process.chdir）
/**
 * 批次 C 验收（W2 Step 1，analytics 试点）：
 *   datasources 管理器在宿主（src/lib/datasources.ts）与内置/安装形态
 *   （app-analytics install）之间必须是**同一个实例**——canonical singleton。
 *
 * 为什么（2026-12 评审 W2）：双实例各自持有配置缓存与连接缓存。配置本身有 mtime
 * 失效兜底（跨实例能看到文件变化），但连接池、secrets 接线、内存态各一份；
 * 且宿主升_manager 行为（如加secretsDir）时应用侧副本不会跟着变——W4 之前
 * 安装副本就没有 secretsDir，明文口令读取行为分裂过一次。
 *
 * 本用例先写红（应用自建实例 ≠ 宿主实例），修复后转绿。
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

it("宿主与 analytics 安装形态共享同一 datasources 管理器实例", async () => {
  // 宿主单例（canonical，挂 globalThis.__ginkgo_datasources__）
  const { getDatasources } = await import("@/lib/datasources");
  const host = getDatasources();

  // 应用安装形态（dev 通道同款 import；安装态为 dist 打包产物，进程内同 globalThis）
  const { getInstalledDatasourceManager } = await import(
    "@ginkgolab/app-analytics/install"
  );
  const app = getInstalledDatasourceManager();

  expect(app).toBe(host);
});

it("共享实例：宿主写入的数据源对应用侧立即可见（同缓存）", async () => {
  const { getDatasources } = await import("@/lib/datasources");
  const host = getDatasources();
  const { getInstalledDatasourceManager } = await import(
    "@ginkgolab/app-analytics/install"
  );

  host.upsert({
    id: "shared-a",
    name: "共享源",
    kind: "db",
    dbType: "sqlite",
    connectionString: "/tmp/shared-a.db",
    enabled: true,
  });

  // 同一实例：应用侧 get() 直接命中（无文件间接、无缓存时差）
  expect(getInstalledDatasourceManager().get("shared-a")).toBeDefined();
});

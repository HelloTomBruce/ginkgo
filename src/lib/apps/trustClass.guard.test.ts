// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  TRUST_CLASSES,
  isTrustExemptChannel,
  recordTrustClass,
  hasTrustAnnotation,
  getTrustClass,
  clearTrustAnnotations,
  getTrustExemption,
  readSeedCatalog,
  verifySeedProvenance,
  resolveSeedTrustClass,
  computeSeedProtectedIds,
  type SeedCatalogEntry,
} from "./trustClass";
import {
  bootstrapApps,
  resetAppsBootstrapForTesting,
} from "./bootstrap";
import { appRegistry } from "./registry";
import { saveAppsConfig } from "./appConfigServer";
import { resetDevLinksForTesting, listDevLinks } from "./devLinks";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";

/**
 * Trust class 守卫（TASK-115，RFC-2 F4.4 / F6.8 / DEC-1798179612172-6b8f5e）。
 *
 * 四条守卫线：
 * 1. 防伪造——第三方 manifest 声明任何 trust 相关字段都不改变其 trust class
 *    （F6.8：manifest 自称 trusted 无效，豁免判定只读装载通道标注）；
 * 2. 种子豁免只来自「种子清单 + sha256 来源证明」——篡改种子包内容 → 豁免
 *    失效路径真实存在（校验点被调用、不匹配即降级 third-party）；
 * 3. dev-workspace 与 dev-link 是两个不同 trust 值（不合并，F6.6 词汇冻结）；
 * 4. G10——dev-link 同 id 命中种子 → 拒绝且种子态零变更；不同 id → 正常
 *    注册为 dev-link 类。
 */

/**
 * 与 bootstrap.test 同款网络隔离：引导期 D1 自愈重装立即失败（避免全量跑踩
 * 测试超时），断言面与重装无关。
 */
vi.mock("./pluginTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pluginTree")>();
  return {
    ...actual,
    installAppPackage: async () => ({
      ok: false,
      code: "fetch_failed" as const,
      message: "测试环境不联网：跳过自愈重装",
    }),
  };
});

const sha = (content: string) =>
  createHash("sha256").update(content).digest("hex");

/** CJS 夹具（bootstrap.test 同款理由：任何 Node 版本与 vitest 沙箱都稳定） */
function fakeAppSource(
  appId: string,
  extraManifest: Record<string, unknown> = {}
): string {  return `
module.exports = {
  manifest: {
    id: ${JSON.stringify(appId)},
    name: ${JSON.stringify(`种子守卫 ${appId}`)},
    version: "1.0.0",
    description: "trust class 守卫测试用",
    icon: "Bot",
    engines: { platform: ">=0.3.0 <0.5.0" },
    clientAbi: 1,
    ${Object.entries(extraManifest)
      .map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(",")}
  },
  client: { welcomeMessage: "hi", presetQueries: [] },
  server: { buildSystemPrompt: () => "guard prompt" },
};
`;
}

describe("trustClass 词汇与豁免判定（F4.4/F6.6 纯单元）", () => {
  it("词汇冻结：恰好四值且互异（F6.6；与 L0 ExecutionTrustClass 编译期对齐）", () => {
    expect([...TRUST_CLASSES]).toEqual([
      "platform-seed",
      "dev-workspace",
      "dev-link",
      "third-party",
    ]);
    expect(new Set(TRUST_CLASSES).size).toBe(4);
  });

  it("豁免面：三个非第三方通道豁免剥离，third-party 无豁免（D1 全剥）", () => {
    expect(isTrustExemptChannel("platform-seed")).toBe(true);
    expect(isTrustExemptChannel("dev-workspace")).toBe(true);
    expect(isTrustExemptChannel("dev-link")).toBe(true);
    expect(isTrustExemptChannel("third-party")).toBe(false);
  });

  it("未标注 id 一律 third-party（fail-closed：不可证明 = 无豁免）", () => {
    clearTrustAnnotations();
    expect(getTrustClass("never-annotated")).toBe("third-party");
    expect(getTrustExemption("never-annotated")).toEqual({
      trustClass: "third-party",
      exemptFromPolicyStripping: false,
    });
  });

  it("标注存储：唯一写点后写覆盖先写；clear 清空", () => {
    clearTrustAnnotations();
    recordTrustClass("app-x", "third-party");
    expect(hasTrustAnnotation("app-x")).toBe(true);
    recordTrustClass("app-x", "dev-link");
    expect(getTrustClass("app-x")).toBe("dev-link");
    clearTrustAnnotations();
    expect(hasTrustAnnotation("app-x")).toBe(false);
  });
});

describe("种子来源证明（F4.4 platform-seed 推导）", () => {
  it("sha256 校验点被调用且匹配 → 来源证明成立", async () => {
    const hashSpy = vi.fn(async () => "a".repeat(64));
    const proof = await verifySeedProvenance(
      { id: "s", file: "s.tgz", sha256: "a".repeat(64) },
      { seedsDir: "/tmp/whatever", hashFile: hashSpy }
    );
    expect(proof.ok).toBe(true);
    expect(hashSpy).toHaveBeenCalledTimes(1);
  });

  it("sha256 不匹配 → 证明失效（篡改 → 豁免失效路径）", async () => {
    const proof = await verifySeedProvenance(
      { id: "s", file: "s.tgz", sha256: "a".repeat(64) },
      { seedsDir: "/tmp/whatever", hashFile: async () => "b".repeat(64) }
    );
    expect(proof.ok).toBe(false);
    expect(proof.reason).toContain("sha256 不匹配");
  });

  it("清单 file 路径越界（../ 片段）→ 拒绝且不触发哈希读取", async () => {
    const hashSpy = vi.fn(async () => "a".repeat(64));
    const proof = await verifySeedProvenance(
      { id: "s", file: "../evil.tgz", sha256: "a".repeat(64) },
      { seedsDir: "/tmp/seeds", hashFile: hashSpy }
    );
    expect(proof.ok).toBe(false);
    expect(proof.reason).toContain("越界");
    expect(hashSpy).not.toHaveBeenCalled();
  });

  it("清单不可用（null）→ 安装期持久化来源证明接管，不触发哈希校验", async () => {
    const hashSpy = vi.fn(async () => "a".repeat(64));
    const resolution = await resolveSeedTrustClass({
      entry: { id: "s", seeded: true },
      catalog: null,
      seedsDir: null,
      hashFile: hashSpy,
    });
    expect(resolution.trustClass).toBe("platform-seed");
    expect(hashSpy).not.toHaveBeenCalled();
  });

  it("清单命中且 sha256 一致 → platform-seed", async () => {
    const catalog: SeedCatalogEntry[] = [
      { id: "s", file: "s.tgz", sha256: "c".repeat(64) },
    ];
    const resolution = await resolveSeedTrustClass({
      entry: { id: "s", seeded: true },
      catalog,
      seedsDir: "/tmp/seeds",
      hashFile: async () => "c".repeat(64),
    });
    expect(resolution.trustClass).toBe("platform-seed");
  });

  it("id 不在清单（手写 seeded 标记冒充）→ third-party", async () => {
    const resolution = await resolveSeedTrustClass({
      entry: { id: "forged", seeded: true },
      catalog: [{ id: "s", file: "s.tgz", sha256: "c".repeat(64) }],
      seedsDir: "/tmp/seeds",
      hashFile: async () => "c".repeat(64),
    });
    expect(resolution.trustClass).toBe("third-party");
    expect(resolution.downgradeReason).toContain("种子清单");
  });

  it("G10 保护区：config seeded 条目 ∪ 种子清单 id（清单 id 可独立于 config 保护）", () => {
    const ids = computeSeedProtectedIds(
      [
        { id: "seeded-a", seeded: true },
        { id: "plain", seeded: false },
        { id: "legacy-builtin", builtin: true },
        { id: undefined as unknown as string },
      ],
      [{ id: "catalog-only", file: "x.tgz", sha256: "d".repeat(64) }]
    );
    expect(ids.has("seeded-a")).toBe(true);
    expect(ids.has("legacy-builtin")).toBe(true);
    expect(ids.has("catalog-only")).toBe(true);
    expect(ids.has("plain")).toBe(false);
  });
});

describe("trustClass 装配端到端守卫（bootstrap 通道标注）", () => {
  const originalEnv = process.env;
  let tmpHome: string;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  async function writeConfig(apps: Array<Record<string, unknown>>) {
    await saveAppsConfig({ apps } as never);
  }

  async function installFakePackage(packageName: string, source: string) {
    const dir = path.join(
      tmpHome,
      "plugins",
      "node_modules",
      ...packageName.split("/")
    );
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: packageName, version: "1.0.0", main: "index.cjs" }, null, 2),
      "utf-8"
    );
    await fs.writeFile(path.join(dir, "index.cjs"), source, "utf-8");
  }

  /** 种子目录夹具：manifest.json + 真实 tarball 文件（sha256 取自实际内容） */
  async function writeSeedCatalog(
    seedsDir: string,
    entries: Array<{ id: string; file: string; sha256Override?: string }>
  ): Promise<void> {
    await fs.mkdir(seedsDir, { recursive: true });
    const catalog: SeedCatalogEntry[] = [];
    for (const entry of entries) {
      const content = `tarball-bytes-of-${entry.id}`;
      await fs.writeFile(path.join(seedsDir, entry.file), content, "utf-8");
      catalog.push({
        id: entry.id,
        package: `@demo/${entry.id}`,
        version: "1.0.0",
        file: entry.file,
        sha256: entry.sha256Override ?? sha(content),
      });
    }
    await fs.writeFile(
      path.join(seedsDir, "manifest.json"),
      JSON.stringify({ generatedAt: "2026-01-01T00:00:00.000Z", apps: catalog })
    );
  }

  /** dev-link 构建产物夹具（bootstrap.test 同款形态） */
  async function writeLinkedApp(dir: string, appId: string): Promise<string> {
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    const manifest = {
      id: appId,
      name: `Linked ${appId}`,
      version: "0.1.0",
      description: "dev-link fixture",
      icon: "Bot",
      package: `@scope/app-${appId}`,
      engines: { platform: ">=0.3.0 <0.5.0" },
      clientAbi: 1,
    };
    await fs.writeFile(
      path.join(dir, "dist", "install.mjs"),
      `export default { manifest: ${JSON.stringify(manifest)}, client: { welcomeMessage: "linked", presetQueries: [] }, server: {} };`
    );
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: `@scope/app-${appId}`,
        type: "module",
        publishConfig: {
          exports: { ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" } },
        },
      })
    );
    return dir;
  }

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tmpHome = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-trust-guard-"))
    );
    process.env.GINKGO_HOME = tmpHome;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetDevLinksForTesting();
    clearTrustAnnotations();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.env = originalEnv;
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    resetDevLinksForTesting();
    clearTrustAnnotations();
    warnSpy.mockRestore();
    vi.restoreAllMocks();
    await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  it("守卫 1（F6.8 防伪造）：第三方 manifest 自称 trusted/platform-seed 不改变 trust class", async () => {
    await installFakePackage(
      "@forge/app",
      fakeAppSource("forgeapp", {
        trusted: true,
        platformSeed: true,
        trustClass: "platform-seed",
        seeded: true,
        builtin: true,
      })
    );
    await writeConfig([
      { id: "forgeapp", package: "@forge/app", enabled: true, seeded: false },
    ]);

    const report = await bootstrapApps();

    // 前置：自称字段确实进入了注册表定义（守卫的不是字段存在，而是字段无效）
    const manifest = appRegistry.get("forgeapp")?.manifest as unknown as Record<string, unknown>;
    expect(manifest?.trusted).toBe(true);
    expect(manifest?.trustClass).toBe("platform-seed");

    // 装载通道 = npm 安装 → third-party，无豁免；自称字段零影响
    expect(report.failures).toHaveLength(0);
    expect(getTrustClass("forgeapp")).toBe("third-party");
    expect(getTrustExemption("forgeapp").exemptFromPolicyStripping).toBe(false);
  });

  it("守卫 2a：种子清单 + sha256 来源证明成立 → platform-seed 豁免", async () => {
    const seedsDir = path.join(tmpHome, "seeds");
    await writeSeedCatalog(seedsDir, [{ id: "seeddemo", file: "seeddemo.tgz" }]);
    process.env.GINKGO_SEEDS_DIR = seedsDir;
    await installFakePackage("@demo/seedapp", fakeAppSource("seeddemo"));
    await writeConfig([
      { id: "seeddemo", package: "@demo/seedapp", enabled: true, seeded: true },
    ]);

    const report = await bootstrapApps();

    expect(report.failures).toHaveLength(0);
    expect(getTrustClass("seeddemo")).toBe("platform-seed");
    expect(getTrustExemption("seeddemo").exemptFromPolicyStripping).toBe(true);
    // 篡改防线：清单 tarball 内容与 sha256 逐字再校验（校验点单元测试已断言调用；
    // 此处证明 bootstrap 装配走的就是同一推导）
    expect(warnSpy.mock.calls.some((c: unknown[]) => String(c[0]).includes("种子信任降级"))).toBe(false);
  });

  it("守卫 2b：篡改种子来源证明（sha256 失配）→ 豁免失效降级 third-party", async () => {
    const seedsDir = path.join(tmpHome, "seeds");
    await writeSeedCatalog(seedsDir, [
      { id: "seeddemo", file: "seeddemo.tgz", sha256Override: "0".repeat(64) },
    ]);
    process.env.GINKGO_SEEDS_DIR = seedsDir;
    await installFakePackage("@demo/seedapp", fakeAppSource("seeddemo"));
    await writeConfig([
      { id: "seeddemo", package: "@demo/seedapp", enabled: true, seeded: true },
    ]);

    await bootstrapApps();

    expect(getTrustClass("seeddemo")).toBe("third-party");
    expect(getTrustExemption("seeddemo").exemptFromPolicyStripping).toBe(false);
    expect(warnSpy.mock.calls.some((c: unknown[]) => String(c[0]).includes("种子信任降级"))).toBe(true);
    // 应用本体照常注册（豁免失效 ≠ 拒载；剥离执法归执行策略层 TASK-116+）
    expect(appRegistry.has("seeddemo")).toBe(true);
  });

  it("守卫 2c：清单可用但 id 不在清单（手写 seeded 冒充）→ third-party", async () => {
    const seedsDir = path.join(tmpHome, "seeds");
    await writeSeedCatalog(seedsDir, [{ id: "other-seed", file: "other.tgz" }]);
    process.env.GINKGO_SEEDS_DIR = seedsDir;
    await installFakePackage("@demo/impostor", fakeAppSource("impostor"));
    await writeConfig([
      { id: "impostor", package: "@demo/impostor", enabled: true, seeded: true },
    ]);

    await bootstrapApps();

    expect(getTrustClass("impostor")).toBe("third-party");
    expect(getTrustExemption("impostor").exemptFromPolicyStripping).toBe(false);
  });

  it("守卫 3：dev-workspace 与 dev-link 是两个不同 trust 值（不合并）", async () => {
    // 测试环境 NODE_ENV=test → dev 源码通道激活，general 命中白名单 → dev-workspace
    await writeConfig([
      { id: "general", package: "@ginkgolab/app-general", enabled: true, seeded: true },
    ]);
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-fresh"), "linkfresh");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const report = await bootstrapApps();

    expect(report.failures).toHaveLength(0);
    const wsClass = getTrustClass("general");
    const linkClass = getTrustClass("linkfresh");
    // 两个独立通道值：互不相等、且都不是 third-party
    expect(wsClass).toBe("dev-workspace");
    expect(linkClass).toBe("dev-link");
    expect(wsClass).not.toBe(linkClass);
    // 通道标注优先于 config 的 seeded 标记（实际装载通道说话，非声明面）
    expect(hasTrustAnnotation("general")).toBe(true);
    // 两通道同为豁免通道但值不同（豁免面相同 ≠ trust class 合并）
    expect(getTrustExemption("general").exemptFromPolicyStripping).toBe(true);
    expect(getTrustExemption("linkfresh").exemptFromPolicyStripping).toBe(true);
  });

  it("守卫 4a（G10 同 id）：dev-link 命中种子 id → 拒绝注册、种子态零变更、引导换 id", async () => {
    await installFakePackage("@demo/seedapp", fakeAppSource("seedapp"));
    await writeConfig([
      { id: "seedapp", package: "@demo/seedapp", enabled: true, seeded: true },
    ]);
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-seedapp"), "seedapp");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const configPath = path.join(tmpHome, "config", "apps.json");
    const statePath = path.join(tmpHome, "data", "apps-state.json");
    const configBefore = await fs.readFile(configPath, "utf-8");
    const stateBefore = await fs.readFile(statePath, "utf-8").catch(() => null);

    const report = await bootstrapApps();

    // 种子定义未被 dev-link 替换（注册表保持种子装载产物）
    expect(appRegistry.get("seedapp")?.manifest.name).toBe("种子守卫 seedapp");
    expect(appRegistry.getEnabled("seedapp")?.client.welcomeMessage).toBe("hi");
    // 拒绝可诊断 + 明确引导换 id（DEC 引用可追溯）
    const record = listDevLinks().find((r) => r.appRoot === linkDir);
    expect(record?.status).toBe("error");
    expect(record?.error).toContain("manifest.id");
    expect(record?.error).toContain("DEC-1798179612172");
    // 零种子状态变更：config 字节不变、apps-state 不生新增
    expect(await fs.readFile(configPath, "utf-8")).toBe(configBefore);
    expect(await fs.readFile(statePath, "utf-8").catch(() => null)).toBe(stateBefore);
    // 种子 trust 标注不受拒绝影响（清单不可用 → 安装期持久化证明 → platform-seed）
    expect(getTrustClass("seedapp")).toBe("platform-seed");
    // 拒绝不是应用载入失败（dev-link 通道自有诊断面）
    expect(report.failures).toHaveLength(0);
    expect(report.devLinks?.failed).toBe(1);
    expect(report.devLinks?.ready).toBe(0);
  });

  it("守卫 4b（G10 不同 id）：dev-link 换 id → 正常注册且标注为 dev-link 类", async () => {
    await installFakePackage("@demo/seedapp", fakeAppSource("seedapp"));
    await writeConfig([
      { id: "seedapp", package: "@demo/seedapp", enabled: true, seeded: true },
    ]);
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-fresh"), "seedapp-dev");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    const report = await bootstrapApps();

    expect(appRegistry.getEnabled("seedapp-dev")?.manifest.name).toBe("Linked seedapp-dev");
    expect(getTrustClass("seedapp-dev")).toBe("dev-link");
    expect(getTrustExemption("seedapp-dev").exemptFromPolicyStripping).toBe(true);
    const record = listDevLinks().find((r) => r.appId === "seedapp-dev");
    expect(record?.status).toBe("ready");
    expect(record?.overrideInstalled).toBeUndefined();
    expect(report.devLinks?.ready).toBe(1);
    // 原种子应用不受影响
    expect(appRegistry.get("seedapp")?.manifest.name).toBe("种子守卫 seedapp");
    expect(getTrustClass("seedapp")).toBe("platform-seed");
  });

  it("守卫 4c（G10 清单保护区）：id 只在种子清单（无 config 条目）同样拒绝 dev-link", async () => {
    const seedsDir = path.join(tmpHome, "seeds");
    await writeSeedCatalog(seedsDir, [{ id: "catalogseed", file: "catalogseed.tgz" }]);
    process.env.GINKGO_SEEDS_DIR = seedsDir;
    const linkDir = await writeLinkedApp(path.join(tmpHome, "linked-cat"), "catalogseed");
    process.env.GINKGO_DEV_APPS = "1";
    process.env.GINKGO_DEV_APP_PATHS = JSON.stringify([linkDir]);

    await bootstrapApps();

    expect(appRegistry.has("catalogseed")).toBe(false);
    const record = listDevLinks().find((r) => r.appRoot === linkDir);
    expect(record?.status).toBe("error");
    expect(record?.error).toContain("种子目录保留 id");
    // 身份保留 ≠ 豁免资格：未安装的清单 id 无标注可读，缺省 third-party
    expect(getTrustClass("catalogseed")).toBe("third-party");
  });
});

describe("readSeedCatalog 只读解析", () => {
  it("目录未设置 / 清单缺失 / 非 JSON → null（宽容语义与 seedInstaller 一致）", async () => {
    expect(await readSeedCatalog(null)).toBeNull();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-seedcat-"));
    try {
      expect(await readSeedCatalog(tmp)).toBeNull();
      await fs.writeFile(path.join(tmp, "manifest.json"), "{ broken", "utf-8");
      expect(await readSeedCatalog(tmp)).toBeNull();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("合法清单 → 条目数组（丢弃缺 file/sha256 的坏条目）", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-seedcat-"));
    try {
      await fs.writeFile(
        path.join(tmp, "manifest.json"),
        JSON.stringify({
          generatedAt: "2026-01-01T00:00:00.000Z",
          apps: [
            { id: "ok", file: "ok.tgz", sha256: "a".repeat(64) },
            { id: "bad", file: "bad.tgz" },
          ],
        })
      );
      const catalog = await readSeedCatalog(tmp);
      expect(catalog?.map((e) => e.id)).toEqual(["ok"]);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  });
});

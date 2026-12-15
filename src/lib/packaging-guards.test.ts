import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { existsSync } from "node:fs";
import vitestConfig from "../../vitest.config";

/**
 * 打包/分发守卫（可执行断言）。
 *
 * 与 architecture-guards 同一思路：把「发布前必须记得做的事」变成 CI 会跑的
 * 测试，而不是靠 code review 或人肉流程。当前守卫两条：
 *   1. @ginkgolab/cli 的 seeds 必须与仓库根 config 逐字节一致——seeds 是
 *      config 的发布复制物，漂移意味着 npm 用户拿到的默认配置是旧的；
 *   2. vitest.config 的 projects 显式清单必须覆盖 packages/ 全部包
 *      （ginkgo-cli 分发包除外）——清单漏登记会让新包的测试静默不跑。
 */

const REPO_ROOT = path.resolve(__dirname, "../..");
const CONFIG_DIR = path.join(REPO_ROOT, "config");
const SEEDS_DIR = path.join(REPO_ROOT, "packages", "ginkgo-cli", "seeds");
const PACKAGES_DIR = path.join(REPO_ROOT, "packages");

describe("打包/分发守卫", () => {
  it("ginkgo-cli seeds 与 config/*.json 逐字节一致（改 config 后须重跑 pnpm cli:assemble）", async () => {
    // config/ 是 gitignore 的本机数据：CI 干净 checkout 上不存在，此时已提交的
    // seeds 就是发布事实来源；漂移检查只在拥有 config 的开发机上生效。
    if (!fsSync.existsSync(CONFIG_DIR)) {
      console.warn("[packaging-guards] config/ 不存在（CI checkout？），跳过 seeds 漂移检查");
      return;
    }

    const configFiles = (await fs.readdir(CONFIG_DIR)).filter((f) => f.endsWith(".json"));
    expect(configFiles.length, "config 目录应存在种子配置").toBeGreaterThan(0);

    const seedFiles = new Set((await fs.readdir(SEEDS_DIR)).filter((f) => f.endsWith(".json")));

    // 不允许 seeds 里有 config 已删除的残留文件
    const stale = [...seedFiles].filter((f) => !configFiles.includes(f));
    expect(stale, `seeds 中存在 config 已不存在的残留文件: ${stale.join(", ")}`).toEqual([]);

    for (const file of configFiles) {
      expect(
        seedFiles.has(file),
        `config/${file} 尚未同步到 seeds（跑 pnpm cli:assemble）`
      ).toBe(true);
      const [configSrc, seedSrc] = await Promise.all([
        fs.readFile(path.join(CONFIG_DIR, file), "utf-8"),
        fs.readFile(path.join(SEEDS_DIR, file), "utf-8"),
      ]);
      if (file === "apps.json") {
        // apps.json 语义升级（Phase 4）：种子应用条目（seeded/legacy builtin）是
        // CLI 随包分发物（首启物理预装）——双方都投影为仅种子条目后做结构比较；
        // 用户自装的第三方应用是本地运行态，不进 seeds（assemble-cli 同规则投影）。
        const seededProjection = (src: string) => {
          const parsed = JSON.parse(src) as {
            apps?: Array<{ seeded?: boolean; builtin?: boolean }>;
          } & Record<string, unknown>;
          return {
            ...parsed,
            apps: (parsed.apps ?? []).filter(
              (a) => a.seeded === true || a.builtin === true
            ),
          };
        };
        expect(
          seededProjection(seedSrc),
          `seeds/${file} 种子应用与 config/${file} 漂移（跑 pnpm cli:assemble）`
        ).toEqual(seededProjection(configSrc));
      } else {
        expect(
          seedSrc,
          `seeds/${file} 与 config/${file} 内容漂移（跑 pnpm cli:assemble）`
        ).toBe(configSrc);
      }
    }
  });

  it("源码引用的 @ginkgolab/<pkg>/<sub> 必须在目标包的发布出口中（防安装后 ERR_PACKAGE_PATH_NOT_EXPORTED）", async () => {
    // 背景：workspace 开发期吃 package.json 的 root exports（含全部子路径），
    // 发布期只吃 publishConfig.exports。两者漂移时 `pnpm verify` 全绿，直到
    // 消费者安装才报错（沙箱 ./permission 曾因此漏发，app-ppt 导入失败）。
    // 本守卫把「源码引用了某个子路径 ⇒ 目标包必须发布它」变成可执行断言。
    interface ManifestInfo {
      name: string;
      private?: boolean;
      published: Record<string, unknown>;
      dir: string;
    }
    const packageDirs: string[] = [];
    for (const entry of await fs.readdir(PACKAGES_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("ginkgo-")) continue;
      packageDirs.push(path.join(PACKAGES_DIR, entry.name));
    }
    const appsDir = path.join(PACKAGES_DIR, "apps");
    if (fsSync.existsSync(appsDir)) {
      for (const entry of await fs.readdir(appsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) packageDirs.push(path.join(appsDir, entry.name));
      }
    }

    const byName = new Map<string, ManifestInfo>();
    for (const dir of packageDirs) {
      const manifestPath = path.join(dir, "package.json");
      if (!fsSync.existsSync(manifestPath)) continue;
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8")) as {
        name: string;
        private?: boolean;
        exports?: Record<string, unknown>;
        publishConfig?: { exports?: Record<string, unknown> };
      };
      byName.set(manifest.name, {
        name: manifest.name,
        private: manifest.private,
        published: manifest.publishConfig?.exports ?? manifest.exports ?? {},
        dir,
      });
    }

    async function walk(dir: string): Promise<string[]> {
      const out: string[] = [];
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "dist") continue;
          out.push(...(await walk(full)));
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
          out.push(full);
        }
      }
      return out;
    }

    const SPECIFIER_RE = /(?:from\s+|import\s*\()\s*["'](@ginkgolab\/[^"']+)["']/g;
    const violations: string[] = [];
    for (const dir of packageDirs) {
      const srcDir = path.join(dir, "src");
      if (!fsSync.existsSync(srcDir)) continue;
      for (const file of await walk(srcDir)) {
        const source = await fs.readFile(file, "utf-8");
        for (const match of source.matchAll(SPECIFIER_RE)) {
          const [, specifier] = match;
          const slash = specifier.indexOf("/", "@ginkgolab/".length);
          if (slash === -1) continue; // 根出口，不涉及子路径
          const depName = specifier.slice(0, slash);
          const sub = specifier.slice(slash + 1);
          const target = byName.get(depName);
          if (!target) {
            violations.push(`${path.relative(REPO_ROOT, file)} 引用了未知包 ${depName}`);
            continue;
          }
          if (target.private) continue; // 不发布的包不构成安装期风险
          if (!(`./${sub}` in target.published)) {
            violations.push(
              `${path.relative(REPO_ROOT, file)} 引用 ${specifier}，但 ${depName} 的 publishConfig.exports 缺少 "./${sub}"`
            );
          }
        }
      }
    }

    expect(violations, `发布出口缺失：\n${violations.join("\n")}`).toEqual([]);
  });

  it("CLI 包必须声明平台原生包的可选依赖（跨平台分发守卫）", async () => {
    const manifest = JSON.parse(
      await fs.readFile(path.join(REPO_ROOT, "packages", "ginkgo-cli", "package.json"), "utf-8")
    );

    // runtime 里剔除平台原生包、改由 optionalDependencies 分发（见 assemble-cli）。
    // 若声明缺失，用户安装后拿不到本平台 native 二进制，duckdb/sharp 加载失败。
    if (!Array.isArray(manifest.files) || !manifest.files.includes("runtime")) {
      console.warn("[packaging-guards] CLI 包未声明 runtime，跳过原生依赖检查");
      return;
    }

    const optional = Object.keys(manifest.optionalDependencies ?? {});
    for (const prefix of ["@duckdb/node-bindings-", "@img/sharp-"]) {
      expect(
        optional.some((name) => name.startsWith(prefix)),
        `CLI 包 optionalDependencies 缺少 ${prefix}* 平台原生包（跨平台安装会缺 native 二进制）`
      ).toBe(true);
    }
    // 至少覆盖 macOS / Linux / Windows 三个平台家族
    for (const platform of ["darwin", "linux", "win32"]) {
      expect(
        optional.some((name) => name.includes(platform)),
        `CLI 包 optionalDependencies 未覆盖 ${platform} 平台`
      ).toBe(true);
    }

    // 版本一致性：CLI 声明的平台包版本必须与 runtime 内宿主包（@duckdb/node-bindings、
    // sharp）的 optionalDependencies 声明逐项相同。duckdb 的 native 与 js 层强绑定
    // 版本，漂移会导致 ABI 不匹配。runtime 是 gitignore 的组装产物，CI 的 test 阶段
    // 可能尚未生成——那时跳过（assemble-cli 内部另有同规则强校验）。
    const runtimeNm = path.join(REPO_ROOT, "packages", "ginkgo-cli", "runtime", "node_modules");
    if (!fsSync.existsSync(runtimeNm)) {
      console.warn("[packaging-guards] runtime 未组装，跳过平台包版本一致性检查");
      return;
    }
    for (const host of ["@duckdb/node-bindings", "sharp"]) {
      const hostManifestPath = path.join(runtimeNm, ...host.split("/"), "package.json");
      if (!fsSync.existsSync(hostManifestPath)) continue;
      const hostManifest = JSON.parse(await fs.readFile(hostManifestPath, "utf-8"));
      for (const [depName, depVersion] of Object.entries(
        hostManifest.optionalDependencies ?? {}
      )) {
        expect(
          manifest.optionalDependencies[depName],
          `平台包版本漂移：${depName} CLI 声明 ${manifest.optionalDependencies[depName] ?? "(缺失)"}，` +
            `runtime 宿主 ${host} 声明 ${depVersion}（重跑 pnpm cli:assemble 同步）`
        ).toBe(depVersion);
      }
    }
  });

  it("vitest projects 清单覆盖 packages/ 全部包（ginkgo-cli 分发包除外）", () => {
    // ginkgo-cli 是纯 launcher + 组装产物目录，无自身单测，被显式排除；
    // 其余任何新增包必须登记进清单，否则其测试会静默不跑。
    const EXCLUDED = new Set(["ginkgo-cli"]);

    const projects = vitestConfig.test?.projects ?? [];
    const registered = new Set(projects.filter((p) => p !== "."));

    expect(registered.has("packages/apps/*"), "packages/apps/* 应以 glob 形式登记").toBe(true);

    let checked = 0;
    for (const name of fsSync.readdirSync(PACKAGES_DIR)) {
      // apps 是应用包容器目录（子包由上面的 packages/apps/* glob 覆盖），跳过
      if (EXCLUDED.has(name) || name === "apps") continue;
      checked++;
      expect(
        registered.has(`packages/${name}`),
        `packages/${name} 未登记进 vitest.config projects，其测试不会被执行`
      ).toBe(true);
    }
    expect(checked, "packages/ 目录应存在能力包").toBeGreaterThan(0);
  });

  it("私有种子在 seeds/apps/manifest.json 中必须标记 private（依赖登记走 file: 的判据）", async () => {
    // 私有种子（未发布到 registry）在首启预装后若以版本号登记进
    // plugins/package.json，npm 在目录缺失/版本漂移时会回源 registry → E404，
    // 并连带让 D1 自愈与第三方应用安装全盘失败。assemble-cli 必须把
    // package.json 的 private 透传进清单，预装器据此改用 file: 规格。
    const manifestPath = path.join(SEEDS_DIR, "apps", "manifest.json");
    let manifest: { apps?: Array<{ package: string; private?: boolean }> } | null = null;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
    } catch {
      // CI 干净 checkout 未 assemble：本守卫在 assemble 后才有意义，跳过
      return;
    }
    const offenders: string[] = [];
    // 种子应用包目录两级查找（与 assemble-cli 同构）：workspace → 外仓单仓
    // （官方应用迁出后 analytics 等源码在 ginkgo-apps，过渡态 vendor 模式）
    const resolveSeedPkgJson = async (pkgName: string): Promise<string | null> => {
      const candidates = [
        path.join(REPO_ROOT, "packages/apps", pkgName.replace("@ginkgolab/", ""), "package.json"),
        path.join(REPO_ROOT, "..", "ginkgo-apps", "apps", pkgName.replace("@ginkgolab/app-", ""), "package.json"),
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
      return null;
    };
    for (const entry of manifest?.apps ?? []) {
      const pkgJsonPath = await resolveSeedPkgJson(entry.package);
      if (!pkgJsonPath) continue; // 包目录不存在（未 assemble 外仓）时无法核验，跳过
      const pkgJson = JSON.parse(await fs.readFile(pkgJsonPath, "utf-8")) as {
        private?: boolean;
      };
      if (pkgJson.private === true && entry.private !== true) {
        offenders.push(`${entry.package}（private 未透传）`);
      }
    }
    expect(
      offenders,
      `私有种子缺少 private 标记（重跑 pnpm cli:assemble）：${offenders.join(", ")}`
    ).toEqual([]);
  });
});

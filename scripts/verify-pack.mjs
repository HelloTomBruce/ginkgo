#!/usr/bin/env node
/**
 * 发布前的打包校验（本地与 CI 共用）。
 *
 * 为什么需要：`pnpm publish` 有若干"只在发布那一刻才失败"的坑，例如
 * `private: true` 被拒、publishConfig 的出口指向了未打进 tarball 的文件、
 * 忘记构建导致 dist 缺失。这些用 `pnpm verify` 都发现不了——本脚本把它们变成前置断言。
 *
 * 用法：node scripts/verify-pack.mjs [--keep]
 */
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import { PUBLISHED_PACKAGES as PACKAGES, SEED_PACKAGES } from "./published-packages.mjs";
import { deriveRuntimeDependencies, detectDualSource } from "./lib/app-runtime-deps.mjs";
import { readPackages } from "./lib/release-graph.mjs";
import {
  findUnsatisfiedInternalDependencies,
  findWorkspaceProtocolDependencies,
} from "./lib/published-manifest.mjs";

/** 刻意不发布根入口的包（根入口内联客户端插槽组件，只能作客户端件）。
 *  全部五应用已切换 install 根出口（服务端安全的安装定义，npm 安装器 resolve
 *  裸包名的入口，不含客户端组件）：app-ppt / app-video 于 2026-12 Phase 0，
 *  app-general 于 Phase 1，app-analytics 于 Phase 2
 *  （单一应用模型迁移）。机制保留给未来的根入口=客户端件形态应用。 */
const ROOTLESS = new Set([]);

const failures = [];
const fail = (pkg, msg) => failures.push(`${pkg}: ${msg}`);

/** 打包目标：发布链 + 种子形态应用（private 不发布，但 tarball 质量同标准） */
const PACK_TARGETS = [
  ...PACKAGES.map((dir) => ({ dir, seed: false })),
  ...SEED_PACKAGES.map((dir) => ({ dir, seed: true })),
];

/** 读取 tarball 内的 package.json、文件清单与符号链接列表 */
async function inspectTarball(tgz, cwd) {
  const [{ stdout: listing }, { stdout: verbose }, { stdout: manifest }] = await Promise.all([
    execFileAsync("tar", ["-tzf", tgz], { cwd, maxBuffer: 128 * 1024 * 1024 }),
    // verbose 格式权限位首字符：l=软链。npm registry 拒收含软链的 tarball（415）
    execFileAsync("tar", ["-tvzf", tgz], { cwd, maxBuffer: 128 * 1024 * 1024 }),
    execFileAsync("tar", ["-xzOf", tgz, "package/package.json"], {
      cwd,
      maxBuffer: 128 * 1024 * 1024,
    }),
  ]);
  const symlinks = verbose
    .split("\n")
    .filter((line) => line.startsWith("l"))
    .map((line) => line.split(" -> ")[1] ?? line);
  return {
    files: listing.split("\n").filter(Boolean).map((f) => f.replace(/^package\//, "")),
    symlinks,
    manifest: JSON.parse(manifest),
  };
}

/**
 * 种子文件安全校验（**打包边界**，与 src/lib/cli-seeds-guard.test.ts 同口径）。
 *
 * 事故背景：assemble 曾把开发机 config/*.json 烤进 seeds/，随 tarball 分发到每个
 * 新用户的 $GINKGO_HOME/config/（含真实 GitLab token 与本机数据源连接串）。测试守
 * "入库的模板是空的"，这里守"真正进 tarball 的 seeds 不含凭据"——中间还隔着一次
 * assemble / 本地残留，两层都要过。
 */
const CREDENTIAL_KEY = /^(connectionstring|password|passwd|secret|token|apikey|api_key|private-token|authorization|accesskey|access_key|credential)$/i;
const SECRET_VALUE = [
  /glpat-[A-Za-z0-9_-]{10,}/,
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/,
  /^[A-Za-z0-9_-]{20,}$/,
];

function walkLeaves(value, trail = []) {
  if (Array.isArray(value)) return value.flatMap((v, i) => walkLeaves(v, [...trail, String(i)]));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => walkLeaves(v, [...trail, k]));
  }
  return [{ trail, value }];
}

function scanSeedSafety(tgz, cwd) {
  const stdout = execFileSync("tar", ["-tzf", tgz], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
  });
  const names = stdout.split("\n").filter((n) => /^package\/seeds\/[^/]+\.json$/.test(n));
  const offenders = [];
  for (const name of names) {
    const raw = execFileSync("tar", ["-xzOf", tgz, name], {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
      encoding: "utf8",
    });
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      offenders.push(`${name}: 不是合法 JSON`);
      continue;
    }
    for (const { trail, value } of walkLeaves(parsed)) {
      const key = String(trail.at(-1) ?? "");
      if (CREDENTIAL_KEY.test(key)) offenders.push(`${name}: 键 ${trail.join(".")} 形似凭据`);
      if (typeof value === "string" && SECRET_VALUE.some((re) => re.test(value))) {
        offenders.push(`${name}: ${trail.join(".")} 命中凭据形态`);
      }
    }
    if (name.endsWith("seeds/datasources.json") && (parsed.sources ?? []).length > 0) {
      offenders.push(`${name}: 携带 ${parsed.sources.length} 个数据源（新用户不应继承）`);
    }
    if (name.endsWith("seeds/mcp-servers.json") && Array.isArray(parsed) && parsed.length > 0) {
      offenders.push(`${name}: 携带 ${parsed.length} 个 MCP 服务器`);
    }
  }
  return offenders;
}

async function main() {
  const onlyIndex = process.argv.indexOf("--only");
  const only =
    onlyIndex > -1
      ? new Set(
          String(process.argv[onlyIndex + 1] ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        )
      : null;
  const localPackages = await readPackages();
  const localVersions = new Map(
    localPackages.map((pkg) => [pkg.name, pkg.version])
  );
  const targets = PACK_TARGETS.filter(({ dir }) => {
    if (!only) return true;
    const pkg = localPackages.find((item) => item.dir === dir);
    return only.has(pkg?.name) || only.has(dir);
  });
  if (targets.length === 0) {
    console.error(`--only 没有匹配任何打包目标：${[...(only ?? [])].join(", ")}`);
    process.exit(1);
  }

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "verify-pack-"));
  try {
    for (const { dir: pkgDir, seed } of targets) {
      const abs = path.resolve(pkgDir);
      let tgzName;
      try {
        const { stdout } = await execFileAsync(
          "pnpm",
          ["pack", "--pack-destination", tmp],
          // CLI 包 runtime 含数万文件，pnpm pack 会把完整文件清单打到 stdout
          { cwd: abs, maxBuffer: 512 * 1024 * 1024 }
        );
        tgzName = stdout.trim().split("\n").pop();
      } catch (err) {
        fail(pkgDir, `pnpm pack 失败: ${String(err).slice(0, 200)}`);
        continue;
      }

      // pnpm 可能输出绝对路径（--pack-destination 为绝对路径时）
      const tgz = path.isAbsolute(tgzName) ? tgzName : path.join(tmp, tgzName);
      const { files, symlinks, manifest } = await inspectTarball(tgz, abs);
      const name = manifest.name ?? pkgDir;
      const fileSet = new Set(files);

      // 独立版本守卫：pnpm pack 必须已把 workspace: 改写为 semver 范围；且内部
      // 依赖范围必须能满足工作区当前版本（防 pin 死旧版本 / 非法范围发上线）。
      const protocolLeaks = findWorkspaceProtocolDependencies(manifest);
      if (protocolLeaks.length > 0) {
        fail(
          name,
          `发布 manifest 仍含 workspace: 协议依赖：${protocolLeaks
            .map((item) => `${item.field}.${item.name}=${item.range}`)
            .join("，")}`
        );
      }
      const unsatisfied = findUnsatisfiedInternalDependencies(
        manifest,
        localVersions
      );
      if (unsatisfied.length > 0) {
        fail(
          name,
          `内部依赖范围与工作区版本不匹配：${unsatisfied.join("；")}`
        );
      }

      // 应用包：`dependencies` 必须**精确等于运行期真外部依赖**（从服务端产物扫描）。
      // 两个方向都会出真实故障：
      //   - 漏声明 → 安装态 `require` MODULE_NOT_FOUND（历史上 ajv 靠别的应用的
      //     幽灵树偶然供给）；
      //   - 幽灵声明 → 安装器多下载/多解析，并把内联掉的三方包拖进 peer 冲突。
      // 发布脚本（publish-packages.mjs）会按同一推导重写 tarball 清单，这里提前拦住漂移。
      if (pkgDir.startsWith("packages/apps/")) {
        let derived;
        try {
          derived = await deriveRuntimeDependencies(path.resolve(pkgDir));
        } catch (err) {
          fail(
            name,
            `无法从构建产物推导运行期依赖（${err instanceof Error ? err.message : String(err)}）`
          );
          continue;
        }
        if (derived.missing.length > 0) {
          fail(
            name,
            `运行期外部依赖未声明：${derived.missing.join(", ")}（安装态会报 MODULE_NOT_FOUND）`
          );
        }
        // 发布清单会由 publish-packages.mjs 按同一推导**重写**（剥掉构建期内联的
        // 幽灵声明），因此这里只需保证：源清单覆盖运行期真外部（重写只做减法，
        // 不做加法——否则发布会悄悄装上 tarball 里没声明的包）。
        const declared = Object.keys(manifest.dependencies ?? {});
        const notDeclared = Object.keys(derived.dependencies).filter(
          (d) => !declared.includes(d)
        );
        if (notDeclared.length > 0) {
          fail(
            name,
            `运行期真外部依赖未在源清单声明：${notDeclared.join(", ")}（发布重写只做减法，会漏掉它们）`
          );
        }
        // 内联/外置双源：应用内联了一份，runtime 里还有一份（两份状态不共享）
        const runtimeNm = path.join(
          path.resolve("packages/ginkgo-cli"),
          "runtime",
          "node_modules"
        );
        try {
          const dual = await detectDualSource(path.resolve(pkgDir), derived.externals, runtimeNm);
          if (dual.length > 0) {
            console.log(
              `     ⚠️  ${name}: 双源依赖 ${dual.join(", ")}（产物内联 + runtime 各一份，状态不共享；W2 Tier 规则落地后清零）`
            );
          }
        } catch {
          // 组装产物缺失时跳过（该场景已由上方 derive 报错覆盖）
        }

        if (derived.dropped.length > 0) {
          console.log(
            `     ℹ️  ${name}: 发布时剥掉 ${derived.dropped.length} 个构建期内联声明（${derived.dropped
              .slice(0, 4)
              .join(", ")}${derived.dropped.length > 4 ? "…" : ""}）`
          );
        }
      }

      // 种子文件不得携带本机数据/凭据（CLI 包才含 seeds/，其余包扫描结果为空）
      for (const offender of scanSeedSafety(tgz, abs)) {
        fail(name, `种子文件携带本机数据或凭据——${offender}`);
      }

      // npm registry 对含符号链接的 tarball 直接 415 拒收，必须在本地拦住
      if (symlinks.length > 0) {
        fail(
          name,
          `tarball 含 ${symlinks.length} 个符号链接，npm registry 会拒收（如 ${symlinks[0]}）；` +
            `需在打包前物化软链（scripts/assemble-cli.mjs 已处理 runtime，其余包检查构建产物）`
        );
      }

      // 种子形态应用刻意 private（不走 npm 发布，CLI 种子 tarball 物理分发，
      // 见 published-packages.mjs SEED_PACKAGES）——其余质量门禁与发布包同标准
      if (manifest.private && !seed) fail(name, "含 private: true，npm 会拒绝发布");
      if (!manifest.license) fail(name, "缺少 license");
      if (!manifest.engines?.node) fail(name, "缺少 engines.node");
      if (!fileSet.has("README.md")) fail(name, "tarball 缺 README.md");
      if (!fileSet.has("LICENSE")) fail(name, "tarball 缺 LICENSE");

      if (manifest.bin) {
        // npm 规范允许 bin 为字符串（单命令包，命令名取包名末段）；
        // Object.entries 对字符串会按字符迭代产生误报，先归一化为对象。
        const binMap =
          typeof manifest.bin === "string"
            ? { [String(manifest.name ?? "").split("/").pop() || "cli"]: manifest.bin }
            : manifest.bin;
        // CLI 工具包：校验 bin 入口文件是否存在
        for (const [cmd, binTarget] of Object.entries(binMap)) {
          const rel = String(binTarget).replace(/^\.\//, "");
          if (!fileSet.has(rel)) fail(name, `bin ${cmd} 指向 ${rel}，但 tarball 内不存在`);
        }
        // 声明了 runtime 目录的分发包：runtime/server.js 与 seeds 必须真实在 tarball 内。
        // runtime 由 scripts/assemble-cli.mjs 组装且被 gitignore——CI 干净 checkout 上
        // 不跑 assemble 就发布，会打出一个只有 bin 壳的坏包，这里作为硬闸拦住。
        if (Array.isArray(manifest.files) && manifest.files.includes("runtime")) {
          if (!fileSet.has("runtime/server.js")) {
            fail(name, "tarball 缺 runtime/server.js（发布前需跑 pnpm cli:assemble）");
          }
          const hasSeeds = [...fileSet].some(
            (f) => f.startsWith("seeds/") && f.endsWith(".json")
          );
          if (!hasSeeds) fail(name, "tarball 缺少 seeds/*.json 种子配置");
          // 种子应用链路（Phase 4）：tarball + manifest 必须随包分发，缺一即
          // 首启没有任何应用
          if (!fileSet.has("seeds/apps/manifest.json")) {
            fail(name, "tarball 缺少 seeds/apps/manifest.json（种子应用清单，Phase 4 预装链路）");
          }
          const seedTarballs = [...fileSet].filter(
            (f) => f.startsWith("seeds/apps/") && f.endsWith(".tgz")
          );
          if (seedTarballs.length === 0) {
            fail(name, "tarball 缺少 seeds/apps/*.tgz（种子应用 tarball，Phase 4 预装链路）");
          }
          // 清单一致性（真校验而非"文件存在"）：每个 tarball 的 sha256 与版本
          // 必须与 manifest 一致，且 manifest 覆盖全部 .tgz——否则一次陈旧的
          // assemble 产物能带着旧版本/旧哈希发出去，首启校验失败或版本漂移。
          const seedManifestRaw = await fs.readFile(
            path.join(pkgDir, "seeds/apps/manifest.json"),
            "utf-8"
          ).catch(() => null);
          const seedManifest = seedManifestRaw ? JSON.parse(seedManifestRaw) : null;
          if (!seedManifest || !Array.isArray(seedManifest.apps)) {
            fail(name, "seeds/apps/manifest.json 不可解析（apps 数组缺失）");
          } else {
            const listed = new Set();
            for (const seedApp of seedManifest.apps) {
              if (!seedApp.package || !seedApp.file || !seedApp.sha256) {
                fail(name, `种子清单条目缺字段：${JSON.stringify(seedApp).slice(0, 120)}`);
                continue;
              }
              listed.add(`seeds/apps/${seedApp.file}`);
              if (!fileSet.has(`seeds/apps/${seedApp.file}`)) {
                fail(name, `种子清单引用 ${seedApp.file}，但 tarball 内不存在`);
                continue;
              }
              const content = await fs.readFile(path.join(pkgDir, "seeds/apps", seedApp.file));
              const actual = crypto.createHash("sha256").update(content).digest("hex");
              if (actual !== seedApp.sha256) {
                fail(
                  name,
                  `种子 ${seedApp.id} sha256 与清单不符（清单 ${seedApp.sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…；重跑 pnpm cli:assemble）`
                );
              }
            }
            for (const tgz of seedTarballs) {
              if (!listed.has(tgz)) {
                fail(name, `seeds/apps 下有清单未登记的 tarball：${tgz}`);
              }
            }
          }
        }
      } else {
        // 库包：校验 exports 规范
        if (!manifest.exports || typeof manifest.exports !== "object") {
          fail(name, "tarball 缺少 exports（publishConfig 未生效？）");
        }

        // 每个发布出口的目标必须真实存在于 tarball 内
        for (const [sub, target] of Object.entries(manifest.exports ?? {})) {
          const js = typeof target === "string" ? target : target.import;
          const rel = js.replace(/^\.\//, "");
          if (!fileSet.has(rel)) fail(name, `出口 ${sub} 指向 ${rel}，但 tarball 内不存在`);
          const dts = typeof target === "string" ? null : target.types;
          if (dts && !fileSet.has(dts.replace(/^\.\//, ""))) {
            fail(name, `出口 ${sub} 的类型 ${dts} 不存在`);
          }
        }

        // 应用包刻意不发布根入口（根入口内联客户端组件），其余包必须有 "."
        const isApp = ROOTLESS.has(name);
        if (isApp && manifest.exports?.["."]) {
          fail(name, '应用包不应暴露根入口 "."（会带来 RSC 边界问题）');
        }
        if (!isApp && !manifest.exports?.["."]) {
          fail(name, '缺少根出口 "."');
        }
      }
      if (manifest.main && !fileSet.has(manifest.main.replace(/^\.\//, ""))) {
        fail(name, `main 指向 ${manifest.main}，但 tarball 内不存在`);
      }

      if (!failures.some((f) => f.startsWith(name))) {
        console.log(
          `✅ ${name.padEnd(26)} v${manifest.version} 出口 ${Object.keys(manifest.exports ?? {}).length} 个，${files.length} 个文件${seed ? "（种子形态，不发布）" : ""}`
        );
      }
    }
  } finally {
    if (!process.argv.includes("--keep")) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    } else {
      console.log(`\n[--keep] tarball 保留在 ${tmp}`);
    }
  }

  if (failures.length > 0) {
    console.error(`\n❌ 打包校验失败 ${failures.length} 项：`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log("\n全部打包校验通过。");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

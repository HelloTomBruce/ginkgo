#!/usr/bin/env node
/**
 * 发布后冒烟：在临时工程里从**公网 registry** 安装整条链，验证真实消费者视角。
 *
 * 为什么必须做：本地 tarball 冒烟发现不了"发上去少了文件 / 出口指向不存在路径 /
 * 依赖版本没发"。0.1.0 发布时就出现过两个包传播未就绪导致的 E404。
 *
 * 用法：
 *   node scripts/smoke-published.mjs --from-pack       # 验证本地待发布产物（发布前，默认全部发布包+种子）
 *   node scripts/smoke-published.mjs --from-pack --only @ginkgolab/llm,@ginkgolab/cli
 *   node scripts/smoke-published.mjs --only @ginkgolab/llm   # 验证 registry 上各包当前版本（发布后）
 * 说明：独立版本下不再有统一 --version；每个包按自己的 package.json 版本解析。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { PUBLISH_LAYERS, SEED_PACKAGES } from "./published-packages.mjs";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));

// 单一事实来源：与 bump / release 校验 / 打包校验 / 发布共用 published-packages.mjs。
// 此前本文件自带一份硬编码副本、漏了 diagram/web——冒烟覆盖面静默缩水，且依赖
// 它们的包在 --from-pack 模式下必然 ETARGET（本地没打它的 tarball）。
const PACKAGE_DIRS = PUBLISH_LAYERS.flat();
// 种子形态应用（private 不发布，CLI 种子 tarball 分发）：仅 --from-pack 模式覆盖
const SEED_DIRS = SEED_PACKAGES;

const CLI_PACKAGE = "@ginkgolab/cli";

/** 包名 + 版本 → registry tarball 直链 */
function tarballUrl(name, version) {
  const registry = (process.env.SMOKE_REGISTRY || "https://registry.npmjs.org").replace(/\/$/, "");
  const bare = name.split("/").pop();
  return `${registry}/${name}/-/${bare}-${version}.tgz`;
}

/**
 * 等待 registry 就绪：以 **tarball 直链 200** 为准，而不是 `npm view`。
 *
 * 为什么：npm 对大包（CLI 约 60MB / 1.6 万文件）有 validating 阶段——上传成功、
 * publish 回执 ✅，但 packument 元数据要等验证完才更新，期间 `npm view` 查不到、
 * tarball 也 404。用 `npm view` 判断会把「还在验证」误判为「没发上去」，
 * 进而重跑发布（重跑又会因版本已存在而假失败）。tarball 直链 200 是唯一可靠信号。
 */
async function waitForAvailability(specs) {
  const timeoutMs = Number(process.env.SMOKE_WAIT_TIMEOUT_MS ?? 300_000);
  const intervalMs = Number(process.env.SMOKE_WAIT_INTERVAL_MS ?? 8_000);
  const deadline = Date.now() + timeoutMs;
  let pending = [...specs];

  while (Date.now() < deadline) {
    const missing = [];
    for (const { name, version } of pending) {
      try {
        const res = await fetch(tarballUrl(name, version), { method: "HEAD" });
        if (res.status !== 200) missing.push({ name, version });
      } catch {
        missing.push({ name, version });
      }
    }
    if (missing.length === 0) return;
    console.log(
      `  等待 registry 就绪（已等 ${Math.round((Date.now() - (deadline - timeoutMs)) / 1000)}s）：` +
        `${missing.length} 个包尚不可见（${missing
          .slice(0, 3)
          .map(({ name, version }) => `${name}@${version}`)
          .join(", ")}${missing.length > 3 ? " …" : ""}）`
    );
    pending = missing;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  // 大包 validating 可能持续较久：这通常是"上传成功但验证未完成"，不是发布失败。
  throw new Error(
    `等待 registry 就绪超时（${Math.round(timeoutMs / 1000)}s）：${pending
      .map(({ name, version }) => `${name}@${version}`)
      .join(", ")} 的 tarball 尚不可见。\n` +
      "  若 publish 步骤已成功，说明只是 npm validating/传播未完成（大包尤其慢）；稍后重跑即可（脚本会跳过已发布版本）。\n" +
      "  可通过 SMOKE_WAIT_TIMEOUT_MS 调大等待上限。"
  );
}

function readPkg(dir) {
  return JSON.parse(
    readFileSync(path.resolve(HERE, "..", dir, "package.json"), "utf8")
  );
}

/** 打包本地产物并用 tarball 安装（发布前的同一套检查）；dirs 由调用方给定
 *  （--from-pack 时含种子形态应用） */
async function packAll(packDir, dirs) {
  const tarballs = [];
  for (const dir of dirs) {
    const { stdout } = await execFileAsync(
      "pnpm",
      ["pack", "--pack-destination", packDir],
      // CLI 的 runtime 有 1.6 万文件，pnpm pack 会把完整清单打到 stdout，32MB 会溢出
      { cwd: path.resolve(HERE, "..", dir), maxBuffer: 512 * 1024 * 1024 }
    );
    const out = stdout.trim().split("\n").pop();
    tarballs.push(path.isAbsolute(out) ? out : path.join(packDir, out));
  }
  return tarballs;
}

/** 读取包目录的 dependencies + optionalDependencies 名单（闭包 BFS 用） */
function readDepNames(pkgDir) {
  const pkg = JSON.parse(
    readFileSync(path.resolve(HERE, "..", pkgDir, "package.json"), "utf8")
  );
  return Object.keys({
    ...(pkg.dependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  });
}

/**
 * 计算 pkgDir 对打包集内 @ginkgolab/* 的依赖闭包（BFS），返回本地 tarball 路径。
 *
 * 为什么需要：pnpm pack 把 `workspace:*` 重写为精确版本，发布前（--from-pack）
 * 这些版本在 registry 上不存在——独立 plugins 目录逐应用安装时兄弟依赖只能去
 * registry 解析，必然 ETARGET（0.2.1 bump 实测）。把闭包 tarball 与应用一起
 * 装入，arborist 用在树节点满足精确版本依赖，与主安装（全量 tarball 同装，
 * 已验证）同机制。打包集外的依赖（外部生态 / registry 已发布）原样走 registry。
 */
async function siblingClosureFor(pkgDir, { targetDirs, targetNames, tarballByName }) {
  const out = [];
  const visited = new Set();
  const queue = readDepNames(pkgDir);
  while (queue.length > 0) {
    const name = queue.shift();
    if (visited.has(name)) continue;
    visited.add(name);
    const tarball = tarballByName.get(name);
    if (!tarball) continue;
    out.push(tarball);
    const idx = targetNames.indexOf(name);
    if (idx >= 0) queue.push(...readDepNames(targetDirs[idx]));
  }
  return out;
}

/**
 * 验证 CLI 分发包：bin 可执行 + 版本正确 + 本平台原生依赖已装上。
 *
 * 这是此前冒烟的真实盲区——脚本只 import 库包出口，CLI 不在清单里，
 * 于是「发布后冒烟全绿」并不能证明 CLI 装得上、跑得起来。
 */
async function verifyCli(dir, version) {
  const cliBin = path.join(dir, "node_modules", ".bin", "ginkgo");
  try {
    await fs.access(cliBin);
  } catch {
    throw new Error(`${CLI_PACKAGE}：安装后未生成 bin（node_modules/.bin/ginkgo 不存在）`);
  }

  const { stdout } = await execFileAsync(cliBin, ["version"], { maxBuffer: 8 * 1024 * 1024 });
  const printed = stdout.trim();
  // 独立版本下 CLI 也按自己的 package.json 版本比对（--from-pack 与 registry 一致）
  if (printed !== `v${version}`) {
    throw new Error(`${CLI_PACKAGE}：ginkgo version 输出 ${printed}，期望 v${version}`);
  }
  if (!/^v\d+\.\d+\.\d+/.test(printed)) {
    throw new Error(`${CLI_PACKAGE}：ginkgo version 输出异常：${printed}`);
  }
  console.log(`  ✅ ${CLI_PACKAGE} bin 可执行（${printed}）`);

  // 原生依赖按平台分发：至少本平台的 duckdb 二进制应被装上，否则 duckdb 能力不可用
  const platformSuffix = `${process.platform === "win32" ? "win32" : process.platform}-${process.arch}`;
  const duckdbNative = path.join(dir, "node_modules", "@duckdb", `node-bindings-${platformSuffix}`);
  if (!(await pathExists(duckdbNative))) {
    throw new Error(
      `${CLI_PACKAGE}：本平台原生依赖未安装（缺 @duckdb/node-bindings-${platformSuffix}），` +
        `DuckDB 能力将不可用——检查 optionalDependencies 是否覆盖该平台`
    );
  }
  console.log(`  ✅ ${CLI_PACKAGE} 本平台原生依赖就绪（@duckdb/node-bindings-${platformSuffix}）`);
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 插件语境冒烟（2026-12 新增，D2 门禁）：安装形态应用（dist/install.js 存在）
 * 在「plugins 目录」里的宿主视角加载验证。
 *
 * 为什么必须做：库包冒烟在包目录内 import 出口，覆盖不了 plugins 目录的解析
 * 语境——裸包名 require + 传递的 @ginkgolab/* 依赖能否从 registry 真实落地。
 * 实例：app-ppt 的 install.js external 依赖 @ginkgolab/diagram，而用户 plugins
 * 安装树缺失该包 → 宿主每次启动期应用载入失败（库包冒烟全程全绿）。
 *
 * 方法：逐应用在独立 plugins 目录 `npm i <tarball|name@ver>`（顺带验证增量
 * 安装的依赖树调和），然后裸名 import（宿主 resolveInstalledPackage 同语义）。
 */
async function verifyPluginsContext(entries, npmCache) {
  if (entries.length === 0) {
    console.log("  （无安装形态应用，跳过插件语境冒烟）");
    return;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "smoke-plugins-"));
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify(
      { name: "ginkgo-plugins-smoke", private: true, dependencies: {} },
      null,
      2
    )
  );
  // 种子数据源（最小 sqlite 源，node:sqlite 内置零外部依赖）：数据源零硬编码
  // 红线要求工具面由用户配置驱动——「干净目录安装 → getTools 含数据源工具」
  // 的验收前提是「用户已配置数据源」，故冒烟自备 GINKGO_HOME 种子配置。
  const configDir = path.join(dir, "config");
  await fs.mkdir(configDir, { recursive: true });
  await fs.writeFile(
    path.join(configDir, "datasources.json"),
    JSON.stringify(
      {
        sources: [
          {
            id: "smoke-sqlite",
            name: "Smoke SQLite",
            kind: "db",
            dbType: "sqlite",
            connectionString: ":memory:",
            enabled: true,
          },
        ],
      },
      null,
      2
    )
  );
  const env = {
    ...process.env,
    npm_config_cache: npmCache,
    // 存储根锚定到 plugins 冒烟目录：应用包 storage 契约（GINKGO_HOME）据此
    // 读到上面的种子数据源配置，与宿主生产语境同构
    GINKGO_HOME: dir,
  };
  console.log(`插件语境冒烟：${dir}（${entries.length} 个安装形态应用）`);
  try {
    for (const { name, spec, siblings } of entries) {
      // --from-pack：连同兄弟闭包 tarball 一起装（发布前 registry 上还没有
      // 本版本号，见 siblingClosureFor 注释）；--version（发布后）siblings
      // 为空，传递依赖按真实消费者语义从 registry 落地
      await execFileAsync(
        "npm",
        ["install", spec, ...(siblings ?? []), "--save", "--no-audit", "--no-fund"],
        { cwd: dir, maxBuffer: 256 * 1024 * 1024, env }
      );
      // 裸名加载 = 宿主 resolveInstalledPackage 同语义；断言 manifest 形态 +
      // server.getTools 可调（安装形态工具必须随定义自带）+ analytics 领域
      // 断言（数据源工具装配 + 动作网关）——单一应用模型迁移 Phase 1/2 验收
      const probe = [
        `import('${name}').then(async m => {`,
        `  const pkg = m.default ?? m;`,
        `  if (!pkg || !pkg.manifest || !pkg.manifest.id) throw new Error('非法应用包：manifest.id 缺失');`,
        `  let note = '';`,
        `  if (typeof pkg.server?.getTools === 'function') {`,
        `    const tools = await pkg.server.getTools({ sessionId: 'smoke-plugins', mode: 'execute' });`,
        `    const keys = Object.keys(tools ?? {});`,
        `    if (keys.length === 0) throw new Error('server.getTools 返回空工具集');`,
        `    note = '，getTools 可调（' + keys.length + ' 个工具）';`,
        `    if (pkg.manifest.id === 'analytics') {`,
        `      const dataTools = keys.filter(k => k.startsWith('smoke-sqlite'));`,
        `      if (dataTools.length === 0) throw new Error('analytics 安装形态 getTools 不含数据源工具（种子 sqlite 源应装配）: ' + keys.join(','));`,
        `      note += '，含数据源工具 ' + dataTools.join('/');`,
        `    }`,
        `  }`,
        `  if (pkg.manifest.id === 'analytics' && typeof pkg.server?.dispatchAction === 'function') {`,
        `    const verdict = await pkg.server.dispatchAction('preview_query', {});`,
        `    if (!verdict || typeof verdict !== 'object') throw new Error('dispatchAction 未返回结构化结果');`,
        `    note += '，dispatchAction 可调';`,
        `  }`,
        `  console.log('  ✅ ${name} 裸名加载 OK（id=' + pkg.manifest.id + note + '）');`,
        `}).catch(e => { console.error('  ❌ ' + (e.code || '') + ' ' + String(e.message).split('\\n')[0]); process.exit(1); })`,
      ].join("\n");
      await execFileAsync("node", ["-e", probe], {
        cwd: dir,
        maxBuffer: 4 * 1024 * 1024,
        env,
      });
    }
  } catch (err) {
    const detail = String(err.stderr || err.stdout || err.message).slice(-1200);
    throw new Error(`插件语境冒烟失败：${detail}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(`  ✅ 插件语境冒烟通过`);
}

async function main() {
  const fromPack = process.argv.includes("--from-pack");
  if (process.argv.includes("--version")) {
    console.error(
      "已停止支持统一 --version：独立版本下每个包按自己的 package.json 版本验证；" +
        "请用 --only 指定包（逗号分隔），或直接使用 --from-pack。"
    );
    process.exit(1);
  }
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
  if (only && only.size === 0) {
    console.error("--only 需要包名或包目录（逗号分隔）");
    process.exit(1);
  }

  const selectedDirs = PACKAGE_DIRS.filter((dir) => {
    if (!only) return true;
    const pkg = readPkg(dir);
    return only.has(pkg.name) || only.has(dir);
  });
  if (selectedDirs.length === 0) {
    console.error(`--only 没有匹配任何可发布包：${[...only].join(", ")}`);
    process.exit(1);
  }
  // 种子只在 --from-pack 且显式/全量时加入（私有包不能从 registry 安装）
  const includeSeeds =
    fromPack && (process.argv.includes("--include-seeds") || !only);

  const targetDirs = includeSeeds ? [...selectedDirs, ...SEED_DIRS] : selectedDirs;
  const targetPkgs = targetDirs.map((dir) => ({ dir, ...readPkg(dir) }));
  const targetNames = targetPkgs.map((pkg) => pkg.name);
  const selectedPkgs = targetPkgs.filter((pkg) => selectedDirs.includes(pkg.dir));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "smoke-published-"));
  console.log(`临时工程：${dir}`);

  // 安装形态应用（dist/install.js 存在）：插件语境冒烟的对象
  const installFormEntries = targetPkgs
    .map((pkg, i) => ({ ...pkg, index: i }))
    .filter(({ dir: pkgDir }) =>
      existsSync(path.resolve(HERE, "..", pkgDir, "dist", "install.js"))
    )
    .map(({ index, name, version }) => ({
      name,
      spec: fromPack ? null : `${name}@${version}`, // from-pack 模式在拿到 tarball 路径后回填
      index,
    }));
  console.log(
    `安装 ${selectedPkgs.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ")} + react@19 …`
  );

  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "smoke", private: true, type: "module" }, null, 2)
  );

  let installSpecs;
  if (fromPack) {
    const packDir = path.join(dir, "packs");
    await fs.mkdir(packDir, { recursive: true });
    installSpecs = await packAll(packDir, targetDirs);
    console.log(`已打包 ${installSpecs.length} 个本地 tarball`);
    // 兄弟闭包映射：tarball 产物顺序与 targetDirs/targetNames 一一对应
    const tarballByName = new Map(
      installSpecs.map((tarball, i) => [targetNames[i], tarball])
    );
    for (const entry of installFormEntries) {
      entry.siblings = await siblingClosureFor(targetDirs[entry.index], {
        targetDirs,
        targetNames,
        tarballByName,
      });
    }
  } else {
    await waitForAvailability(
      selectedPkgs.map(({ name, version }) => ({ name, version }))
    );
    installSpecs = selectedPkgs.map(({ name, version }) => `${name}@${version}`);
  }

  for (const entry of installFormEntries) {
    entry.spec = fromPack ? installSpecs[entry.index] : entry.spec;
  }

  // 独立 npm cache：避免受开发机 ~/.npm 残留（root-owned 文件导致 EPERM）影响，
  // 也让 CI 与本机行为一致
  const npmCache = path.join(dir, "npm-cache");
  await fs.mkdir(npmCache, { recursive: true });

  try {
    await execFileAsync(
      "npm",
      ["install", ...installSpecs, "react@19", "react-dom@19", "--no-audit", "--no-fund"],
      { cwd: dir, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, npm_config_cache: npmCache } }
    );
  } catch (err) {
    console.error("安装失败（某包未发布或 registry 传播未就绪）：");
    console.error(String(err.stderr || err.stdout || err.message).slice(-2500));
    process.exit(1);
  }

  const child = path.join(dir, "smoke.mjs");
  await fs.copyFile(path.join(HERE, "smoke-published.child.mjs"), child);

  try {
    const { stdout } = await execFileAsync(
      "node",
      [child],
      // SMOKE_INCLUDE_SEEDS：种子形态应用只在 --from-pack 模式的安装集里，
      // 子脚本据此跳过其检查（registry 模式装不到 general）；
      // SMOKE_PACKAGES：只验证本次选中的包（选择性发布时避免检查未安装的包）
      {
        cwd: dir,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          SMOKE_INCLUDE_SEEDS: includeSeeds ? "1" : "",
          SMOKE_PACKAGES: JSON.stringify(targetNames),
        },
      }
    );
    console.log(stdout.trim());
    // 库包出口验证通过后再验 CLI（bin 型，不走 import）
    const cliPkg = targetPkgs.find((pkg) => pkg.name === CLI_PACKAGE);
    if (cliPkg) {
      await verifyCli(dir, cliPkg.version);
    } else {
      console.log(`（未选择 ${CLI_PACKAGE}，跳过 CLI bin 验证）`);
    }
    // 插件语境冒烟（安装形态应用，2026-12 新增 D2 门禁）
    await verifyPluginsContext(
      // 保留 siblings：--from-pack 模式逐应用安装必须连同本地闭包 tarball
      // （发布前 registry 上没有本版本号，见 siblingClosureFor 注释）
      installFormEntries.map(({ name, spec, siblings }) => ({ name, spec, siblings })),
      npmCache
    );
  } catch (err) {
    console.log(String(err.stdout ?? "").trim());
    console.error("\n❌ 发布后冒烟存在失败项");
    console.error(String(err.message ?? err));
    process.exit(1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  console.log(
    `\n✅ 冒烟通过：${targetPkgs.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ")}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

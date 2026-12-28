#!/usr/bin/env node
// dev 模式的 npm 形态应用装配（领域中立，对所有非内置应用生效）：
//   pnpm pack → tar 解包 → plugins/node_modules 物理安装 + workspace dist 桩。
//
// 为什么不走 npm install：plugins 目录里的 npm install 会
//   ① 把 package.json 未声明的其他已装应用当 extraneous 剪枝（误伤兄弟应用）；
//   ② 把 @ginkgolab/* 依赖从 registry 拉成已发布旧版（开发态新导出缺失直接崩）。
// tar 解包零剪枝、零 registry 依赖；@ginkgolab/* 依赖由「最新 dist 物理桩」提供。
//
// 真实安装（生产/分发）仍走宿主标准安装器（npm install + 两段握手），本脚本
// 只是 dev 便利设施，pnpm dev 前自动执行，单应用失败不阻断启动（fail-soft）。
//
// 用法：node scripts/dev-install-apps.mjs [appId ...]   # 缺省 = config 里全部非内置应用
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const ginkgoHome = process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
// 仓库内 dev 约定：无显式 GINKGO_HOME/GINKGO_DATA_DIR 时按仓库根（pnpm dev 后续经
// with-local-storage 包装让宿主也落仓库根）；GINKGO_HOME 指向仓库外 = 安装形态演练
const storageRoot = ginkgoHome ? path.resolve(ginkgoHome) : repoRoot;
const pluginsDir = path.join(storageRoot, "plugins");
const appsConfigFile = path.join(storageRoot, "config", "apps.json");
const pnpmStore = path.join(repoRoot, "node_modules", ".pnpm");
const log = (msg) => console.log(`[dev-apps] ${msg}`);
const warn = (msg) => console.warn(`[dev-apps] ⚠ ${msg}`);

// ---------- F4：失败指引（research 清单）----------
// 本脚本失败会经 pnpm dev 的 && 链中断整个 dev 启动，而 Next 的报错输出会把
// 排查引向错误方向——失败时显式指路（保持非零退出，不吞错）。
// 必须最先注册：主体全是同步 API，异常一旦先于注册发生，处理器就是死代码。
process.on("uncaughtException", (err) => {
  console.error("\n[dev] 应用装配失败（pnpm dev 链条的第一段）——这就是 dev 没起来的原因。");
  console.error("[dev] 排查：单独运行 node scripts/dev-install-apps.mjs 看完整错误；");
  console.error("[dev] 常见原因：外仓路径不存在 / tarball 安装失败 / plugins 目录权限。\n");
  console.error(err?.stack || err);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  console.error("\n[dev] 应用装配失败（Promise 拒绝）——同上排查。");
  console.error(err?.stack || err);
  process.exit(1);
});
const onlyArg = process.argv.slice(2);

// ---------- 仓库根 dev 短路：应用全走 dev 源码通道，plugins 装配纯冗余 ----------
// 仅非 production（isDevWorkspaceSource 与宿主同源判定）且未显式指定 appId 时短路。
// 显式参数（app-video 的 dev:install）仍执行装配；NODE_ENV=production 仓库根仍需
// 安装形态（dev 源码通道关闭），不能短路。
if (storageRoot === repoRoot && onlyArg.length === 0 && process.env.NODE_ENV !== "production") {
  log("仓库根 dev：应用走 dev 源码通道（workspaceAppsDev），跳过 plugins 装配");
  process.exit(0);
}

// ---------- plugins 目录与 config（fail-soft：存储根不可写时降级跳过，不阻断 pnpm dev） ----------
try {
  mkdirSync(pluginsDir, { recursive: true });
  const pluginsPkgFile = path.join(pluginsDir, "package.json");
  if (!existsSync(pluginsPkgFile)) {
    writeFileSync(
      pluginsPkgFile,
      JSON.stringify({ name: "ginkgo-plugins", description: "Ginkgo dynamic installed plugins and apps", private: true, version: "0.0.0", dependencies: {} })
    );
  }
} catch (err) {
  warn(`plugins 目录初始化失败（${err.message}），跳过 dev 装配`);
  process.exit(0);
}

// ---------- 目标应用：config 里非种子、package 指向 workspace 包 ----------
// 种子应用（seeded / legacy builtin）在 dev 走 workspace 源码通道
// （workspaceAppsDev），不需要 plugins 快照。
let config = { apps: [] };
try {
  config = JSON.parse(readFileSync(appsConfigFile, "utf8"));
} catch (err) {
  if (err && err.code === "ENOENT") {
    // 首次运行尚无 config（应用以代码内种子兜底，见 defaultAppsConfig）：不是错误
    log(`尚无 ${path.relative(storageRoot, appsConfigFile)}（首次运行），跳过装配`);
  } else {
    warn(`config/apps.json 读取/解析失败（${err && err.message ? err.message : err}），跳过装配`);
  }
  process.exit(0);
}
if (!config || typeof config !== "object" || !Array.isArray(config.apps)) {
  warn("config/apps.json 形态非法（缺少 apps 数组），跳过装配");
  process.exit(0);
}
const isSeeded = (a) => a.seeded === true || a.builtin === true;
const isSafeId = (id) => typeof id === "string" && /^[a-z0-9_-]{1,64}$/.test(id);
const isSafePackage = (pkg) => typeof pkg === "string" && /^@ginkgolab\/[a-z0-9-]+$/.test(pkg);
const targets = (config.apps ?? []).filter(
  (a) =>
    isSafeId(a?.id) &&
    !isSeeded(a) &&
    isSafePackage(a.package) &&
    (onlyArg.length === 0 || onlyArg.includes(a.id))
);
if (targets.length === 0) {
  log("无非内置 workspace 应用需要装配，跳过");
  process.exit(0);
}

// ---------- 工具 ----------
const sh = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { stdio: "pipe", encoding: "utf8", ...opts });

/** .pnpm 存储里找真实安装并软链（保留其自身依赖的 .pnpm 解析语义） */
function linkStoreDep(nodeModulesDir, pkgName) {
  if (existsSync(path.join(nodeModulesDir, pkgName))) return true;
  const dirName = pkgName.startsWith("@") ? pkgName.replace("/", "+") : pkgName;
  const hit = existsSync(pnpmStore)
    ? readdirSync(pnpmStore).find((d) => d.startsWith(`${dirName}@`))
    : undefined;
  if (!hit) return false;
  const real = path.join(pnpmStore, hit, "node_modules", pkgName);
  if (!existsSync(real)) return false;
  mkdirSync(path.dirname(path.join(nodeModulesDir, pkgName)), { recursive: true });
  cpSync(real, path.join(nodeModulesDir, pkgName), { recursive: true, dereference: true });
  return true;
}

/** 扫描 dist 的裸导入（排除 node 内置、相对路径、node: 前缀） */
function scanBareImports(distDir, found = new Set()) {
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    const full = path.join(distDir, entry.name);
    if (entry.isDirectory()) {
      scanBareImports(full, found);
      continue;
    }
    if (!entry.name.endsWith(".js")) continue;
    const text = readFileSync(full, "utf8");
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)"([^./\s"][^"\n]*)"/g)) {
      const spec = m[1];
      // 包名形态过滤：内容字符串里偶发的 `from "xxx"` 假导入（如 ","）直接忽略
      if (!/^[a-z@][a-z0-9._\-/@]*$/i.test(spec)) continue;
      if (!isBuiltin(spec) && !spec.startsWith("node:")) found.add(spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/"));
    }
  }
  return found;
}

// ---------- workspace dist 桩（递归覆盖 @ginkgolab/* 传递依赖） ----------
const stubbed = new Set();
/** 物理安装修复队列：npm install（闭包提升）会把未声明进 package.json 的
 *  已装目录当 extraneous 剪枝——队列在全部装配完成后重放，恢复被剪的兄弟应用 */
const repairQueue = [];

function materializeStub(wsName, target) {
  const wsDir = path.join(repoRoot, "packages", `ginkgo-${wsName.replace("@ginkgolab/", "")}`);
  const srcPkgFile = path.join(wsDir, "package.json");
  if (!existsSync(path.join(wsDir, "dist", "index.js")) || !existsSync(srcPkgFile)) {
    warn(`workspace 包 ${wsName}（${wsDir}）缺 dist，桩跳过——运行 pnpm --filter ${wsName} build`);
    return;
  }
  const realPkg = JSON.parse(readFileSync(srcPkgFile, "utf8"));
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(path.join(wsDir, "dist"), path.join(target, "dist"), { recursive: true });
  // exports 镜像真实包（子路径如 sandbox/prompt 也要可达）：src/<name>.ts → dist/<name>.js
  const mapExports = {};
  for (const [key, srcPath] of Object.entries(realPkg.exports ?? {})) {
    if (typeof srcPath !== "string") continue;
    mapExports[key] = key === "." ? "./dist/index.js" : srcPath.replace(/^\.\/src\//, "./dist/").replace(/\.ts$/, ".js");
  }
  writeFileSync(
    path.join(target, "package.json"),
    JSON.stringify({ name: realPkg.name, version: realPkg.version, type: "module", main: "./dist/index.js", exports: mapExports })
  );
  // 桩自身的运行期外部依赖（zod / ai / @ai-sdk/* / @modelcontextprotocol/sdk …）
  const externals = scanBareImports(path.join(target, "dist"));
  let missing = [];
  for (const dep of externals) {
    if (dep.startsWith("@ginkgolab/")) {
      ensureWorkspaceStub(dep);
      continue;
    }
    if (!linkStoreDep(path.join(target, "node_modules"), dep)) missing.push(dep);
  }
  if (missing.length > 0) warn(`桩 ${realPkg.name} 缺存储依赖：${missing.join(", ")}`);
  log(`桩 @ginkgolab/${wsName.replace("@ginkgolab/", "")} → ${path.relative(repoRoot, target)}`);
}

function ensureWorkspaceStub(pkgName) {
  if (stubbed.has(pkgName)) return;
  stubbed.add(pkgName);
  const target = path.join(pluginsDir, "node_modules", pkgName);
  materializeStub(pkgName, target);
  // 闭包提升的 npm install 可能剪掉本桩：记录修复闭包（重新物化）
  repairQueue.push(() => materializeStub(pkgName, target));
}

// ---------- 逐应用装配 ----------
for (const entry of targets) {
  const appDir = path.join(repoRoot, "packages", "apps", entry.package.replace("@ginkgolab/", ""));
  try {
    if (!existsSync(path.join(appDir, "package.json"))) {
      warn(`${entry.id}: workspace 目录不存在（${appDir}），跳过`);
      continue;
    }
    // dist 缺失或过期时自动补构建（失败不阻断 dev 启动）：过期判定 = 源码/package.json
    // 比 dist 新，防演练打包出内联旧 ai 版本的陈旧产物
    const latestMtime = (target) => {
      if (!existsSync(target)) return 0;
      const st = statSync(target);
      if (!st.isDirectory()) return st.mtimeMs;
      let newest = 0;
      for (const name of readdirSync(target)) {
        newest = Math.max(newest, latestMtime(path.join(target, name)));
      }
      return newest;
    };
    const distEntry = path.join(appDir, "dist", "install.js");
    const distMtime = latestMtime(path.join(appDir, "dist"));
    const sourceMtime = Math.max(
      latestMtime(path.join(appDir, "src")),
      existsSync(path.join(appDir, "package.json"))
        ? statSync(path.join(appDir, "package.json")).mtimeMs
        : 0
    );
    if (!existsSync(distEntry) || distMtime < sourceMtime) {
      log(`${entry.id}: ${existsSync(distEntry) ? "dist 过期" : "无 dist"}，先执行 pnpm build…`);
      const build = sh("pnpm", ["--filter", entry.package, "build"], { cwd: repoRoot });
      if (build.status !== 0) {
        warn(`${entry.id}: 构建失败，跳过本应用（${build.stderr?.slice(-200) || build.stdout?.slice(-200)}）`);
        continue;
      }
    }

    // pack（pnpm 会把 workspace:* 重写为真实版本）+ tar 解包。
    // --json 读回实际写入的 tarball 绝对路径——禁止按「前缀 startsWith +
    // 字典序」猜文件名：同名前缀应用（app-video vs app-video-pro）或中断
    // 残留的旧版本 tgz（1.10.0 字典序小于 1.9.0）都会装错包。
    const pack = sh("pnpm", ["pack", "--json", "--pack-destination", pluginsDir], { cwd: appDir });
    if (pack.status !== 0) {
      warn(`${entry.id}: pnpm pack 失败，跳过（${pack.stderr?.slice(-200)}）`);
      continue;
    }
    let tarball;
    try {
      // pnpm 10 起 --json 为多行 pretty JSON（且前置可能有告警行）：
      // 不能再按「行首为 { 的最后一行」切片（拿到的是残缺片段）。
      // 定位首个 "{" 解析到结尾，兼容 pnpm 9/10 两种输出形态。
      const start = pack.stdout.indexOf("{");
      if (start === -1) throw new Error("stdout 不含 JSON 输出");
      tarball = JSON.parse(pack.stdout.slice(start)).filename;
    } catch (err) {
      warn(`${entry.id}: pnpm pack --json 输出解析失败，跳过（${err.message?.slice(0, 120)}）`);
      continue;
    }
    if (!tarball || !existsSync(tarball)) {
      warn(`${entry.id}: pack 产物未找到，跳过`);
      continue;
    }
    // 插件树布局（GINKGO_PLUGINS_LAYOUT=flat 应急回退 → 旧扁平根）：
    // 默认 per-app 私有树（阶段 3a），应用本体与自身依赖都落 apps/<enc>/node_modules
    const flatLayout = process.env.GINKGO_PLUGINS_LAYOUT === "flat";
    const appNm = flatLayout
      ? path.join(pluginsDir, "node_modules")
      : path.join(pluginsDir, "apps", String(entry.package).replace(/[@/]/g, "_"), "node_modules");
    const target = path.join(appNm, entry.package);
    const extractTmp = path.join(pluginsDir, ".extract-tmp");
    rmSync(extractTmp, { recursive: true, force: true });
    mkdirSync(extractTmp, { recursive: true });
    const tar = sh("tar", ["-xzf", path.resolve(pluginsDir, tarball), "-C", extractTmp]);
    if (tar.status !== 0) {
      warn(`${entry.id}: tar 解包失败（${tar.stderr?.slice(-150)}），跳过`);
      continue;
    }
    rmSync(target, { recursive: true, force: true });
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(path.join(extractTmp, "package"), target, { recursive: true });
    rmSync(extractTmp, { recursive: true, force: true });

    // 修复闭包：闭包提升的 npm install 可能剪掉本应用的物理目录（extraneous），
    // 记录重解包步骤，装配末尾统一重放
    const tarballPath = path.resolve(pluginsDir, tarball);
    repairQueue.push(() => {
      const tmp = path.join(pluginsDir, `.repair-${entry.id}-${Date.now()}`);
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      const t = sh("tar", ["-xzf", tarballPath, "-C", tmp]);
      if (t.status !== 0) {
        warn(`${entry.id}: 修复重解包失败（${t.stderr?.slice(-120)}）`);
        return;
      }
      const t2 = path.join(appNm, entry.package);
      rmSync(t2, { recursive: true, force: true });
      mkdirSync(path.dirname(t2), { recursive: true });
      cpSync(path.join(tmp, "package"), t2, { recursive: true });
      rmSync(tmp, { recursive: true, force: true });
    });

    // 应用声明的第三方依赖从存储软链（@ginkgolab/* 与 zod 走桩/内联通道）
    const appPkg = JSON.parse(readFileSync(path.join(target, "package.json"), "utf8"));
    const missing = [];
    for (const [dep] of Object.entries(appPkg.dependencies ?? {})) {
      if (dep.startsWith("@ginkgolab/")) {
        ensureWorkspaceStub(dep);
        continue;
      }
      if (dep === "zod") continue; // tsup noExternal 已内联
      if (!linkStoreDep(appNm, dep)) missing.push(dep);
    }
    if (missing.length > 0) warn(`${entry.id}: 应用依赖未在 .pnpm 存储找到（不影响已内联项）：${missing.join(", ")}`);

    // 闭包缺失提升：嵌套 store 软链只拷包本体——自带传递依赖的重型包
    // （hyperframes 及其 acorn/esbuild/puppeteer-core 闭包等）会缺依赖直接崩。
    // 检测 = 嵌套包 dist 的裸导入在其嵌套 node_modules 与 plugins 根都找不到
    // → 该依赖提升到 plugins 根以 npm 正式安装（完整闭包 + --save 防剪枝）。
    // 幂等：已装则跳过；失败不阻断 dev 启动（能力缺失由健康检查浮出）。
    for (const [dep, spec] of Object.entries(appPkg.dependencies ?? {})) {
      if (dep.startsWith("@ginkgolab/") || dep === "zod") continue;
      const nestedDir = path.join(appNm, dep);
      if (!existsSync(nestedDir)) continue;
      const needed = scanBareImports(path.join(nestedDir, "dist"));
      const broken = [...needed].filter((d2) => {
        if (d2.startsWith("@ginkgolab/") || d2 === "zod" || isBuiltin(d2) || d2.startsWith("node:")) return false;
        return (
          !existsSync(path.join(nestedDir, "node_modules", d2)) &&
          !existsSync(path.join(appNm, d2)) &&
          !existsSync(path.join(pluginsDir, "node_modules", d2))
        );
      });
      if (broken.length === 0) continue;
      log(`${entry.id}: ${dep} 缺传递闭包（${broken.slice(0, 3).join(", ")}…），提升到 plugins 根 npm 安装…`);
      rmSync(path.join(appNm, dep), { recursive: true, force: true }); // 移除残缺嵌套副本，统一走根
      const inst = sh(
        "npm",
        ["install", "--no-audit", "--no-fund", "--loglevel=error", "--save", `${dep}@${spec}`],
        { cwd: pluginsDir, env: { ...process.env, npm_config_cache: path.join(pluginsDir, ".npm-cache") } }
      );
      if (inst.status !== 0) warn(`${entry.id}: ${dep} 提升安装失败：${inst.stderr?.slice(-150)}`);
    }

    // 应用 dist 的 @ginkgolab/* 传递依赖补桩（pack 后 dist 才是发布形态，重新扫描）
    for (const dep of scanBareImports(path.join(target, "dist"))) {
      if (dep.startsWith("@ginkgolab/")) ensureWorkspaceStub(dep);
    }
    log(`${entry.id} → ${path.relative(repoRoot, target)}（tar 物理安装）`);
  } catch (err) {
    warn(`${entry.id}: 装配异常（不阻断 dev 启动）：${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------- 物理安装修复重放：恢复被闭包提升 npm install 剪枝的兄弟目录 ----------
if (repairQueue.length > 0) {
  log(`重放物理安装修复（${repairQueue.length} 项，恢复被 npm 剪枝的应用/桩目录）…`);
  for (const fn of repairQueue) fn();
}

// 清理 pack 残留（.tgz 在修复重放完成后不再需要；下轮 pnpm dev 重新生成）
try {
  for (const f of readdirSync(pluginsDir)) {
    if (f.endsWith(".tgz")) rmSync(path.join(pluginsDir, f), { force: true });
  }
} catch {
  // 清理失败不影响主流程
}

process.exit(0);

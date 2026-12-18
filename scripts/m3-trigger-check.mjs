#!/usr/bin/env node
/**
 * M3 触发条件核查（docs/package-structure-remediation-plan.md P3 节）。
 *
 * 用途：外仓应用（app-analytics 等）发版内联后，运行本脚本输出各过渡行
 * 「可否移除」的判定报告，替代人工翻产物排查。判定依据是**实测产物**：
 *   - seeds tarball：packages/ginkgo-cli/seeds/apps/*.tgz（CLI 随版分发的种子应用）；
 *   - 已安装产物：<存储根>/plugins/<pkg>/（npm 安装形态落盘的应用）。
 *
 * 覆盖的过渡行（与 src/lib/apps/contractAllowlist.ts 一一对应）：
 *   1. "ai"           —— 外仓 app-analytics 已发布产物未内联 ai；
 *   2. "ajv" / "ajv-formats" —— 已发布/种子 app-general 产物仍外部依赖 ajv；
 *   3. datasources 根出口 re-export（certified/crossSource）—— 外仓产物是否
 *      仍经根入口导入（移除根 re-export 前必须确认全部改走子入口）。
 *
 * 单例移除（src/lib/datasources.ts）与 P3-⑥ 无静态判据，需外仓 release note
 * 确认「内联装配」后按 runbook 验收，本脚本只提示。
 *
 * 用法：node scripts/m3-trigger-check.mjs [--json]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath 处理 percent-encoding——路径含空格/非 ASCII 时
// new URL().pathname 会拿到 "My%20Code" 形态的编码路径
const repoRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const asJson = process.argv.includes("--json");

/** 存储根解析（与 src/lib/storagePaths.ts 契约一致：GINKGO_HOME > GINKGO_RESOLVED_HOME > cwd） */
function storageRoot() {
  return (
    process.env.GINKGO_HOME ??
    process.env.GINKGO_RESOLVED_HOME ??
    repoRoot
  );
}

const JS_EXT = new Set([".js", ".mjs", ".cjs", ".jsx"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist-cache"]);

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (JS_EXT.has(path.extname(e.name))) yield full;
  }
}

/** 扫描一个应用产物目录：外部 import 签名 + package.json 依赖声明 */
function scanArtifact(dir) {
  const hits = { ai: 0, ajv: 0, "ajv-formats": 0, dsRoot: 0, dsSubpath: 0 };
  // 静态 import/from + 动态 import() + require() 三种形态全覆盖。
  // 两个方向都要防误判：
  // - 裸包（ai/ajv/ajv-formats）允许深层子路径（import("ajv/dist/2019") 仍是外部使用）；
  // - datasources 根入口仅匹配裸包名后紧跟引号——@ginkgolab/datasources/adapters/ai
  //   等合法子路径不经过根出口，不计入（否则 M3-C 永远无法判定通过）。
  const re =
    /(?:from|import|require)\s*\(?\s*["']((?:ai|ajv|ajv-formats)(?:\/[^"']*)?|@ginkgolab\/datasources(?:\/(certified|crossSource))?)["']/g;
  for (const file of walk(dir)) {
    const src = fs.readFileSync(file, "utf-8");
    for (const m of src.matchAll(re)) {
      const spec = m[1];
      if (spec.startsWith("@ginkgolab/datasources")) {
        if (m[2]) hits.dsSubpath++;
        else hits.dsRoot++;
      } else {
        // 裸包含深层子路径（ajv/dist/2019 等）——归一化到包名计数
        const pkg = spec.split("/")[0];
        if (pkg in hits) hits[pkg]++;
      }
    }
  }
  let deps = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
    deps = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }).filter((d) =>
      ["ai", "ajv", "ajv-formats"].includes(d)
    );
  } catch {
    /* 无 package.json（裸 dist 目录）跳过 */
  }
  return { hits, declaredDeps: deps };
}

/** 收集待扫描的应用产物：seeds tarball 解包到临时目录 + 已安装 plugins */
function collectArtifacts() {
  const artifacts = [];
  const seedsDir = path.join(repoRoot, "packages/ginkgo-cli/seeds/apps");
  if (fs.existsSync(seedsDir)) {
    for (const tgz of fs.readdirSync(seedsDir).filter((f) => f.endsWith(".tgz"))) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "m3check-"));
      try {
        execFileSync("tar", ["-xzf", path.join(seedsDir, tgz), "-C", tmp], { stdio: "ignore" });
        const inner = fs.existsSync(path.join(tmp, "package"))
          ? path.join(tmp, "package")
          : tmp;
        artifacts.push({ source: `seeds:${tgz}`, dir: inner });
      } catch {
        artifacts.push({ source: `seeds:${tgz}`, dir: null, error: "解包失败" });
      }
    }
  }
  const pluginsDir = path.join(storageRoot(), "plugins");
  if (fs.existsSync(pluginsDir)) {
    for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const pkgDir = path.join(pluginsDir, entry.name);
      const dist = fs.existsSync(path.join(pkgDir, "dist")) ? path.join(pkgDir, "dist") : pkgDir;
      artifacts.push({ source: `plugins:${entry.name}`, dir: dist });
    }
  }
  return artifacts;
}

/** 本地是否实际扫到了外仓 analytics 产物（决定 ai 行判定是否可信） */
function analyticsPresent(results) {
  return results.some((r) => /analytics/i.test(r.source ?? ""));
}

const artifacts = collectArtifacts();
const results = [];
for (const a of artifacts) {
  if (!a.dir) {
    results.push({ source: a.source, error: a.error });
    continue;
  }
  const { hits, declaredDeps } = scanArtifact(a.dir);
  results.push({ source: a.source, ...hits, declaredDeps });
}

/** 判定：全部产物均无对应签名 → 该过渡行可移除 */
const any = (key) => results.some((r) => (r[key] ?? 0) > 0);
const hasAnalytics = analyticsPresent(results);
const MISSING_ANALYTICS =
  "⚠️ 本地未发现外仓 analytics 产物（npm 安装形态），「未扫到」不等于「不存在」——请在装有该应用的环境运行，或先安装后再核查";
const verdicts = {
  "allowlist[ai] 移除": hasAnalytics
    ? !any("ai")
      ? "✅ 可移除（analytics 产物实测无 bare 'ai' import）"
      : "⏳ 仍需等待（存在外部 ai import，见明细）"
    : MISSING_ANALYTICS,
  "allowlist[ajv/ajv-formats] 移除": !any("ajv") && !any("ajv-formats")
    ? "✅ 可移除（无外部 ajv/ajv-formats import）"
    : "⏳ 仍需等待（存在外部 ajv 依赖或 import，见明细）",
  "datasources 根出口 re-export 移除": hasAnalytics
    ? !any("dsRoot")
      ? "✅ 可移除（analytics 产物实测全部走子入口）"
      : "⏳ 仍需等待（存在根入口导入，见明细）"
    : MISSING_ANALYTICS,
  "宿主单例移除（P3-⑥）":
    "ℹ️ 无静态判据：需外仓 release note 确认「内联装配」后按 runbook 验收（pnpm verify + pnpm cli:smoke）",
};

if (asJson) {
  console.log(JSON.stringify({ artifacts: results, verdicts }, null, 2));
} else {
  console.log("== M3 触发条件核查（实测产物）==\n");
  for (const r of results) {
    if (r.error) {
      console.log(`· ${r.source}：${r.error}`);
      continue;
    }
    const flags = [
      r.ai && `ai×${r.ai}`,
      (r.ajv || r["ajv-formats"]) && `ajv×${(r.ajv ?? 0) + (r["ajv-formats"] ?? 0)}`,
      r.dsRoot && `datasources根入口×${r.dsRoot}`,
      r.dsSubpath && `datasources子入口×${r.dsSubpath}`,
    ].filter(Boolean);
    console.log(
      `· ${r.source}：${flags.length ? flags.join("，") : "无过渡签名"}${
        r.declaredDeps?.length ? `；deps 声明：${r.declaredDeps.join(", ")}` : ""
      }`
    );
  }
  console.log("\n== 判定 ==");
  for (const [k, v] of Object.entries(verdicts)) console.log(`· ${k}：${v}`);
  console.log(
    "\n移除任何白名单行后必须跑：pnpm verify + pnpm cli:smoke（隔离 HOME 启动）。"
  );
}

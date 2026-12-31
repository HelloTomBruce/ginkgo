#!/usr/bin/env node
/**
 * Version PR 的版本推进入口（`changesets/action` 的 version-script）。
 *
 * 在 `changeset version` 之前做两件事：
 *   1. 0.x 守卫：0.x 阶段破坏性变更必须用 minor 表达（major 保留给 1.0.0）。
 *      实测 Changesets 会把 0.9.1 的 major 直接推到 1.0.0，必须在 version 前拦。
 *   2. 嵌入容器补 changeset：EMBEDS 图中被内联/被打进种子/被 CLI 聚合的包
 *      进入发布计划时，容器包自动补一个 patch changeset。容器不是语义上的
 *      “依赖升级”，而是内容跟着变了——必须重新构建并推进版本。
 *
 * 用法：node scripts/version-packages.mjs [--allow-0x-major]
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  computeContainerBumps,
  filterBumpReleases,
  findZeroMajorReleases,
  readChangesetStatusFile,
  readPackages,
  REPO_ROOT,
} from "./lib/release-graph.mjs";

const execFileAsync = promisify(execFile);
const ALLOW_0X_MAJOR = process.argv.includes("--allow-0x-major");
const DRY_RUN = process.argv.includes("--dry-run");
const AUTO_CHANGESET = ".changeset/auto-container-bumps.md";

async function runChangesets(args) {
  try {
    return await execFileAsync("pnpm", ["exec", "changeset", ...args], {
      cwd: REPO_ROOT,
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (err) {
    const detail = String(err.stderr || err.stdout || err.message);
    throw new Error(`changeset ${args.join(" ")} 失败：\n${detail}`);
  }
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-release-"));
  const statusFile = path.join(tmpDir, "changeset-status.json");
  try {
    await runChangesets([
      "status",
      "--output",
      statusFile,
      "--allow-no-changes",
    ]);

    const status = await readChangesetStatusFile(statusFile);
    if (!status) {
      // `--allow-no-changes` 且没有 changeset 时 CLI 不产出文件
      console.log("没有需要推进的 changeset，跳过 version。");
      return;
    }
    const releases = filterBumpReleases(status.releases);

    if (releases.length === 0) {
      console.log("没有需要推进的 changeset，跳过 version。");
      return;
    }

    const zeroMajor = findZeroMajorReleases(releases);
    if (zeroMajor.length > 0 && !ALLOW_0X_MAJOR) {
      console.error("❌ 0.x 包不允许 major changeset（0.x 的破坏性变更请用 minor 并标注 BREAKING）：");
      for (const release of zeroMajor) {
        console.error(`  - ${release.name}: ${release.oldVersion} → ${release.newVersion}`);
      }
      console.error("   如确需升 1.0.0，重新执行并显式传 --allow-0x-major。");
      process.exitCode = 1;
      return;
    }

    const packages = await readPackages();
    const nameToDir = new Map(packages.map((pkg) => [pkg.name, pkg.dir]));
    const releaseDirs = releases.map((release) => {
      const dir = nameToDir.get(release.name);
      if (!dir) throw new Error(`发布计划中的包不在版本图内：${release.name}`);
      return dir;
    });

    const missingDirs = computeContainerBumps({ releaseDirs, packages });
    if (DRY_RUN) {
      console.log(
        `[dry-run] 发布计划：${releases
          .map((release) => `${release.name}@${release.newVersion}`)
          .join(", ")}`
      );
      console.log(
        `[dry-run] 自动补 patch 的容器：${
          missingDirs.length === 0
            ? "（无）"
            : missingDirs
                .map((dir) => packages.find((pkg) => pkg.dir === dir).name)
                .join(", ")
        }`
      );
      return;
    }
    if (missingDirs.length === 0) {
      await fs.rm(path.join(REPO_ROOT, AUTO_CHANGESET), { force: true });
    } else {
      const entries = missingDirs
        .map((dir) => packages.find((pkg) => pkg.dir === dir))
        .map((pkg) => `"${pkg.name}": patch`);
      const names = missingDirs
        .map((dir) => packages.find((pkg) => pkg.dir === dir).name)
        .join(", ");
      await fs.writeFile(
        path.join(REPO_ROOT, AUTO_CHANGESET),
        `---\n${entries.join("\n")}\n---\n\n` +
          `自动补发嵌入容器（内容随容器构建/分发）：${names}\n`,
        "utf-8"
      );
      console.log(`↳ 自动补 patch changeset：${names}`);
    }

    try {
      const { stdout } = await runChangesets(["version"]);
      if (stdout.trim()) console.log(stdout.trim());
    } finally {
      // version 成功会删掉 changeset 文件；失败时清掉自动补的那份，避免污染下次运行
      await fs.rm(path.join(REPO_ROOT, AUTO_CHANGESET), { force: true });
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

await main();

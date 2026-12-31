/**
 * 独立版本发布图（图/闭包/计划计算为纯函数，文件与 git 读取集中在辅助函数中）。
 *
 * 发布状态以**包级 tag** 为准：`@ginkgolab/<pkg>@<version>`。本地版本没有对应
 * tag（或 tag 版本更旧）即待发布；版本落后于已打 tag 的版本直接报错。registry
 * 只由 publish-packages.mjs 做幂等兜底，避开 npm validating 期间“查不到就重发”。
 *
 * 嵌入关系（EMBEDS）决定容器包必须跟随被嵌入包升版；`collectContainers`
 * 计算传递闭包，`computeReleasePlan` 在发布期校验已发布容器是否都已进入待发布
 * 集合，`computeContainerBumps` 在 version 阶段补 changeset。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import semver from "semver";
import {
  ALL_PACKAGES,
  EMBEDS,
  PUBLISHED_PACKAGES,
} from "../published-packages.mjs";

/** 仓库根目录（scripts/lib/ 的上两级） */
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

/** 包名 + 版本 → git tag 名（也是 npm 生态常用的 Changesets tag 形态） */
export function packageTagName(name, version) {
  return `${name}@${version}`;
}

/** 解析 `@scope/pkg@version`；非法形态抛错（旧的 `vX.Y.Z` 统一版本 tag 已停用） */
export function parsePackageTag(tag) {
  const at = String(tag).lastIndexOf("@");
  if (at <= 0) throw new Error(`包级 tag 形态非法：${tag}（期望 @ginkgolab/<pkg>@<version>）`);
  const name = tag.slice(0, at);
  const version = tag.slice(at + 1);
  if (!name.startsWith("@ginkgolab/") || name.split("/").length !== 2) {
    throw new Error(`包级 tag 的包名非法：${tag}`);
  }
  if (!semver.valid(version)) {
    throw new Error(`包级 tag 的版本非法：${tag}`);
  }
  return { name, version };
}

/** 某包已发布过的最高版本（无 tag → null） */
export function latestTaggedVersion(tags, name) {
  const prefix = `${name}@`;
  const versions = tags
    .filter((tag) => tag.startsWith(prefix))
    .map((tag) => tag.slice(prefix.length))
    .filter((version) => semver.valid(version));
  if (versions.length === 0) return null;
  versions.sort(semver.rcompare);
  return versions[0];
}

/** 给定受影响包目录，返回所有（传递）包含它们的容器目录 */
export function collectContainers(dirs, embeds = EMBEDS) {
  const affected = new Set(dirs);
  const containers = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [container, contents] of Object.entries(embeds)) {
      if (containers.has(container)) continue;
      if (contents.some((dir) => affected.has(dir))) {
        containers.add(container);
        affected.add(container);
        changed = true;
      }
    }
  }
  return containers;
}

/** version 阶段：受影响的包之外，哪些容器包需要补 patch changeset */
export function computeContainerBumps({ releaseDirs, packages, embeds = EMBEDS }) {
  const releaseSet = new Set(releaseDirs);
  const closure = collectContainers(releaseDirs, embeds);
  return packages
    .filter((pkg) => closure.has(pkg.dir) && !releaseSet.has(pkg.dir))
    .map((pkg) => pkg.dir);
}

/**
 * changeset status 的 releases 里 type:"none" 表示“受影响但不升版”的依赖方
 * （被 Changesets 放进列表是正常的）；只有真正升版的条目才进入容器闭包计算。
 */
export function filterBumpReleases(releases) {
  return (releases ?? []).filter(
    (release) =>
      release.type !== "none" &&
      (release.newVersion === undefined ||
        release.oldVersion === undefined ||
        release.newVersion !== release.oldVersion)
  );
}

/**
 * 读取 changeset status 的输出文件。没有 changeset 时（--allow-no-changes）
 * changesets CLI 不产出文件，按“无计划”返回 null 而不是抛 ENOENT。
 */
export async function readChangesetStatusFile(statusFile) {
  try {
    return JSON.parse(await fs.readFile(statusFile, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

/** 0.x 包不允许 major（0.x 的破坏性变更用 minor 表达）；返回违规的 release */
export function findZeroMajorReleases(releases) {
  return releases.filter(
    (release) =>
      release.type === "major" &&
      typeof release.oldVersion === "string" &&
      semver.major(release.oldVersion) === 0
  );
}

/**
 * 发布计划（只覆盖可发布包；私有包由 version 阶段跟随容器升版，不单独发布）。
 *
 * @param {object} args
 * @param {{dir:string,name:string,version:string,private?:boolean}[]} args.packages
 * @param {string[]} args.tags
 * @param {string[]} [args.publishedDirs]
 * @param {Record<string,string[]>} [args.embeds]
 * @param {{containerName:string,containerTag:string,versions:Map<string,string|null>}|null} [args.privateBaseline]
 */
export function computeReleasePlan({
  packages,
  tags,
  publishedDirs = PUBLISHED_PACKAGES,
  embeds = EMBEDS,
  privateBaseline = null,
}) {
  const byDir = new Map(packages.map((pkg) => [pkg.dir, pkg]));
  const pending = [];
  const errors = [];

  for (const dir of publishedDirs) {
    const pkg = byDir.get(dir);
    if (!pkg) {
      errors.push(`发布清单中的目录不存在：${dir}`);
      continue;
    }
    if (!semver.valid(pkg.version)) {
      errors.push(`${pkg.name} 的版本非法：${pkg.version}`);
      continue;
    }
    const latest = latestTaggedVersion(tags, pkg.name);
    if (latest === null) {
      pending.push(dir);
      continue;
    }
    if (semver.gt(pkg.version, latest)) {
      pending.push(dir);
    } else if (semver.lt(pkg.version, latest)) {
      errors.push(
        `${pkg.name}@${pkg.version} 落后于已打 tag 的版本 @${latest}（不能回退版本）`
      );
    }
  }

  const pendingSet = new Set(pending);
  const publishedSet = new Set(publishedDirs);
  const missingContainers = [...collectContainers(pending, embeds)]
    .filter((dir) => publishedSet.has(dir) && !pendingSet.has(dir))
    .sort((a, b) => publishedDirs.indexOf(a) - publishedDirs.indexOf(b));

  if (privateBaseline) {
    const containerPending = pending.some(
      (dir) => byDir.get(dir)?.name === privateBaseline.containerName
    );
    if (!containerPending) {
      for (const pkg of packages) {
        if (!pkg.private) continue;
        const releasedVersion = privateBaseline.versions.get(pkg.name);
        if (releasedVersion !== pkg.version) {
          errors.push(
            `私有包 ${pkg.name}@${pkg.version} 与最近发布 ${privateBaseline.containerTag} 内的版本 ${releasedVersion ?? "(不存在)"} 不一致；` +
              `需先推进 CLI 容器版本（正常应由 version-packages 自动补 changeset）`
          );
        }
      }
    }
  }

  return {
    pending,
    pendingPackages: pending.map((dir) => byDir.get(dir)),
    missingContainers,
    errors,
  };
}

/**
 * 最近一次 CLI 发布（最新 CLI tag 的 commit）里各私有包的版本。
 * 发布期用它校验“私有包已经变、但 CLI 容器没跟着升版”的绕过情况。
 * 无 CLI tag 时返回 null（首次发布，尚未有基线）。
 */
export function readPrivateBaselinesAtLatestPublishedContainer(
  packages,
  tags,
  root = REPO_ROOT
) {
  const cli = packages.find((pkg) => pkg.name === "@ginkgolab/cli");
  if (!cli) return null;
  const latest = latestTaggedVersion(tags, cli.name);
  if (latest === null) return null;
  const containerTag = packageTagName(cli.name, latest);
  const versions = new Map();
  for (const pkg of packages) {
    if (!pkg.private) continue;
    try {
      const raw = execFileSync(
        "git",
        ["show", `${containerTag}:${pkg.dir}/package.json`],
        {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 8 * 1024 * 1024,
        }
      );
      const manifest = JSON.parse(raw);
      versions.set(pkg.name, typeof manifest.version === "string" ? manifest.version : null);
    } catch {
      versions.set(pkg.name, null);
    }
  }
  return { containerName: cli.name, containerTag, versions };
}

/** 读取仓库内全部参与版本计划的包（含私有包） */
export async function readPackages(root = REPO_ROOT) {
  const packages = [];
  for (const dir of ALL_PACKAGES) {
    const manifest = JSON.parse(
      await fs.readFile(path.join(root, dir, "package.json"), "utf8")
    );
    packages.push({
      dir,
      name: manifest.name,
      version: manifest.version,
      private: Boolean(manifest.private),
    });
  }
  return packages;
}


/** npm/pnpm 的“版本已存在”冲突（不要用泛化的 already exists 匹配） */
export function isAlreadyPublishedError(raw) {
  return /EPUBLISHCONFLICT|cannot publish over|previously published/i.test(
    String(raw)
  );
}

/** 当前仓库的 git tag 列表（发布状态判定用；git 失败直接抛错而不是伪装成空） */
export function listGitTags(root = REPO_ROOT) {
  const stdout = execFileSync("git", ["tag", "--list"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

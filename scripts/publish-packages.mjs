#!/usr/bin/env node
/**
 * 只发布“待发布集合”（按依赖顺序），成功后创建包级 tag。
 *
 * 待发布 = 本地版本没有对应包级 tag（`@ginkgolab/<pkg>@<version>`）的可发布包；
 * 已达 tag 最高版本的包被视为已发布。registry 只做幂等兜底：版本已在 registry
 * 时跳过 publish、只补 tag，避免 npm validating 期间重复发布。
 *
 * 用法：node scripts/publish-packages.mjs [--dry-run] [--provenance] [--push-tags]
 * 说明：CI 传 --push-tags（内容写权限）；本地默认只建本地 tag，不推送。
 * 需要：npm 登录态（本地）或 NODE_AUTH_TOKEN（CI）。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  computeReleasePlan,
  isAlreadyPublishedError,
  listGitTags,
  packageTagName,
  readPackages,
  readPrivateBaselinesAtLatestPublishedContainer,
  REPO_ROOT,
} from "./lib/release-graph.mjs";
import { deriveRuntimeDependencies } from "./lib/app-runtime-deps.mjs";

const execFileAsync = promisify(execFile);
const DRY_RUN = process.argv.includes("--dry-run");
const PROVENANCE = process.argv.includes("--provenance");
const PUSH_TAGS = process.argv.includes("--push-tags");

const REGISTRY = (
  process.env.npm_config_registry ||
  process.env.NPM_CONFIG_REGISTRY ||
  "https://registry.npmjs.org"
).replace(/\/$/, "");

function tarballUrl(name, version) {
  const bare = name.split("/").pop();
  return `${REGISTRY}/${name}/-/${bare}-${version}.tgz`;
}

async function registryHasVersion(name, version) {
  const res = await fetch(tarballUrl(name, version), {
    method: "HEAD",
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw new Error(`查询 registry 失败：${name}@${version} HTTP ${res.status}`);
}

async function git(args) {
  return execFileAsync("git", args, {
    cwd: REPO_ROOT,
    maxBuffer: 8 * 1024 * 1024,
  });
}

async function hasTag(tag) {
  try {
    await git(["rev-parse", "-q", "--verify", `refs/tags/${tag}`]);
    return true;
  } catch {
    return false;
  }
}

/** 发布成功（或 registry 已存在）后确保包级 tag 存在；CI 下同时推送 */
async function ensureTag(pkg) {
  const tag = packageTagName(pkg.name, pkg.version);
  if (await hasTag(tag)) {
    console.log(`  🏷   tag 已存在：${tag}`);
    if (PUSH_TAGS) {
      await git(["push", "origin", `refs/tags/${tag}`]);
      console.log(`  ⬆️   已推送 tag：${tag}`);
    }
    return tag;
  }
  await git(["tag", "-a", tag, "-m", `chore(release): ${tag}`]);
  console.log(`  🏷   已创建本地 tag：${tag}`);
  if (PUSH_TAGS) {
    await git(["push", "origin", `refs/tags/${tag}`]);
    console.log(`  ⬆️   已推送 tag：${tag}`);
  }
  return tag;
}

const packages = await readPackages();
const byDir = new Map(packages.map((pkg) => [pkg.dir, pkg]));
const tags = listGitTags();
const plan = computeReleasePlan({
  packages,
  tags,
  privateBaseline: readPrivateBaselinesAtLatestPublishedContainer(packages, tags),
});

if (plan.errors.length > 0 || plan.missingContainers.length > 0) {
  for (const error of plan.errors) console.error(`❌ ${error}`);
  if (plan.missingContainers.length > 0) {
    console.error(
      `❌ 嵌入容器未同步发布（缺少版本推进）：${plan.missingContainers.join(", ")}`
    );
  }
  process.exit(1);
}

if (plan.pending.length === 0) {
  console.log("✅ 没有待发布包（所有可发布包的当前版本都已有包级 tag）");
  process.exit(0);
}

console.log(`待发布 ${plan.pending.length} 个（按依赖顺序）：`);
for (const dir of plan.pending) {
  const pkg = byDir.get(dir);
  console.log(`  - ${pkg.name}@${pkg.version}  ${dir}`);
}

if (DRY_RUN) {
  console.log("\n[dry-run] 不发布、不创建 tag。");
  process.exit(0);
}

const published = [];
const skipped = [];

for (const dir of plan.pending) {
  const pkg = byDir.get(dir);
  const absDir = path.resolve(REPO_ROOT, dir);
  console.log(`\n=== ${pkg.name}@${pkg.version} ===`);

  if (await registryHasVersion(pkg.name, pkg.version)) {
    console.log("  ⏭ registry 已存在该版本，跳过 publish，补 tag");
    await ensureTag(pkg);
    skipped.push(`${pkg.name}@${pkg.version}`);
    continue;
  }

  // **发布期剥幽灵依赖**：应用包的 `dependencies` 精确重写为"运行期真外部依赖"
  // （从 dist 服务端产物推导）。构建期内联的依赖出现在 published dependencies
  // 里只会让安装器多解析/多下载；漏声明的真外部会让安装态 MODULE_NOT_FOUND。
  // 发布后立即还原源清单：仓库里的 dependencies 仍服务于 workspace 开发/构建。
  // 说明：当前发布清单里没有 app 包（应用已外迁），保留该逻辑给未来的发布包。
  const manifestPath = path.join(absDir, "package.json");
  const originalManifest = await fs.readFile(manifestPath, "utf-8");
  let rewritten = false;
  if (dir.startsWith("packages/apps/")) {
    const derived = await deriveRuntimeDependencies(absDir);
    if (derived.missing.length > 0) {
      console.error(
        `  ❌ ${pkg.name} 的 dist 依赖未在 package.json 声明：${derived.missing.join(", ")}`
      );
      process.exit(1);
    }
    const manifest = JSON.parse(originalManifest);
    const before = JSON.stringify(manifest.dependencies ?? {});
    manifest.dependencies = derived.dependencies;
    const after = JSON.stringify(manifest.dependencies);
    if (before !== after) {
      await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
      rewritten = true;
      console.log(
        `     ↳ 清单重写：dependencies ${Object.keys(JSON.parse(before)).length} → ${Object.keys(derived.dependencies).length} 个` +
          (derived.dropped.length
            ? `（剥掉 ${derived.dropped.length} 个幽灵，如 ${derived.dropped.slice(0, 3).join(", ")}）`
            : "")
      );
    }
  }

  const args = ["publish", "--access", "public", "--no-git-checks"];
  if (PROVENANCE) args.push("--provenance");

  try {
    const { stdout } = await execFileAsync("pnpm", args, {
      cwd: absDir,
      maxBuffer: 64 * 1024 * 1024,
    });
    const tail = stdout.trim().split("\n").slice(-2).join(" | ");
    console.log(`     ${tail}`);
    published.push(`${pkg.name}@${pkg.version}`);
    await ensureTag(pkg);
  } catch (err) {
    const raw = String(err?.stderr || err?.stdout || err?.stack || err);
    if (isAlreadyPublishedError(raw)) {
      // 可能是上一次发布成功但 tag 未推/未建；仅在 registry 确认真有该版本时
      // 才补 tag，避免把无关的 already-exists 错误误判成已发布。
      let exists = false;
      try {
        exists = await registryHasVersion(pkg.name, pkg.version);
      } catch {
        exists = false;
      }
      if (exists) {
        console.log("  ⏭ registry 已有该版本（发布回执冲突），视为已发布，补 tag");
        await ensureTag(pkg);
        skipped.push(`${pkg.name}@${pkg.version}`);
        continue;
      }
      console.error(
        "  ❌ 发布失败：错误形似版本冲突，但 registry 未返回该版本的 tarball，未补 tag"
      );
    }
    console.error(`  ❌ ${pkg.name}@${pkg.version} 发布失败`);
    if (/ERR_PNPM_OTP_NON_INTERACTIVE|EOTP|one-time password/i.test(raw)) {
      console.error(`
原因：npm 账号启用了「auth-and-writes」两步验证，发布必须输入一次性密码，
      CI 环境无法交互（ERR_PNPM_OTP_NON_INTERACTIVE）。

修复：把 CI 使用的 token 换成**带 Bypass 2FA 的 Granular Access Token**
  1. npmjs.com → Access Tokens → Generate New Token → Granular Access Token
  2. 勾选 "Read and write" + 允许 @ginkgolab scope
  3. **勾选 "Bypass two-factor authentication"**（CI 专用，正式名 bypass_2fa）
  4. 用它替换仓库 secret NPM_TOKEN，然后重跑本 workflow
    （脚本会跳过已发布版本）`);
    } else {
      console.error(raw.slice(0, 2000));
    }
    process.exit(1);
  } finally {
    if (rewritten) await fs.writeFile(manifestPath, originalManifest, "utf-8");
  }
}

console.log(
  `\n新发布 ${published.length} 个，跳过（registry 已有）${skipped.length} 个。`
);
for (const p of published) console.log(`  + ${p}`);
for (const p of skipped) console.log(`  = ${p}`);
if (!PUSH_TAGS && (published.length > 0 || skipped.length > 0)) {
  console.log(
    "\n提示：本次只在本地创建了包级 tag；CI 使用 --push-tags 推送，本地可手动 `git push origin <tag>`。"
  );
}

#!/usr/bin/env node
/**
 * 按依赖 DAG 分层发布，跳过已存在的版本（可重复执行）。
 *
 * 为什么用脚本而不是 workflow 里写 10 个 publish 步骤：
 *   1. 层顺序与"跳过已发布"要在一处表达，失败后重跑不会因为某个包已存在而卡死；
 *   2. 本地手动发布与 CI 走同一条路径，避免"本地能发、CI 发不出去"。
 *
 * 用法：node scripts/publish-packages.mjs [--dry-run] [--provenance]
 * 需要：npm 登录态（本地）或 NODE_AUTH_TOKEN（CI）。
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { PUBLISH_LAYERS } from "./published-packages.mjs";
import { deriveRuntimeDependencies } from "./lib/app-runtime-deps.mjs";

const execFileAsync = promisify(execFile);
const DRY_RUN = process.argv.includes("--dry-run");
const PROVENANCE = process.argv.includes("--provenance");

/** 依赖 DAG 分层（清单唯一事实来源，见 published-packages.mjs） */
const LAYERS = PUBLISH_LAYERS;

const exists = async (name, version) => {
  try {
    const { stdout } = await execFileAsync("npm", ["view", `${name}@${version}`, "version"], {
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.trim() === version;
  } catch {
    return false;
  }
};

const published = [];
const skipped = [];

for (const [index, layer] of LAYERS.entries()) {
  console.log(`\n=== 第 ${index + 1} 层 ===`);
  for (const dir of layer) {
    const pkg = JSON.parse(await fs.readFile(`${dir}/package.json`, "utf-8"));
    const { name, version } = pkg;

    if (await exists(name, version)) {
      console.log(`  ⏭  ${name}@${version} 已存在，跳过`);
      skipped.push(`${name}@${version}`);
      continue;
    }

    // CLI 大包专用通道：npm pack 产物（~95MB，bundleDependencies 全量在内，
    // 本地实测）直接 publish 文件——npm/pnpm 的"目录 publish"打包语义对
    // runtime/node_modules 的处理各有偏差（npm 挂起 Exit handler never
    // called；pnpm 打进 standalone 内嵌 package.json 产物超 300MB 上限）
    if (name === "@ginkgolab/cli") {
      const { stdout: packOut } = await execFileAsync(
        "npm",
        ["pack", "--access", "public"],
        { cwd: dir, maxBuffer: 32 * 1024 * 1024 }
      );
      const cliTarball = packOut.trim().split("\n").pop();
      if (DRY_RUN) {
        console.log(`  ▶  ${name}@${version}（dry-run：跳过实际上传）`);
        continue;
      }
      console.log(`  ⬆  ${name}@${version}（tarball：${cliTarball}）`);
      await execFileAsync(
        "npm",
        [
          "publish",
          cliTarball,
          "--access",
          "public",
          ...(PROVENANCE ? ["--provenance"] : []),
        ],
        { cwd: dir, maxBuffer: 32 * 1024 * 1024 }
      );
      published.push(`${name}@${version}`);
      continue;
    }
    const args = ["publish", "--access", "public", "--no-git-checks"];
    if (PROVENANCE) args.push("--provenance");

    if (DRY_RUN) {
      console.log(`  ▶  ${name}@${version}（dry-run：跳过实际上传）`);
      continue;
    }

    console.log(`  ⬆  ${name}@${version}`);

    // **发布期剥幽灵依赖**：应用包的 `dependencies` 精确重写为"运行期真外部依赖"
    // （从 dist 服务端产物推导）。构建期内联的依赖（`@ginkgolab/*`、zod、ai…）
    // 出现在 published dependencies 里只会让安装器多解析/多下载并把三方包拖进
    // peer 冲突；而漏声明的真外部（ajv/mysql2）会让安装态直接 MODULE_NOT_FOUND。
    // 发布后立即还原源清单：仓库里的 dependencies 仍服务于 workspace 开发/构建。
    const manifestPath = `${dir}/package.json`;
    const originalManifest = await fs.readFile(manifestPath, "utf-8");
    let rewritten = false;
    if (dir.startsWith("packages/apps/")) {
      const derived = await deriveRuntimeDependencies(dir);
      if (derived.missing.length > 0) {
        console.error(
          `  ❌ ${name} 的 dist 依赖未在 package.json 声明：${derived.missing.join(", ")}`
        );
        process.exit(1);
      }
      const pkg = JSON.parse(originalManifest);
      const before = JSON.stringify(pkg.dependencies ?? {});
      pkg.dependencies = derived.dependencies;
      const after = JSON.stringify(pkg.dependencies);
      if (before !== after) {
        await fs.writeFile(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf-8");
        rewritten = true;
        console.log(
          `     ↳ 清单重写：dependencies ${Object.keys(before === "{}" ? {} : JSON.parse(before)).length} → ${Object.keys(derived.dependencies).length} 个` +
            (derived.dropped.length ? `（剥掉 ${derived.dropped.length} 个幽灵，如 ${derived.dropped.slice(0, 3).join(", ")}）` : "")
        );
      }
    }

    try {
      const { stdout } = await execFileAsync("pnpm", args, {
        cwd: dir,
        maxBuffer: 32 * 1024 * 1024,
      });
      const tail = stdout.trim().split("\n").slice(-2).join(" | ");
      console.log(`     ${tail}`);
      published.push(`${name}@${version}`);
    } catch (err) {
      const raw = String(err?.stack ?? err);
      console.error(`  ❌ ${name}@${version} 发布失败`);

      // 2FA 是 CI 发布最常见的失败原因，原始报错（ERR_PNPM_OTP_NON_INTERACTIVE）
      // 对使用者没有指向性，这里直接给可执行方案。
      if (/ERR_PNPM_OTP_NON_INTERACTIVE|EOTP|one-time password/i.test(raw)) {
        console.error(`
原因：npm 账号启用了「auth-and-writes」两步验证，发布必须输入一次性密码，
      CI 环境无法交互（ERR_PNPM_OTP_NON_INTERACTIVE）。

修复：把 CI 使用的 token 换成**带 Bypass 2FA 的 Granular Access Token**
  1. npmjs.com → Access Tokens → Generate New Token → Granular Access Token
  2. 勾选 "Read and write" + 允许 @ginkgolab scope
  3. **勾选 "Bypass two-factor authentication"**（CI 专用，正式名 bypass_2fa）
  4. 用它替换仓库 secret NPM_TOKEN，然后重跑本 workflow
    （workflow_dispatch 即可，脚本会跳过已发布版本）`);
      } else {
        console.error(raw.slice(0, 2000));
      }
      process.exit(1);
    } finally {
      if (rewritten) await fs.writeFile(manifestPath, originalManifest, "utf-8");
    }
  }
}

console.log(`\n新发布 ${published.length} 个，跳过 ${skipped.length} 个。`);
if (published.length) published.forEach((p) => console.log(`  + ${p}`));

#!/usr/bin/env node
/**
 * 包级发布 tag 校验：tag 必须等于目标包自己的版本，且该包是可发布包。
 * （旧的 `vX.Y.Z` 统一版本 tag 已停用；发布由 main 分支的 release workflow 驱动。）
 *
 * 用法：node scripts/release-version.mjs [@ginkgolab/<pkg>@<version>]
 *       省略时读 GITHUB_REF_NAME
 */
import {
  parsePackageTag,
  readPackages,
} from "./lib/release-graph.mjs";

const tag = (process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "").trim();
if (!tag) {
  console.error("用法：node scripts/release-version.mjs @ginkgolab/<pkg>@<version>");
  process.exit(1);
}
if (/^v\d+\.\d+\.\d+/.test(tag)) {
  console.error(
    `旧式统一版本 tag 已停用：${tag}\n` +
      "请使用包级 tag：@ginkgolab/<pkg>@<version>（发布由 main 的 release workflow 驱动）。"
  );
  process.exit(1);
}

let parsed;
try {
  parsed = parsePackageTag(tag);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const packages = await readPackages();
const pkg = packages.find((p) => p.name === parsed.name);
if (!pkg) {
  console.error(`未知包：${parsed.name}（不在当前版本图内）`);
  process.exit(1);
}
if (pkg.private) {
  console.error(`${parsed.name} 是私有包（不发布到 npm，不应有发布 tag）`);
  process.exit(1);
}
if (pkg.version !== parsed.version) {
  console.error(
    `tag ${tag} 与当前版本不一致：${parsed.name} 当前为 ${pkg.version}`
  );
  process.exit(1);
}

console.log(`✅ tag ${tag} 与 ${pkg.name}@${pkg.version} 一致`);

#!/usr/bin/env node
/**
 * 计算当前待发布包（按依赖顺序），并校验嵌入容器闭包。
 *
 * 发布状态以包级 tag 为准（`@ginkgolab/<pkg>@<version>`）：
 *   - 本地版本 > 已打 tag 最高版本 → 待发布
 *   - 本地版本 == 已打 tag 最高版本 → 已发布
 *   - 本地版本 < 已打 tag 最高版本 → 报错（版本不能回退）
 *   - 无 tag → 待发布（首次发布/迁移期；基线 tag 由发布准备流程建立）
 *
 * 用法：
 *   node scripts/release-plan.mjs            # 人类可读
 *   node scripts/release-plan.mjs --json     # 机器可读（CI 取待发布列表）
 *   pnpm release:plan
 */
import {
  computeReleasePlan,
  listGitTags,
  readPackages,
  readPrivateBaselinesAtLatestPublishedContainer,
} from "./lib/release-graph.mjs";

const JSON_OUT = process.argv.includes("--json");

const packages = await readPackages();
const tags = listGitTags();
const plan = computeReleasePlan({
  packages,
  tags,
  privateBaseline: readPrivateBaselinesAtLatestPublishedContainer(packages, tags),
});

const failed = plan.errors.length > 0 || plan.missingContainers.length > 0;

if (JSON_OUT) {
  console.log(
    JSON.stringify(
      {
        pending: plan.pendingPackages.map(({ dir, name, version }) => ({
          dir,
          name,
          version,
        })),
        missingContainers: plan.missingContainers,
        errors: plan.errors,
      },
      null,
      2
    )
  );
} else {
  if (plan.pendingPackages.length === 0) {
    console.log("✅ 没有待发布包（所有可发布包的当前版本都已有包级 tag）");
  } else {
    console.log(`📦 待发布 ${plan.pendingPackages.length} 个（按依赖顺序）：`);
    for (const { dir, name, version } of plan.pendingPackages) {
      console.log(`  - ${name}@${version}  ${dir}`);
    }
  }
  for (const error of plan.errors) console.error(`❌ ${error}`);
  if (plan.missingContainers.length > 0) {
    console.error(
      `❌ 嵌入容器未同步发布（缺少版本推进）：${plan.missingContainers.join(", ")}\n` +
        "   说明：嵌入/聚合容器必须与内容一起发版；请补充对应 changeset 后重新生成版本。"
    );
  }
}

if (failed) process.exit(1);

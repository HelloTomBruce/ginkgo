/**
 * 待发布包与发布依赖图的唯一事实来源（release-plan / version-packages /
 * release-version / verify-pack / publish-packages / smoke 共用）。
 *
 * 为什么必须收敛到一处：此前 bump-version、release-version、verify-pack、
 * publish-packages 各自硬编码清单；清单只维护一份，扁平顺序由分层派生。
 *
 * 独立版本（Changesets）后，包之间不再共享版本号，但**内容嵌入关系**仍在：
 * 被内联/被打进种子/被 CLI 聚合的包变了，容器包的版本必须一起推进。
 * EMBEDS 就是这张“谁包含谁”的表，由 scripts/lib/release-graph.mjs 计算传递闭包。
 */

/** 依赖 DAG 分层：上层依赖下层的全部包（发布顺序） */
export const PUBLISH_LAYERS = [
  [
    "packages/ginkgo-app-sdk",
    "packages/ginkgo-app-build",
    "packages/ginkgo-models",
    "packages/ginkgo-datasources",
  ],
  ["packages/ginkgo-components", "packages/ginkgo-harness-core"],
  [
    "packages/ginkgo-sandbox",
    "packages/ginkgo-skills",
    "packages/ginkgo-llm",
    "packages/ginkgo-diagram",
    "packages/ginkgo-web",
  ],
  [
    // L2 聚合位（S1）：依赖第 3 层 sandbox/web/diagram（browser 内联，见其 tsup.config）
    "packages/ginkgo-app-kit",
  ],
  ["packages/ginkgo-cli"],
];

/** 扁平清单（顺序即发布顺序），由分层派生——勿单独维护 */
export const PUBLISHED_PACKAGES = PUBLISH_LAYERS.flat();

/**
 * 种子形态应用（单一应用模型迁移 Phase 1）：`private: true` 不走 npm registry
 * 发布，改由 CLI 种子 tarball 物理分发（assemble-cli 打进 seeds/apps/）。
 * 不进 PUBLISHED_LAYERS：不发布到 npm、也不产生发布 tag（但 privatePackages.version
 * 仍会让它进入 Changesets 的 Version PR）；pkg:verify 与 pkg:smoke（--from-pack）
 * 要覆盖其 install 产物——种子 tarball 与发布 tarball 走同一条「pnpm pack →
 * 干净目录安装 → 裸名 import + getTools 可调」验收，否则断裂只在用户首启才暴露。
 */
export const SEED_PACKAGES = ["packages/apps/app-general"];

/**
 * 私有包（不发布 npm，但参与 Changesets 版本推进；版本用于种子/嵌入产物
 * 的代际判定与 CHANGELOG）。
 */
export const PRIVATE_PACKAGES = ["packages/ginkgo-browser", ...SEED_PACKAGES];

/** 全部需要 Changesets 管版本的包（可发布 + 私有） */
export const ALL_PACKAGES = [...PUBLISHED_PACKAGES, ...PRIVATE_PACKAGES];

/**
 * 内容嵌入关系：container → 被容器**复制/内联/打包进自身产物**的包。
 *
 * 与普通 `dependencies`（semver 范围可独立升级）不同，嵌入关系下容器产物里
 * 带着被嵌入包的代码，被嵌入包一变，容器必须重新构建并推进版本。传递闭包由
 * `scripts/lib/release-graph.mjs` 计算；`scripts/version-packages.mjs` 在
 * `changeset version` 前自动为缺失的容器补 patch changeset。
 *
 * 维护判据（改 tsup noExternal / assemble-cli 的复制清单时同步这里，否则
 * `src/lib/release-guards.test.ts` 的守卫测试会失败）：
 *   - ginkgo-app-kit 的 tsup 把 @ginkgolab/browser 内联进 dist；
 *   - app-general 的 server/install 入口内联 app-sdk / app-kit / models /
 *     components / web（browser 经 app-kit 传递）；client IIFE 内联其全部
 *     @ginkgolab/* 依赖；其余 runtime 依赖（diagram/sandbox/skills）虽保持
 *     external，但它们的版本范围会写进种子清单，故一并视为内容依赖；
 *   - CLI 的 runtime（宿主 standalone 平台包）、seeds（app-general）、
 *     templates（app-build/template）是全量聚合，含全部其他包。
 */
export const EMBEDS = {
  "packages/ginkgo-app-kit": ["packages/ginkgo-browser"],
  "packages/apps/app-general": [
    "packages/ginkgo-app-sdk",
    "packages/ginkgo-app-kit",
    "packages/ginkgo-models",
    "packages/ginkgo-components",
    "packages/ginkgo-web",
    "packages/ginkgo-diagram",
    "packages/ginkgo-sandbox",
    "packages/ginkgo-skills",
    "packages/ginkgo-harness-core",
    "packages/ginkgo-browser",
  ],
  "packages/ginkgo-cli": [
    ...PUBLISHED_PACKAGES.filter((dir) => dir !== "packages/ginkgo-cli"),
    ...SEED_PACKAGES,
    "packages/ginkgo-browser",
  ],
};

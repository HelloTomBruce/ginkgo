/**
 * 待发布包的唯一事实来源（bump / release 校验 / 打包校验 / 发布 四处共用）。
 *
 * 为什么必须收敛到一处：此前 bump-version、release-version、verify-pack、
 * publish-packages 各自硬编码清单，且版本不一致——release-version（CI tag
 * 门禁）漏掉 app-ppt，导致新增的发布包版本漂移不会被拦下。清单只维护一份，
 * 扁平顺序由分层派生，两形态不可能再漂移。
 */

/** 依赖 DAG 分层：上层依赖下层的全部包（发布顺序） */
export const PUBLISH_LAYERS = [
  [
    "packages/ginkgo-app-sdk",
    "packages/ginkgo-app-build",
    "packages/ginkgo-models",
    "packages/ginkgo-chart-spec",
    "packages/ginkgo-datasources",
  ],
  ["packages/ginkgo-components", "packages/ginkgo-harness-core"],
  [
    "packages/ginkgo-sandbox",
    "packages/ginkgo-llm",
    "packages/ginkgo-diagram",
    "packages/ginkgo-web",
  ],
  [
    "packages/apps/app-analytics",
    "packages/apps/app-design",
    "packages/apps/app-ppt",
    "packages/apps/app-video",
  ],
  ["packages/ginkgo-cli"],
];

/** 扁平清单（顺序即 bump 顺序），由分层派生——勿单独维护 */
export const PUBLISHED_PACKAGES = PUBLISH_LAYERS.flat();

/**
 * 种子形态应用（单一应用模型迁移 Phase 1）：`private: true` 不走 npm registry
 * 发布（general 是决策 1 的直接受益者），改由 CLI 种子 tarball 物理分发
 * （Phase 4 落地，见 docs/single-app-model-plan.md §3.6）。
 *
 * 不进 PUBLISH_LAYERS：pkg:bump / release 校验 / publish 只管发布链；
 * 但 pkg:verify 与 pkg:smoke（--from-pack）要覆盖其 install 产物——
 * 种子 tarball 与发布 tarball 走同一条「pnpm pack → 干净目录安装 →
 * 裸名 import + getTools 可调」验收，否则断裂只在用户首启才暴露。
 */
export const SEED_PACKAGES = ["packages/apps/app-general"];

/**
 * 契约白名单 —— 闭包投影（runtime → 插件树）唯一允许供给的包面。
 *
 * 设计来源：`docs/plugin-dependency-isolation-design.md` §4.3；
 * 审计实测依据：`docs/plugin-dependency-audit.md`（M1/M2 修正项）。
 *
 * 两个集合共同构成「允许从 runtime 符号链接供给」的闭集：
 * - `CONTRACT_ALLOWLIST`：不能内联的**契约包**（单实例约束 / 运行时契约）；
 * - `HEAVY_DEP_ALLOWLIST`：不该内联的**重依赖**（体积 / bin / 资产约束）。
 *
 * 其余依赖一律由应用产物内联（`bundledDeps`）或 registry 下载（per-app 树，
 * 阶段 3）供给——闭包投影**不作为通用依赖通道**（那是扁平层 phantom 的来源）。
 */

/** 有状态 L2 能力包：自 0.4 起 external + runtime 供给（原 pluginTree 常量迁入） */
export const RUNTIME_SUPPLIED_L2: ReadonlySet<string> = new Set([
  "@ginkgolab/datasources",
  "@ginkgolab/harness-core",
  "@ginkgolab/sandbox",
  "@ginkgolab/llm",
]);

/** 宿主私有层允许投影的契约包（单实例 / 运行时契约） */
export const CONTRACT_ALLOWLIST: ReadonlySet<string> = new Set([
  // 运行时契约（单实例约束：react hooks / SDK 类型同一性）
  "react",
  "react-dom",
  "@openuidev/react-lang",
  "@openuidev/lang-core",
  "@ginkgolab/app-sdk",
  "@ginkgolab/components",
  // L2 能力包（RUNTIME_SUPPLIED_L2 并入）
  ...RUNTIME_SUPPLIED_L2,
  // 审计补充（M1）：app-general 服务端入口外部消费 @ginkgolab/diagram
  "@ginkgolab/diagram",
  // 过渡期（M2）：app-analytics 已发布产物未内联 ai；外仓发版内联后移除本行
  "ai",
  // 过渡期（M2 同款）：已发布/种子 app-general 0.4.2 产物仍外部 import ajv /
  // ajv-formats（M3 已把新构建改为内联，但要等新版产物随 CLI 发版后才生效）。
  // 移除条件：seeds/apps 的 app-general tarball 重建为内联版并随版本发布后删两行。
  "ajv",
  "ajv-formats",
]);

/**
 * 重依赖白名单：不内联（体积 / 资产 / bin 约束）、允许经 runtime symlink 供给。
 * 新增条目须在 PR 中说明「为什么不内联」（体积数字 / 资产路径 / bin 需求）。
 */
export const HEAVY_DEP_ALLOWLIST: ReadonlySet<string> = new Set([
  "dsh-browser-view", // Playwright 内核，体积与 bin 约束
  "playwright-core", // 浏览器二进制伴随资产
]);

/** 该包是否允许经 runtime 闭包投影供给（白名单并集判定） */
export function isRuntimeSuppliedAllowed(name: string): boolean {
  return CONTRACT_ALLOWLIST.has(name) || HEAVY_DEP_ALLOWLIST.has(name);
}

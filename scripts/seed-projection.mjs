/**
 * seeds/apps.json 投影时需要剥离的**本机运行时字段**（单一事实来源）。
 *
 * 使用方（两侧必须同规则，否则守卫漂移或分发面污染）：
 *   - scripts/assemble-cli.mjs：seeds 投影（剥离后写 packages/ginkgo-cli/seeds）
 *   - src/lib/packaging-guards.test.ts：守卫比对（同剥离后 deep-equal）
 *
 * 字段清单与 seedInstaller 的 config 写回字段全集对齐（新增回写字段时必须
 * 同步本清单，否则会静默烘进发布包）：
 *   - seedVersion：首启种子预装的幂等判定游标（每次启动推进）
 *   - envCheckSnapshot：安装/启动期环境校验快照留痕
 */
export const RUNTIME_ONLY_FIELDS = new Set(["seedVersion", "envCheckSnapshot"]);

/** 剥离单条应用条目上的运行时字段（返回新对象，不改原条目） */
export function stripRuntimeFields(entry) {
  return Object.fromEntries(
    Object.entries(entry).filter(([k]) => !RUNTIME_ONLY_FIELDS.has(k))
  );
}

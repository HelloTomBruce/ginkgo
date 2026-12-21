/**
 * seeds/apps.json 投影（D2 状态/配置分离后的**白名单**语义）。
 *
 * 使用方（两侧必须同规则，否则守卫漂移或分发面污染）：
 *   - scripts/assemble-cli.mjs：seeds 重投影
 *   - src/lib/packaging-guards.test.ts：守卫比对（同函数输出 deep-equal）
 *
 * 白名单设计（替代旧「黑名单剥离运行时字段」）：D2 分家后 config/apps.json 本应
 * 只剩声明字段，但白名单投影把失败模式从「黑名单漏登记 → 静默烘进发布包」反转为
 * 「少带 → 守卫红」——投影规则收紧永远是安全方向。规则：
 *   1. 只带种子条目（seeded === true；legacy `builtin: true` 兼容等价）；
 *   2. 只带声明字段（id/name/package/enabled/seeded）——用户自装的第三方应用
 *      与任何运行态/审计字段（seedVersion/envCheckSnapshot 等）一律不进分发面。
 */

const SEED_ENTRY_FIELDS = ["id", "name", "package", "enabled", "seeded"];

/** 从 config/apps.json 形状投影出 seeds/apps.json 形状（纯函数，两侧共用） */
export function projectSeedsAppsConfig(config) {
  const apps = (Array.isArray(config?.apps) ? config.apps : [])
    .filter((entry) => entry.seeded === true || entry.builtin === true)
    .map((entry) => {
      const projected = {};
      for (const field of SEED_ENTRY_FIELDS) {
        if (entry[field] !== undefined) projected[field] = entry[field];
      }
      projected.seeded = true; // builtin 兼容条目归一为 seeded
      projected.enabled = entry.enabled !== false;
      return projected;
    });
  // 保留 config 的其余顶层键（当前只有 apps；未来若有声明性顶层键自动跟随）
  return { ...config, apps };
}

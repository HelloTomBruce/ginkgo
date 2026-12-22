/**
 * 平台 ↔ 应用版本契约。
 *
 * 为什么需要：0.3.0 之前应用无法表达"我要哪个版本的平台"，宿主也无法拒绝不兼容包
 * ——第三方应用只能"祈祷兼容"，不兼容只能运行时 TypeError。契约三件套：
 *   1. `AppManifest.engines.platform`：应用要求的**平台**版本范围（semver range）；
 *   2. `AppManifest.clientAbi`：应用编译时针对的 `__GINKGO_RUNTIME__` ABI 版本；
 *   3. 宿主侧常量：`PLATFORM_APP_API_VERSION`（随平台发布推进）与
 *      `CLIENT_RUNTIME_ABI_VERSION`（只在破坏性变更时 +1，只增不减）。
 *
 * 判定逻辑收敛为纯函数 `checkAppCompatibility`：宿主三条装载路径
 * （bootstrap / packageManager / seedInstaller）与安装预检共用同一实现，
 * 不兼容 → 不注册，错误文案直接可读。
 *
 * 兼容策略（宽容旧包，锁定新包）：
 *   - 应用未声明 `engines` / `clientAbi` → 视为"未知旧包"：**放行**，
 *     由调用方标记 `unverified`（宿主打告警，UI 显示"未验证"）；0.4 收紧为拒绝；
 *   - 应用声明的范围**不含**当前平台版本 → 拒绝；
 *   - 应用 `clientAbi` > 宿主 ABI → 拒绝（应用比宿主新，必然用到不存在的 shim）；
 *     应用 `clientAbi` < 宿主 ABI → 允许（宿主向后兼容旧 ABI，除非哪天真做不到）。
 */

/** 当前平台对外承诺的应用 API 版本（随平台 minor 推进；发布流程改这里） */
export const PLATFORM_APP_API_VERSION = "0.3.0";

/** 客户端运行期 ABI：`window.__GINKGO_RUNTIME__` 的形状版本（只增不减）。
 * 0.5 起 = 2：AppClientRuntimeExports 换形（`dashboardLibrary` 改名
 * `uiSpecLibrary`、新增 `MessageBlockExtension` 槽位）——旧 ABI 1 宿主不读
 * 新导出键，应用据此声明 clientAbi=2 使旧宿主正确拒绝。 */
export const CLIENT_RUNTIME_ABI_VERSION = 2;

/** 最小 semver range 判定：只支持 `x.y.z` / `^x.y.z` / `>=x.y[.z]` / `<x.y[.z]` 与
 *  空格连接的与组合——刻意不引第三方 semver 库（零新增依赖；应用作者用得到的能力
 *  就是这几个，复杂 range 由文档引导写成 `>=a <b`）。 */
function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

function satisfiesRange(version: string, range: string): boolean {
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    // 去掉可能的 "v" 前缀
    const spec = part.replace(/^v/, "");
    if (spec === "*" || spec === "x") return true;
    if (spec.startsWith(">=")) return compareSemver(version, spec.slice(2)) >= 0;
    if (spec.startsWith(">")) return compareSemver(version, spec.slice(1)) > 0;
    if (spec.startsWith("<=")) return compareSemver(version, spec.slice(2)) <= 0;
    if (spec.startsWith("<")) return compareSemver(version, spec.slice(1)) < 0;
    if (spec.startsWith("^")) {
      // 标准 caret 语义：^1.2.3 → >=1.2.3 <2.0.0；^0.3.0 → >=0.3.0 <0.4.0（0.x 锁
      // minor，左第一位非零段不变）；^0.0.3 → 恰好 0.0.3。
      const base = spec.slice(1);
      const [maj, min, pat] = base
        .split(".")
        .map((n) => Number.parseInt(n, 10) || 0);
      const v = version.split(".").map((n) => Number.parseInt(n, 10) || 0);
      if (maj > 0) return v[0] === maj && compareSemver(version, base) >= 0;
      if (min > 0) return v[0] === 0 && v[1] === min && compareSemver(version, base) >= 0;
      return v[0] === 0 && v[1] === 0 && v[2] === pat;
    }
    // 精确版本（也兼容 `=x.y.z`）
    const exact = spec.startsWith("=") ? spec.slice(1) : spec;
    return compareSemver(version, exact) === 0;
  });
}

export interface AppCompatManifest {
  version?: string;
  engines?: { platform?: string };
  clientAbi?: number;
}

export interface HostRuntimeInfo {
  /** 平台对外承诺的应用 API 版本（即 PLATFORM_APP_API_VERSION） */
  platformVersion: string;
  /** 宿主客户端 ABI（即 CLIENT_RUNTIME_ABI_VERSION） */
  clientAbi: number;
}

export type AppCompatibility =
  | { ok: true; unverified: false }
  | { ok: true; unverified: true; reason: "no-engines" | "no-client-abi" }
  | { ok: false; reason: "platform" | "abi"; detail: string };

/**
 * 判定应用与当前宿主是否兼容（纯函数，宿主与应用两侧共用）。
 *
 * 返回三态：兼容且已声明（ok/unverified=false）、兼容但未声明（ok/unverified=true，
 * 调用方应打"未验证"告警）、不兼容（ok=false，detail 面向用户可直接展示）。
 */
export function checkAppCompatibility(
  app: AppCompatManifest,
  host: HostRuntimeInfo
): AppCompatibility {
  const range = app.engines?.platform?.trim();
  if (!range) {
    // 未声明平台要求：未知旧包，放行但标记未验证
    if (app.clientAbi === undefined) {
      return { ok: true, unverified: true, reason: "no-engines" };
    }
    // 声明了 ABI 但没声明 platform：ABI 可判，platform 视为未声明
    if (app.clientAbi > host.clientAbi) {
      return {
        ok: false,
        reason: "abi",
        detail: `应用要求客户端 ABI ${app.clientAbi}，当前宿主仅支持 ${host.clientAbi}——请升级平台到兼容版本`,
      };
    }
    return { ok: true, unverified: true, reason: "no-engines" };
  }

  if (!satisfiesRange(host.platformVersion, range)) {
    return {
      ok: false,
      reason: "platform",
      detail: `应用要求平台 ${range}，当前平台为 ${host.platformVersion}——请升级或更换应用版本`,
    };
  }

  if (app.clientAbi !== undefined && app.clientAbi > host.clientAbi) {
    return {
      ok: false,
      reason: "abi",
      detail: `应用要求客户端 ABI ${app.clientAbi}，当前宿主仅支持 ${host.clientAbi}——请升级平台到兼容版本`,
    };
  }

  return app.clientAbi === undefined
    ? { ok: true, unverified: true, reason: "no-client-abi" }
    : { ok: true, unverified: false };
}

/** 宿主当前运行时信息（从本包常量取，避免调用方手抄两个数字） */
export function currentHostRuntime(): HostRuntimeInfo {
  return { platformVersion: PLATFORM_APP_API_VERSION, clientAbi: CLIENT_RUNTIME_ABI_VERSION };
}

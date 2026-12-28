import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * app-sdk 运行时解析（CLI 侧共享桥——唯一的 app-sdk 事实入口）。
 *
 * 为什么需要：CLI 的 bin/lib 是纯 .mjs 启动器，不静态依赖 app-sdk；
 * 但 `ginkgo create`（平台契约盖章）、`ginkgo capabilities`（能力目录）、
 * `ginkgo app validate`（兼容判定）、CONTRACT.md 生成都要读当前平台的
 * app-sdk 常量/目录。解析链（先到先得）：
 *   1. 裸说明符 "@ginkgolab/app-sdk"——发布形态（bundleDependencies 随包）；
 *   2. <cliRoot>/runtime/node_modules/@ginkgolab/app-sdk/dist/index.js——
 *      仓库开发形态（assemble-cli 组装的 standalone 闭包）；
 *   3. <cliRoot>/../ginkgo-app-sdk/dist/index.js——仓库 workspace 兄弟包
 *      （assemble 未跑时的兜底；dist 缺失时同样失败）。
 * 全部失败返回 null：调用方回退静态值 + 告警（守卫测试防漂移）。
 *
 * options.requireSymbols：候选模块必须含全部符号才被接受——runtime 副本
 * 可能滞后于 workspace 源码（旧 assemble 产物缺新导出），含符号校验让
 * 解析自动跳过陈旧候选落到新鲜通道。
 */
export async function resolveAppSdk(cliPkgRoot, { requireSymbols = [] } = {}) {
  const acceptable = (mod) =>
    mod && requireSymbols.every((symbol) => mod[symbol] !== undefined);
  try {
    const mod = await import("@ginkgolab/app-sdk");
    if (acceptable(mod)) return mod;
  } catch {
    // 继续下一条通道
  }
  const candidates = [
    path.join(cliPkgRoot, "runtime", "node_modules", "@ginkgolab", "app-sdk", "dist", "index.js"),
    path.join(cliPkgRoot, "..", "ginkgo-app-sdk", "dist", "index.js"),
  ];
  for (const candidate of candidates) {
    try {
      const mod = await import(pathToFileURL(candidate).href);
      if (acceptable(mod)) return mod;
    } catch {
      // 继续下一条通道
    }
  }
  return null;
}

// ========== 平台契约静态回退（唯一登记处；守卫测试与 app-sdk 常量对齐） ==========

export const FALLBACK_PLATFORM_VERSION = "0.3.0";
// 与 app-sdk CLIENT_RUNTIME_ABI_VERSION 对齐（0.5 契约换形起 = 2）
export const FALLBACK_CLIENT_ABI = 2;

/**
 * 平台契约读取（create 盖章 / validate 兼容判定共用）。
 * 返回 { platformVersion, clientAbi, source: "app-sdk" | "fallback" }。
 * **fallback 不再是可用形态（O8 / TASK-129 硬化）**：create / validate 的
 * 调用方对 source !== "app-sdk" 一律显式错误退出（静态回退值盖章/判定会
 * 产出与宿主不一致的 ABI 结论）——本函数保留回退分支仅为返回形状完整，
 * 供调用方识别 fallback 并拒判。
 */
export async function loadPlatformInfo(cliPkgRoot) {
  const sdk = await resolveAppSdk(cliPkgRoot, {
    requireSymbols: ["PLATFORM_APP_API_VERSION", "CLIENT_RUNTIME_ABI_VERSION"],
  });
  if (
    sdk &&
    typeof sdk.PLATFORM_APP_API_VERSION === "string" &&
    typeof sdk.CLIENT_RUNTIME_ABI_VERSION === "number"
  ) {
    return {
      platformVersion: sdk.PLATFORM_APP_API_VERSION,
      clientAbi: sdk.CLIENT_RUNTIME_ABI_VERSION,
      source: "app-sdk",
    };
  }
  return {
    platformVersion: FALLBACK_PLATFORM_VERSION,
    clientAbi: FALLBACK_CLIENT_ABI,
    source: "fallback",
  };
}

/**
 * CAPABILITY_CATALOG 读取（capabilities / CONTRACT.md 共用）。
 * 返回目录数组或 null（不可用时由调用方降级并告警）。
 */
export async function resolveCapabilityCatalog(cliPkgRoot) {
  const sdk = await resolveAppSdk(cliPkgRoot, {
    requireSymbols: ["CAPABILITY_CATALOG"],
  });
  if (!sdk || !Array.isArray(sdk.CAPABILITY_CATALOG)) return null;
  return sdk.CAPABILITY_CATALOG;
}

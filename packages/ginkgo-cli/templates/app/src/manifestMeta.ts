import type { AppManifest } from "@ginkgolab/app-sdk";

/**
 * 应用 manifest（纯元数据，服务端安全）。
 * catalog: manifest.* —— 全量声明面见 `ginkgo capabilities`（kind=manifest-field）。
 *
 * - `id` / `package`：id 词汇 /^[a-z0-9][a-z0-9_-]{0,63}$/；package 必须与本包
 *   package.json name 一致（安装器交叉校验防冒名）；
 * - `engines.platform` / `clientAbi`：兼容性声明（ginkgo create 按当前平台盖章）。
 *   0.4 起未声明的包**拒绝装载**（dev-link 与安装同口径）；
 * - `clientEntry`：客户端 IIFE 产物路径（由 tsup clientRuntimeBuild 产出）。
 */
export const appManifest: AppManifest = {
  id: "__APP_ID__",
  name: "__APP_NAME__",
  description: "__APP_DESCRIPTION__",
  icon: "Sparkles",
  version: "0.1.0",
  package: "__PACKAGE_NAME__",
  engines: { platform: "__PLATFORM_RANGE__" },
  clientAbi: __CLIENT_ABI__,
  clientEntry: "dist/client-runtime.global.js",
  /**
   * 产物自包含的依赖（安装态供给契约）：安装器见到它们即「零安装」。
   * serverInstallBuild 构建期断言会锁死它与产物实际内联面——**不一致即构建
   * 失败**；新增依赖（并内联进产物）时必须同步本清单。
   */
  bundledDeps: ["@ginkgolab/app-sdk"],
};

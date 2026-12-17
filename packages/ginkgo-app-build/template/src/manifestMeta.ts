import type { AppManifest } from "@ginkgolab/app-sdk";

/**
 * 模板 manifest（纯元数据，服务端安全）。
 *
 * - `package` 必须与本包 package.json name 一致（安装器交叉校验防冒名）；
 * - `engines.platform` / `clientAbi`：兼容性声明。未声明会以"未验证"放行，
 *   0.4 起未声明的包将被拒绝安装——发布前务必声明；
 * - `clientEntry`：客户端 IIFE 产物路径（由 tsup clientRuntimeBuild 产出）。
 */
export const templateManifest: AppManifest = {
  id: "myapp",
  name: "我的应用",
  description: "基于 @ginkgolab/app-build 模板创建的 Ginkgo 应用",
  icon: "Sparkles",
  version: "0.1.0",
  package: "@scope/ginkgo-app-template",
  clientEntry: "dist/client-runtime.global.js",
  /** 产物自包含的依赖（安装态供给契约）：serverInstallBuild 构建期断言会校验它与产物一致 */
  bundledDeps: ["@ginkgolab/app-sdk"],
};

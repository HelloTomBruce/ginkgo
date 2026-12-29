import type { AppManifest } from "@ginkgolab/app-sdk";

/**
 * 应用 manifest（纯元数据，服务端安全）。
 * catalog: manifest.* —— 全量声明面见 `ginkgo capabilities`（kind=manifest-field）。
 *
 * - `id` / `package`：id 词汇 /^[a-z0-9][a-z0-9_-]{0,63}$/；package 必须与本包
 *   package.json name 一致（安装器交叉校验防冒名）；
 * - `engines.platform` / `clientAbi`：兼容性声明（ginkgo create 按当前平台盖章）。
 *   0.4 起未声明的包**拒绝装载**（dev-link 与安装同口径）；
 * - `clientEntry`：客户端 IIFE 产物路径（由 tsup clientRuntimeBuild 产出）；
 * - `permissions`：最小权限申请清单（接入指南 §4.9 / RFC-2 §10.2 声明样式）。
 *   必须覆盖 server.ts 四处消费：toolPermissions 所需权限、actionPolicies/
 *   httpHandlers 的 requiredPermissions、以及按声明注入的 ctx 通道（本模板用
 *   app.storage → ctx.storage，default deny：不声明 = 通道缺席）。
 */
export const appManifest: AppManifest = {
  id: "__APP_ID__",
  name: "__APP_NAME__",
  description: "__APP_DESCRIPTION__",
  icon: "Sparkles",
  version: "0.1.0",
  package: "__PACKAGE_NAME__",
  /**
   * ① 权限声明（与 server.ts 的 toolPermissions/actionPolicies/httpHandlers
   * policy 成对维护——conformance 四声明之一）。未声明 = 请求本机完整访问权
   * （全权握手），最小化申请是第三方应用纪律。
   */
  permissions: ["app.storage"],
  engines: { platform: "__PLATFORM_RANGE__" },
  clientAbi: __CLIENT_ABI__,
  clientEntry: "dist/client-runtime.global.js",
  /**
   * 产物自包含的依赖（安装态供给契约）：安装器见到它们即「零安装」。
   * serverInstallBuild 构建期断言会锁死它与产物实际内联面——**不一致即构建
   * 失败**；新增依赖（并内联进产物）时必须同步本清单。C1 形态迁移后
   * `zod`（defineTool inputSchema 运行时）进本清单内联；`ai` 外置依赖已随
   * defineTools 迁移移除（DEC-1798544770458）。
   */
  bundledDeps: ["@ginkgolab/app-sdk", "zod"], // zod：defineTool 的 inputSchema 运行时依赖（产物内联）
};

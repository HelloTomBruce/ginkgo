import type { AppPackageDefinition } from "./types";
import { assertValidAppDefinition } from "./validate";

/**
 * 应用包定义助手：提供字段级类型补全 + **runtime 档验证**（三档收敛，validate.ts）。
 * errors（结构必填缺失）抛出；warnings（未知能力/权限词汇）console.warn 不拦截
 * （前向兼容第三方）。规则唯一声明在 validate.ts——本函数不再手写校验。
 *
 * @example
 * ```ts
 * export default defineApp({
 *   manifest: { id: "devops", name: "研发效能助手", description: "...", icon: "GitBranch" },
 *   client: { welcomeMessage: "...", presetQueries: [...] },
 *   server: { requiredCapabilities: ["workspace_sandbox"] },
 * });
 * ```
 */
export function defineApp(config: AppPackageDefinition): AppPackageDefinition {
  const { warnings } = assertValidAppDefinition(config, "runtime");
  for (const warning of warnings) {
    console.warn(`[defineApp] ${warning}`);
  }
  return config;
}

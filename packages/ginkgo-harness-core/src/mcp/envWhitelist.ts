/**
 * MCP stdio 子进程环境白名单（A2，详设 docs/security-track-a-plan.md §2）。
 *
 * 为什么在 harness-core：transports 在本包；harness-core → sandbox 为逆向依赖，
 * 不可 import 沙箱的 SAFE_ENV_KEYS——两份清单**语义同源、有意各持一份**（键集
 * 基线取自 sandbox/tools.ts 的 SAFE_ENV_KEYS 18 键），漂移由守卫测试告警
 * （src/lib/apps/mcp-env-drift-guard.test.ts，A2-b 落地）。
 *
 * 语义：`mergedEnv = (BASE ∩ process.env) + config.env`——配置显式项最高优先级
 * （用户为特定 server 补 PYTHONPATH 等走 mcp-servers.json 的 env 字段）。
 * 宿主专属变量（API Key 等）从此不再进入模型可配置的子进程环境。
 */

/** 白名单基线键集（与 sandbox SAFE_ENV_KEYS 18 键同源 + Windows 关键键；漂移守卫盯差集） */
export const MCP_STDIO_ENV_BASE_KEYS: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "TERM",
  "COLUMNS",
  "LINES",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  // Windows 宿主 stdio（cmd.exe / npm.cmd）必需；Unix 上天然缺席即不进 env
  "SystemRoot",
  "COMSPEC",
  "windir",
] as const;

/** 关键缺失键：缺了 server 大概率起不来（启动诊断直接报，而非静默降级）。
 * 仅 PATH 硬报（评审 C3：HOME 在容器/systemd 最小环境常缺省，硬抛会让升级后
 * MCP 全灭——缺失进 warnings 软提示）。 */
export const MCP_STDIO_ENV_CRITICAL_KEYS: readonly string[] = ["PATH"];

/** 软提示键：缺失常见且多数 server 可容忍（部署形态差异，不阻断） */
export const MCP_STDIO_ENV_WARNING_KEYS: readonly string[] = ["HOME"];

export interface McpStdioEnvResult {
  /** 收口后的子进程环境（白名单 ∩ 宿主 env + 配置显式项覆盖） */
  env: Record<string, string>;
  /** 白名单收口后仍缺失的关键键（调用方决定报错或降级） */
  missingCriticalKeys: string[];
  /** 软提示缺失键（不阻断，诊断日志用） */
  missingWarningKeys: string[];
}

/**
 * 纯函数构建器：收口 stdio 子进程环境。
 * `config.env` 显式项最高优先级（既可补白名单外键，也可覆写白名单键的取值）。
 */
export function buildMcpStdioEnv(
  processEnv: Record<string, string | undefined>,
  configEnv?: Record<string, string>
): McpStdioEnvResult {
  const env: Record<string, string> = {};
  for (const key of MCP_STDIO_ENV_BASE_KEYS) {
    const value = processEnv[key];
    if (typeof value === "string" && value.length > 0) {
      env[key] = value;
    }
  }
  if (configEnv) {
    for (const [key, value] of Object.entries(configEnv)) {
      if (typeof value === "string") env[key] = value;
    }
  }
  const missingCriticalKeys = MCP_STDIO_ENV_CRITICAL_KEYS.filter(
    (key) => !(key in env) || env[key].length === 0
  );
  const missingWarningKeys = MCP_STDIO_ENV_WARNING_KEYS.filter(
    (key) => !(key in env) || env[key].length === 0
  );
  return { env, missingCriticalKeys, missingWarningKeys };
}

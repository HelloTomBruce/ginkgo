import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { MCPServerConfig, MCPTransportType } from "./types";
import { buildMcpStdioEnv } from "./envWhitelist";

/**
 * 根据服务端配置创建对应的底层 MCP Client Transport
 */
export async function createClientTransport(
  config: MCPServerConfig,
  transportOverride?: MCPTransportType
): Promise<Transport> {
  const transportType = transportOverride ?? config.transport;

  if (transportType === "stdio") {
    if (!config.command) {
      throw new Error(`[MCP] stdio 传输必须指定 command，配置 ID: ${config.id}`);
    }
    // A2-b 应急回退开关（详设 security-track-a-plan.md §2）：显式
    // HARNESS_MCP_ENV_PASSTHROUGH=1 = 全量透传（**高危**：宿主 API Key 进入
    // 模型可配置的子进程环境——仅白名单破坏现存自建 server 时临时使用）；
    // 缺省关（走下方白名单收口）。
    if (process.env.HARNESS_MCP_ENV_PASSTHROUGH === "1") {
      const legacyEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === "string") legacyEnv[k] = v;
      }
      if (config.env) {
        for (const [k, v] of Object.entries(config.env)) {
          if (typeof v === "string") legacyEnv[k] = v;
        }
      }
      return new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env: legacyEnv,
        cwd: config.cwd,
      });
    }
    // A2 环境白名单收口（详设 security-track-a-plan.md §2）：宿主专属变量
    // （API Key 等）不再进入模型可配置的子进程环境；白名单外依赖由用户在
    // mcp-servers.json 的 env 字段显式补齐（显式项最高优先级）
    const { env: whitelistEnv, missingCriticalKeys, missingWarningKeys } = buildMcpStdioEnv(
      process.env,
      config.env
    );
    if (missingCriticalKeys.length > 0) {
      throw new Error(
        `[MCP] stdio 环境白名单收口后缺少关键变量：${missingCriticalKeys.join(", ")}。` +
          `请在 mcp-servers.json 的 env 字段显式补齐（如 {"env": {"PATH": "/usr/local/bin:/usr/bin:/bin"}}），配置 ID: ${config.id}`
      );
    }
    if (missingWarningKeys.length > 0) {
      // 软提示不阻断（评审 C3：HOME 在容器/systemd 最小环境常缺省）
      console.warn(
        `[MCP] stdio 环境缺少软提示变量（不阻断，需要时经 env 字段补齐）：${missingWarningKeys.join(", ")}，配置 ID: ${config.id}`
      );
    }

    return new StdioClientTransport({
      command: config.command,
      args: config.args ?? [],
      env: whitelistEnv,
      cwd: config.cwd,
    });
  }

  if (!config.url) {
    throw new Error(`[MCP] ${transportType} 传输必须指定 url，配置 ID: ${config.id}`);
  }

  const targetUrl = new URL(config.url);
  if (config.params) {
    for (const [key, value] of Object.entries(config.params)) {
      targetUrl.searchParams.set(key, value);
    }
  }

  const headers = config.headers ?? {};

  if (transportType === "streamable_http") {
    return new StreamableHTTPClientTransport(targetUrl, {
      requestInit: { headers },
    });
  }

  // transport === "sse"
  return new SSEClientTransport(targetUrl, {
    requestInit: { headers },
  });
}

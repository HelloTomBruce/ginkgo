import fs from "node:fs/promises";
import fsSync from "node:fs";
import {
  MCPClientManager,
  type MCPServerConfig,
} from "@ginkgolab/harness-core/mcp";
import { getMcpServersFile, writeJsonAtomic } from "@/lib/storagePaths";
import { readSecretSync, removeSecretSync, writeSecretSync } from "@/lib/secrets";

export interface StoredMcpServer extends MCPServerConfig {
  enabled?: boolean;
  /**
   * 落盘引用：`mcp/<id>` → `<root>/secrets/mcp/<id>.json`（0600）。
   * `headers` 里常是 API token，不能留在可被备份/贴进 issue 的 config 文件里。
   */
  secretRef?: string;
}

const MCP_SECRET_GROUP = "mcp";

/** 读秘密里的 headers（缺失/损坏返回 null，不阻断 MCP 配置载入） */
function readHeadersSecret(id: string): Record<string, string> | null {
  try {
    const stored = readSecretSync<{ headers?: unknown }>(MCP_SECRET_GROUP, id);
    const headers = stored?.headers;
    if (!headers || typeof headers !== "object") return null;
    return Object.fromEntries(
      Object.entries(headers as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string"
      )
    );
  } catch {
    return null;
  }
}

/** 内联 headers 的服务器（历史格式）：合并秘密后返回可直接使用的配置 */
function hydrateServer(server: StoredMcpServer): StoredMcpServer {
  if (!server.secretRef) return server;
  const headers = readHeadersSecret(server.id);
  return headers ? { ...server, headers } : server;
}

/** 拆分配置：headers 落 secrets/，配置只留 secretRef（幂等） */
function splitServerSecrets(server: StoredMcpServer): StoredMcpServer {
  const headers = server.headers;
  if (!headers || Object.keys(headers).length === 0) return server;
  writeSecretSync(MCP_SECRET_GROUP, server.id, { headers });
  const rest: StoredMcpServer = { ...server };
  delete rest.headers;
  return { ...rest, secretRef: `${MCP_SECRET_GROUP}/${server.id}` };
}

/**
 * 一次性迁移：把 config 里的内联 headers 搬进 secrets/（幂等）。
 *
 * 返回迁移条数；失败不阻断（保留旧格式继续工作，下次保存仍会拆分）。
 */
export function migrateMcpSecretsSync(): number {
  let servers: StoredMcpServer[];
  try {
    if (!fsSync.existsSync(configFile())) return 0;
    const parsed = JSON.parse(fsSync.readFileSync(configFile(), "utf-8"));
    if (!Array.isArray(parsed)) return 0;
    servers = parsed as StoredMcpServer[];
  } catch {
    return 0;
  }
  const inline = servers.filter(
    (s) => !s.secretRef && s.headers && Object.keys(s.headers).length > 0
  );
  if (inline.length === 0) return 0;
  try {
    const split = servers.map(splitServerSecrets);
    // 与正常保存（writeJsonAtomic）同一原子性：迁移期掉电/崩溃不能留下半截 JSON
    // ——MCP 配置损坏会让所有 MCP 源静默降级（2026-12 评审 Required）
    const tmp = `${configFile()}.${process.pid}.tmp`;
    fsSync.writeFileSync(tmp, JSON.stringify(split, null, 2) + "\n", "utf-8");
    fsSync.renameSync(tmp, configFile());
    return inline.length;
  } catch {
    return 0;
  }
}

/**
 * 配置路径惰性解析：存储根可能来自显式配置或宿主引导，
 * 不能在模块加载期固化（否则会先于引导算出 cwd 而分裂存储）。
 */
function configFile(): string {
  return getMcpServersFile();
}

let globalManager: MCPClientManager | null = null;

export function getMcpManager(): MCPClientManager {
  if (!globalManager) {
    const migrated = migrateMcpSecretsSync();
    if (migrated > 0) {
      console.log(
        `[mcpStore] 已把 ${migrated} 个 MCP 服务的 headers 迁入 secrets/（config 不再保存令牌）`
      );
    }
    globalManager = new MCPClientManager();
    // 启动时载入已配置并启用的 servers
    const servers = loadMcpServersSync();
    const enabledServers = servers.filter((s) => s.enabled !== false);
    if (enabledServers.length > 0) {
      globalManager.registerServers(enabledServers);
    }
  }
  return globalManager;
}

export function loadMcpServersSync(): StoredMcpServer[] {
  try {
    if (!fsSync.existsSync(configFile())) {
      return [];
    }
    const content = fsSync.readFileSync(configFile(), "utf-8");
    const parsed = JSON.parse(content);
    return Array.isArray(parsed)
      ? (parsed as StoredMcpServer[]).map(hydrateServer)
      : [];
  } catch (err) {
    console.error("[mcpStore] 读取 config/mcp-servers.json 失败:", err);
    return [];
  }
}

export async function loadMcpServers(): Promise<StoredMcpServer[]> {
  try {
    const exists = await fs
      .access(configFile())
      .then(() => true)
      .catch(() => false);
    if (!exists) return [];
    const content = await fs.readFile(configFile(), "utf-8");
    const parsed = JSON.parse(content);
    return Array.isArray(parsed)
      ? (parsed as StoredMcpServer[]).map(hydrateServer)
      : [];
  } catch (err) {
    console.error("[mcpStore] 异步读取 config/mcp-servers.json 失败:", err);
    return [];
  }
}

export async function saveMcpServers(servers: StoredMcpServer[]): Promise<void> {
  // 先读旧清单，算出被删除的条目，连同它们的秘密一起清理
  const previous = new Set(loadMcpServersSync().map((s) => s.id));
  const nextIds = new Set(servers.map((s) => s.id));
  for (const id of previous) {
    if (!nextIds.has(id)) removeSecretSync(MCP_SECRET_GROUP, id);
  }

  const split = servers.map(splitServerSecrets);
  await writeJsonAtomic(configFile(), split);

  // 同步刷新运行中的 manager（用合并后的完整配置，headers 才能生效）
  const mgr = getMcpManager();
  const enabledServers = servers.filter((s) => s.enabled !== false);
  mgr.registerServers(enabledServers);
}

export async function probeMcpServer(config: MCPServerConfig): Promise<{
  ok: boolean;
  latencyMs: number;
  actualTransport?: "stdio" | "sse" | "streamable_http";
  tools: Array<{ name: string; description?: string }>;
  /** 服务端 initialize 返回的使用说明（将注入系统提示——探活面板可审计展示） */
  instructions?: string;
  /** 服务端自报名称/版本（serverInfo） */
  serverName?: string;
  serverVersion?: string;
  error?: string;
}> {
  const start = Date.now();
  const tempManager = new MCPClientManager();
  // 探活上限 15s：既传给 clientManager 作为连接/拉取的硬超时，
  // 也是下方总兜底的基础——探活是「测试连接」按钮的同步等待，必须有限时返回
  const probeTimeoutMs = Math.min(config.timeoutMs || 15000, 15000);
  tempManager.registerServer({ ...config, timeoutMs: probeTimeoutMs });

  // 总兜底超时（内层硬超时 + 5s 收尾缓冲）：任何未知挂起都不得击穿有限等待。
  // 注：HTTP 双协议协商最坏为内层链式 45s（主 15s + 回退 15s + 拉取 15s），
  // 外层 20s 必然封顶 UX；在途回退由内层自己的 timer + catch-close 最终清理
  // （滞后于响应，但无泄漏——评审 FYI 记录，调预算时勿误判缓冲语义）。
  let raceTimer: NodeJS.Timeout | undefined;
  const raceTimeout = (ms: number) =>
    new Promise<never>((_, reject) => {
      raceTimer = setTimeout(
        () => reject(new Error(`探活超时（${ms}ms）——服务未在期限内完成连接与握手`)),
        ms
      );
    });

  try {
    const tools = await Promise.race([
      tempManager.listTools(config.id),
      raceTimeout(probeTimeoutMs + 5000),
    ]);
    const latencyMs = Date.now() - start;
    const status = tempManager.getStatus(config.id);
    return {
      ok: true,
      latencyMs,
      actualTransport: status?.transport || config.transport,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
      })),
      // 可审计性（评审 Optional）：用户在保存前就能看到该服务将向系统提示
      // 注入的使用说明——第三方文本进系统提示不该是黑盒
      ...(status?.instructions ? { instructions: status.instructions } : {}),
      ...(status?.serverName ? { serverName: status.serverName } : {}),
      ...(status?.serverVersion ? { serverVersion: status.serverVersion } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (raceTimer) clearTimeout(raceTimer);
    await tempManager.disconnectAll().catch(() => {});
  }
}

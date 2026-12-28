import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { createClientTransport } from "./transports";
import type {
  MCPClientStatus,
  MCPServerConfig,
  MCPToolCallResult,
  MCPTransportType,
} from "./types";

const SESSION_EXPIRED_RE =
  /session not found|session expired|invalid session|session_id invalid/i;

interface ManagedClient {
  config: MCPServerConfig;
  client?: Client;
  connectPromise?: Promise<Client>;
  tools: Tool[];
  status: MCPClientStatus;
  /**
   * 上次连接失败时刻（快速失败冷却窗口依据）：连接失败（多为 transport
   * 错配/服务离线，需 timeoutMs 才能判死）后，冷却窗口内的重试直接拒绝，
   * 不再每轮重付完整 connect 超时——此前每轮 assembleTurn 都全额重试，
   * 实测传输错配时 30s/轮 ×N 连续烧掉。
   */
  lastConnectFailedAt?: number;
  /**
   * 注册时声明形态的冻结快照（复用比较基线）：connectWithAdaptiveTransport
   * 会**原地改写** config.transport（协商产物回写），直接 stringify 比较存量
   * config 会被协商副作用误判为「配置变更」→ 复用失效退回每轮重建。快照在
   * 注册时定格，比较只认声明形态。
   */
  declaredJson?: string;
}

/** 工具调用缺省超时（config.timeoutMs 未声明时） */
const DEFAULT_OP_TIMEOUT_MS = 30_000;

/**
 * 给无内建硬上限的 SDK 异步操作包一层硬超时。
 *
 * 为什么必须存在：MCP SDK 的 transport 层没有超时语义——SSE endpoint 事件
 * 永不到达、stdio spawn 后 start 悬置（`npx -y` 首次下载、命令是 REPL）时，
 * `client.connect()` 会**无限挂起**；请求层虽有默认 60s 超时（SDK
 * DEFAULT_REQUEST_TIMEOUT_MSEC），但探活/挂载需要远短于它的确定性上限
 * （此前 timeoutMs 只包了 callTool，探活/挂载路径完全不吃超时，「测试连接」
 * 按钮因此永久 loading）。超时后由调用方负责 transport.close() 清理
 * （stdio kill 子进程、HTTP abort 挂起请求），防止僵尸进程/连接泄漏。
 */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`[MCP] ${label} 超时 (${timeoutMs}ms)`)),
      timeoutMs
    );
  });
  // 迟到 rejection 观测点（评审 Nit）：race 定稿后底层才报的失败（如 transport
  // 被 close 触发的 ECONNRESET）不参与本次结果，但也不该无声消失。
  promise.catch((err: unknown) => {
    console.debug(
      `[MCP] ${label} 迟到失败（已不参与本次结果）:`,
      err instanceof Error ? err.message : err
    );
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 通用 MCP 客户端连接与生命周期管理中心 (对标 Cursor / Claude Desktop MCP Manager)
 */
export class MCPClientManager {
  private readonly servers = new Map<string, ManagedClient>();

  /**
   * 注册并配置一个 MCP Server（懒连接或即时连接）
   */
  registerServer(config: MCPServerConfig): void {
    const incomingJson = JSON.stringify(config);
    const existing = this.servers.get(config.id);
    if (existing) {
      // 声明形态快照相等 → 复用现存条目：连接、工具缓存与状态全部保活。
      // 此前无条件 disconnect 重建——而 turnAssembly 每轮 assembleTurn 都会
      // registerServers，健康连接被每轮拆除（传输正常时白付重连 RTT；传输
      // 错配时每轮重付完整 timeoutMs）。比较基线用**注册时快照**而非存量
      // config：协商会原地改写 config.transport，活值比较会被自身副作用
      // 误判为「配置变更」→ 复用静默失效退回每轮重建。
      if (existing.declaredJson === incomingJson) {
        return;
      }
      this.disconnect(config.id).catch(() => {});
    }
    this.servers.set(config.id, {
      config,
      declaredJson: incomingJson,
      tools: [],
      status: {
        serverId: config.id,
        connected: false,
        transport: config.transport,
        toolCount: 0,
      },
    });
  }

  /**
   * 批量注册 MCP Servers
   */
  registerServers(configs: MCPServerConfig[]): void {
    for (const conf of configs) {
      this.registerServer(conf);
    }
  }

  /**
   * 获取或建立与指定 MCP Server 的连接
   */
  async getClient(serverId: string): Promise<Client> {
    const managed = this.servers.get(serverId);
    if (!managed) {
      throw new Error(`[MCP] 未注册的 MCP Server: ${serverId}`);
    }

    if (managed.client) {
      return managed.client;
    }

    if (managed.connectPromise) {
      return managed.connectPromise;
    }

    // 连接失败冷却窗口内的重试快速失败：上次刚以 timeoutMs 判死的连接
    // （服务离线/transport 错配）不可能在窗口内自愈，重试只会让每轮
    // assembleTurn 都重付完整超时。窗口取 config.timeoutMs（与判死耗时
    // 同量级），窗口过后首次调用允许真实重试（自愈/配置修复即时生效）。
    const cooldownMs = managed.config.timeoutMs ?? DEFAULT_OP_TIMEOUT_MS;
    if (
      managed.lastConnectFailedAt !== undefined &&
      Date.now() - managed.lastConnectFailedAt < cooldownMs
    ) {
      throw new Error(
        `[MCP] 服务 [${serverId}] 连接冷却中（上次失败: ${
          managed.status.lastError ?? "未知"
        }），${cooldownMs}ms 窗口后重试`
      );
    }

    managed.connectPromise = (async () => {
      try {
        const { client, activeTransport } =
          await this.connectWithAdaptiveTransport(managed.config);

        managed.client = client;
        managed.status.connected = true;
        managed.status.transport = activeTransport;
        managed.config.transport = activeTransport;
        managed.status.lastConnectedAt = Date.now();
        managed.status.lastError = undefined;
        // 连接成功即出冷却窗口（此前失败标记作废，后续断线重连不受限）
        managed.lastConnectFailedAt = undefined;

        // 自动拉取工具列表（transport 层悬置时同样无限等——挂起时关闭连接并
        // 抛错，避免「已连接但不可用」的僵尸客户端留在池里）
        const opTimeoutMs = managed.config.timeoutMs ?? DEFAULT_OP_TIMEOUT_MS;
        const { tools } = await withTimeout(
          client.listTools(),
          opTimeoutMs,
          `拉取工具列表 [${managed.config.id}]`
        );
        managed.tools = tools;
        managed.status.toolCount = tools.length;

        // 捕获 server 级介绍（initialize 握手产物）：协议专门面向模型设计的
        // 使用说明与自报身份——此前被丢弃，系统提示注入的数据源
        managed.status.instructions = client.getInstructions() || undefined;
        const serverInfo = client.getServerVersion();
        managed.status.serverName = serverInfo?.name;
        managed.status.serverVersion = serverInfo?.version;

        // 代际校验（评审 R2）：连接+拉取期间配置可能被 registerServer 同 id
        // 重建（每轮 assembleTurn / 保存配置都会触发）——旧条目已被孤儿化，
        // 把 client 写回去就是「无人引用、永不 close」的泄漏（stdio 即残留
        // 活子进程）。检查放在完成前：connect 与 listTools 两个窗口都覆盖。
        if (this.servers.get(serverId) !== managed) {
          await client.close().catch(() => {});
          throw new Error(
            `[MCP] 服务 [${serverId}] 的连接已过期（配置被重新注册）——请重试`
          );
        }

        return client;
      } catch (err) {
        // 连接或首次拉取失败：关闭已建立的底层连接（防止半开连接泄漏），
        // 并清除可能残留的旧 server 介绍（失败连接不得继续对外宣称旧身份）
        if (managed.client) {
          await managed.client.close().catch(() => {});
          managed.client = undefined;
        }
        managed.status.instructions = undefined;
        managed.status.serverName = undefined;
        managed.status.serverVersion = undefined;
        managed.status.connected = false;
        managed.status.lastError =
          err instanceof Error ? err.message : String(err);
        // 记录失败时刻：getClient 冷却窗口快速失败的依据（成功连接时清除）
        managed.lastConnectFailedAt = Date.now();
        throw err;
      } finally {
        managed.connectPromise = undefined;
      }
    })();

    return managed.connectPromise;
  }

  /**
   * 获取指定 Server 暴露的所有 MCP Tool
   */
  async listTools(serverId: string): Promise<Tool[]> {
    const client = await this.getClient(serverId);
    const managed = this.servers.get(serverId)!;

    return this.withSessionRetry(serverId, async () => {
      const { tools } = await client.listTools();
      managed.tools = tools;
      managed.status.toolCount = tools.length;

      if (managed.config.allowedTools && managed.config.allowedTools.length > 0) {
        const allowedSet = new Set(managed.config.allowedTools);
        return tools.filter((t) => allowedSet.has(t.name));
      }
      return tools;
    });
  }

  /**
   * 执行指定的 MCP 工具调用
   */
  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<MCPToolCallResult> {
    const managed = this.servers.get(serverId);
    if (!managed) {
      throw new Error(`[MCP] 未注册的 MCP Server: ${serverId}`);
    }

    return this.withSessionRetry(serverId, async () => {
      const client = await this.getClient(serverId);
      const timeoutMs = managed.config.timeoutMs ?? DEFAULT_OP_TIMEOUT_MS;

      const res = await withTimeout(
        client.callTool({ name: toolName, arguments: args }),
        timeoutMs,
        `工具调用 ${serverId}.${toolName}`
      );
      return res as MCPToolCallResult;
    });
  }

  /**
   * 断开指定 Server 连接
   */
  async disconnect(serverId: string): Promise<void> {
    const managed = this.servers.get(serverId);
    if (!managed) return;

    if (managed.client) {
      try {
        await managed.client.close();
      } catch {
        // 忽略关闭异常
      }
      managed.client = undefined;
    }
    managed.connectPromise = undefined;
    managed.status.connected = false;
  }

  /**
   * 断开所有 Server 连接并清空
   */
  async disconnectAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const serverId of this.servers.keys()) {
      tasks.push(this.disconnect(serverId));
    }
    await Promise.allSettled(tasks);
    this.servers.clear();
  }

  /**
   * 获取指定 Server 的状态快照
   */
  getStatus(serverId: string): MCPClientStatus | undefined {
    const managed = this.servers.get(serverId);
    return managed ? { ...managed.status } : undefined;
  }

  /**
   * 获取所有已注册 Server 的状态快照
   */
  getAllStatus(): MCPClientStatus[] {
    return Array.from(this.servers.values()).map((s) => ({ ...s.status }));
  }

  /**
   * 会话失效透明重试包装器（Session not found 自动重连）
   */
  private async withSessionRetry<T>(
    serverId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!SESSION_EXPIRED_RE.test(msg)) {
        throw err;
      }

      // 触发一次断开并重连重试
      await this.disconnect(serverId);
      return await fn();
    }
  }

  /**
   * 建立底层连接，针对 HTTP 类服务（SSE / Streamable HTTP）提供智能自适应协商与双向回退。
   *
   * 每段 `client.connect()` 都包硬超时（config.timeoutMs，缺省 30s）：挂死的
   * initialize 握手不再无限等待；超时即 transport.close()（stdio kill 子进程、
   * HTTP abort 挂起请求），HTTP 主协议超时按普通失败处理照常走协议回退。
   */
  private async connectWithAdaptiveTransport(
    config: MCPServerConfig
  ): Promise<{ client: Client; activeTransport: MCPTransportType }> {
    const connectTimeoutMs = config.timeoutMs ?? DEFAULT_OP_TIMEOUT_MS;

    if (config.transport === "stdio") {
      const transport = await createClientTransport(config, "stdio");
      const client = new Client(
        {
          name: `harness-mcp-client-${config.id}`,
          version: "1.0.0",
        },
        { capabilities: {} }
      );
      try {
        await withTimeout(
          client.connect(transport),
          connectTimeoutMs,
          `连接服务 [${config.id}]（stdio）`
        );
      } catch (err) {
        // 超时/失败即清理：kill 子进程、关管道，避免探活后残留僵尸进程
        await transport.close().catch(() => {});
        throw err;
      }
      return { client, activeTransport: "stdio" };
    }

    const primaryType: "sse" | "streamable_http" =
      config.transport === "streamable_http" ? "streamable_http" : "sse";
    const secondaryType: "sse" | "streamable_http" =
      primaryType === "streamable_http" ? "sse" : "streamable_http";

    let primaryError: unknown;
    try {
      const transport = await createClientTransport(config, primaryType);
      const client = new Client(
        {
          name: `harness-mcp-client-${config.id}`,
          version: "1.0.0",
        },
        { capabilities: {} }
      );
      try {
        await withTimeout(
          client.connect(transport),
          connectTimeoutMs,
          `连接服务 [${config.id}]（${primaryType}）`
        );
      } catch (err) {
        await transport.close().catch(() => {});
        throw err;
      }
      return { client, activeTransport: primaryType };
    } catch (err) {
      primaryError = err;
    }

    // 协议协商回退：尝试 secondary 协议
    try {
      const fallbackTransport = await createClientTransport(
        config,
        secondaryType
      );
      const fallbackClient = new Client(
        {
          name: `harness-mcp-client-${config.id}`,
          version: "1.0.0",
        },
        { capabilities: {} }
      );
      try {
        await withTimeout(
          fallbackClient.connect(fallbackTransport),
          connectTimeoutMs,
          `连接服务 [${config.id}]（${secondaryType}）`
        );
      } catch (err) {
        await fallbackTransport.close().catch(() => {});
        throw err;
      }
      return { client: fallbackClient, activeTransport: secondaryType };
    } catch (fallbackErr) {
      const pMsg =
        primaryError instanceof Error
          ? primaryError.message
          : String(primaryError);
      const sMsg =
        fallbackErr instanceof Error
          ? fallbackErr.message
          : String(fallbackErr);
      throw new Error(
        `[MCP] 连接服务 [${config.id}] 失败 (尝试 ${primaryType}: ${pMsg}；尝试 ${secondaryType}: ${sMsg})`
      );
    }
  }
}

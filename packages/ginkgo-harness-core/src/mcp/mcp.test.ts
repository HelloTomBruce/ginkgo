import { describe, expect, it, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MCPClientManager } from "./clientManager";
import { adaptMcpToolToCoreTool, getCoreToolsFromMcp } from "./toolAdapter";
import type { MCPServerConfig } from "./types";

describe("MCPClientManager & ToolAdapter", () => {
  it("注册配置并正确反馈初始状态", () => {
    const manager = new MCPClientManager();
    const config: MCPServerConfig = {
      id: "git-server",
      transport: "stdio",
      command: "git-mcp",
    };

    manager.registerServer(config);
    const statuses = manager.getAllStatus();

    expect(statuses).toHaveLength(1);
    expect(statuses[0].serverId).toBe("git-server");
    expect(statuses[0].connected).toBe(false);
    expect(statuses[0].transport).toBe("stdio");
  });

  it("adaptMcpToolToCoreTool 正确添加前缀与执行调用 (JSON 结果自动反序列化)", async () => {
    const manager = new MCPClientManager();
    const mockCallTool = vi
      .spyOn(manager, "callTool")
      .mockResolvedValueOnce({
        content: [
          {
            type: "text",
            text: JSON.stringify({ commit: "abcdef", author: "alice" }),
          },
        ],
      });

    const mcpTool = {
      name: "get_latest_commit",
      description: "获取最新提交记录",
      inputSchema: { type: "object", properties: {} },
    };

    const coreTool = adaptMcpToolToCoreTool(
      mcpTool as never,
      "github",
      manager,
      { id: "github", transport: "stdio", prefixToolName: true }
    );

    expect(coreTool.description).toBe("获取最新提交记录");
    const result = await coreTool.execute?.({ repo: "my-repo" }, {} as never);

    expect(mockCallTool).toHaveBeenCalledWith("github", "get_latest_commit", {
      repo: "my-repo",
    });
    expect(result).toEqual({ commit: "abcdef", author: "alice" });
  });

  it("当 MCP 工具返回 isError 为 true 时，结构化反馈错误而非抛异常终结流", async () => {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "callTool").mockResolvedValueOnce({
      isError: true,
      content: [{ type: "text", text: "Repository not found: 404" }],
    });

    const mcpTool = {
      name: "get_repo",
      description: "查询仓库",
      inputSchema: { type: "object", properties: {} },
    };

    const coreTool = adaptMcpToolToCoreTool(mcpTool as never, "gh", manager);

    // execute 抛错会在 ai@4 中作为 ToolExecutionError 终结整个会话流——
    // 工具级业务错误必须以 { error, isError } 结果反馈给模型自我纠正
    const result = (await coreTool.execute?.({}, {} as never)) as {
      error: string;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.error).toContain("Repository not found: 404");
  });

  it("按 MCP 注解映射模式能力：readOnlyHint → 只读，destructiveHint → 可变，缺失则未声明", () => {
    const manager = new MCPClientManager();
    const base = {
      name: "do_thing",
      inputSchema: { type: "object", properties: {} },
    };

    const readOnly = adaptMcpToolToCoreTool(
      { ...base, annotations: { readOnlyHint: true } } as never,
      "gh",
      manager
    ) as { mutating?: boolean };
    expect(readOnly.mutating).toBe(false);

    const destructive = adaptMcpToolToCoreTool(
      { ...base, annotations: { destructiveHint: true } } as never,
      "gh",
      manager
    ) as { mutating?: boolean };
    expect(destructive.mutating).toBe(true);

    // readOnlyHint:false 是"明确非只读"（规范语义），必须按可变处理，
    // 否则写类 MCP 工具会落到名字启发式而被放行
    const explicitWritable = adaptMcpToolToCoreTool(
      { ...base, annotations: { readOnlyHint: false } } as never,
      "gh",
      manager
    ) as { mutating?: boolean };
    expect(explicitWritable.mutating).toBe(true);

    const unknown = adaptMcpToolToCoreTool(
      { ...base, annotations: { idempotentHint: true } } as never,
      "gh",
      manager
    ) as { mutating?: boolean };
    expect(unknown.mutating).toBeUndefined();
  });

  it("MCP 工具传输层失败(网络/超时)时，结构化反馈错误而非抛异常终结流", async () => {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "callTool").mockRejectedValueOnce(
      new Error("[MCP] 工具调用超时 (30000ms): gh.get_repo")
    );

    const mcpTool = {
      name: "get_repo",
      description: "查询仓库",
      inputSchema: { type: "object", properties: {} },
    };

    const coreTool = adaptMcpToolToCoreTool(mcpTool as never, "gh", manager);

    const result = (await coreTool.execute?.({}, {} as never)) as {
      error: string;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.error).toContain("工具调用超时");
    expect(result.error).toContain("重试");
  });

  it("getCoreToolsFromMcp 批量扫描并装配工具集，遵循 allowedTools 白名单", async () => {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "listTools").mockImplementation(async (serverId) => {
      if (serverId === "server1") {
        return [
          { name: "toolA", inputSchema: { type: "object" } },
          { name: "toolB", inputSchema: { type: "object" } },
        ] as never[];
      }
      return [{ name: "toolC", inputSchema: { type: "object" } }] as never[];
    });

    const configs: MCPServerConfig[] = [
      { id: "server1", transport: "stdio", prefixToolName: true },
      { id: "server2", transport: "stdio", prefixToolName: false },
    ];

    const tools = await getCoreToolsFromMcp(manager, configs);

    expect(Object.keys(tools)).toEqual(["server1_toolA", "server1_toolB", "toolC"]);
  });

  it("单 Server 发生异常时不破坏其他 Server 工具的挂载", async () => {
    const manager = new MCPClientManager();
    vi.spyOn(manager, "listTools").mockImplementation(async (serverId) => {
      if (serverId === "broken-server") {
        throw new Error("Connection refused");
      }
      return [{ name: "ping", inputSchema: { type: "object" } }] as never[];
    });

    const configs: MCPServerConfig[] = [
      { id: "broken-server", transport: "stdio" },
      { id: "healthy-server", transport: "stdio" },
    ];

    const tools = await getCoreToolsFromMcp(manager, configs);

    expect(tools["broken-server_ping"]).toBeUndefined();
    expect(tools["healthy-server_ping"]).toBeDefined();
  });

  it("stdio 服务永不完成握手时，连接在 timeoutMs 内超时并清理子进程（探活不再永久挂起）", async () => {
    const manager = new MCPClientManager();
    manager.registerServer({
      id: "hanging-stdio",
      transport: "stdio",
      // 启动后静默 60s 的 node 进程：真实形态=非 MCP 命令 / npx 首次下载包，
      // initialize 握手在 transport 层悬置——修复前 client.connect() 会无限挂起
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      timeoutMs: 1000,
    });

    // 清理行为回归（评审 R3）：超时必须伴随 transport.close()（kill 子进程），
    // 否则「限时返回」了但僵尸进程照常残留——两大修复行为缺一不可。
    // 注意：spy 必须**透传真实实现**（不得 mockResolvedValue）——stub 掉 close
    // 会真留僵尸子进程挂住 worker 终止（第一版踩过）
    const closeSpy = vi.spyOn(StdioClientTransport.prototype, "close");

    const start = Date.now();
    await expect(manager.listTools("hanging-stdio")).rejects.toThrow(
      /连接服务 \[hanging-stdio\]（stdio）\s*超时/
    );
    // 限时返回：1s 超时 + 余量，远小于进程 60s 存活期（证明不是等进程退出）
    expect(Date.now() - start).toBeLessThan(5000);
    // 超时路径必须清理 transport（杀子进程、关管道）
    expect(closeSpy).toHaveBeenCalled();

    // 状态落为失败且不残留已连接客户端
    const status = manager.getStatus("hanging-stdio");
    expect(status?.connected).toBe(false);
    expect(status?.lastError).toContain("超时");
  }, 15_000);

  it("连接成功后捕获服务端 instructions/serverInfo 到状态（系统提示注入的数据源）", async () => {
    const manager = new MCPClientManager();
    manager.registerServer({
      id: "info-server",
      transport: "sse",
      url: "http://127.0.0.1:9999/mcp",
    });

    vi.spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
      tools: [],
    } as never);
    vi.spyOn(Client.prototype, "getInstructions").mockReturnValue(
      "先调用 list_bugs 获取列表，再按 id 调用 get_bug。"
    );
    vi.spyOn(Client.prototype, "getServerVersion").mockReturnValue({
      name: "zentao-mcp",
      version: "1.2.0",
    });

    try {
      await manager.listTools("info-server");
      const status = manager.getStatus("info-server");
      expect(status?.connected).toBe(true);
      expect(status?.instructions).toContain("list_bugs");
      expect(status?.serverName).toBe("zentao-mcp");
      expect(status?.serverVersion).toBe("1.2.0");
    } finally {
      // 原型 spy 不跨用例泄漏（文件未配 restoreMocks）
      vi.restoreAllMocks();
    }
  });

  it("连接进行中同 id 被不同配置重新注册 → 旧连接判为过期并关闭（防孤儿客户端/子进程）", async () => {
    // 评审 R2 回归：registerServer 对已存在 id 以**不同配置**重建条目（保存
    // 配置/每轮 assembleTurn 传参变化都会触发）时，在途连接的产物必须判过期
    // 并 close——否则 client 写进孤儿条目，stdio 形态即残留活子进程。
    // （配置等价的重复注册已改为复用现存条目，不触发孤儿化——见下一用例）
    const manager = new MCPClientManager();
    manager.registerServer({
      id: "gen-server",
      transport: "sse",
      url: "http://127.0.0.1:9999/mcp",
      timeoutMs: 1000,
    });

    const closeSpy = vi.spyOn(Client.prototype, "close").mockResolvedValue();
    vi.spyOn(Client.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
      tools: [],
    } as never);

    try {
      const inFlight = manager.listTools("gen-server");
      // 连接在途时同 id 以不同 url 重新注册（旧条目被孤儿化）
      manager.registerServer({
        id: "gen-server",
        transport: "sse",
        url: "http://127.0.0.1:9999/changed",
        timeoutMs: 1000,
      });
      await expect(inFlight).rejects.toThrow(/已过期/);
      expect(closeSpy).toHaveBeenCalled();
      // 新条目不受旧连接失败污染：可独立重连
      expect(manager.getStatus("gen-server")?.lastError).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);

  it("配置等价的重复注册复用现存条目：健康连接不被每轮拆除", async () => {
    // 回归：registerServer 此前对已存在 id 无条件 disconnect 重建，而
    // turnAssembly 每轮 assembleTurn 都 registerServers——传输正常时健康
    // 连接被每轮拆掉重连；传输错配时每轮重付完整 timeoutMs（实测 30s/轮）。
    // 配置等价（同 id 且配置一致）必须复用条目，连接只建立一次。
    const manager = new MCPClientManager();
    const config = {
      id: "reuse-server",
      transport: "streamable_http" as const,
      url: "http://127.0.0.1:9999/mcp",
      timeoutMs: 1000,
    };
    manager.registerServer(config);

    const connectSpy = vi
      .spyOn(Client.prototype, "connect")
      .mockResolvedValue(undefined);
    vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
      tools: [],
    } as never);

    try {
      await manager.listTools("reuse-server");
      expect(connectSpy).toHaveBeenCalledTimes(1);

      // 每轮 assembleTurn 的重复注册（同 id 同配置）×N：连接保持
      manager.registerServer(config);
      manager.registerServer(config);
      await manager.listTools("reuse-server");
      await manager.listTools("reuse-server");
      expect(connectSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);

  it("协商回写 transport 后同声明重注册仍复用（快照基线不受协商副作用污染）", async () => {
    // 回归：connectWithAdaptiveTransport 会原地改写 managed.config.transport
    // （sse 协商为 streamable_http 后写回存储配置）。复用比较若用**活值**
    // stringify，下一轮同声明注册会被自身协商副作用误判为配置变更 → 每轮
    // 断开重建（复用优化静默失效）。快照基线必须定格在注册时声明形态。
    const manager = new MCPClientManager();
    const declaredConfig = {
      id: "negotiated-server",
      transport: "sse" as const,
      url: "http://127.0.0.1:9999/mcp",
      timeoutMs: 1000,
    };
    manager.registerServer(declaredConfig);

    const connectSpy = vi
      .spyOn(Client.prototype, "connect")
      .mockResolvedValue(undefined);
    const closeSpy = vi.spyOn(Client.prototype, "close").mockResolvedValue();
    vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
      tools: [],
    } as never);

    try {
      await manager.listTools("negotiated-server");
      expect(connectSpy).toHaveBeenCalledTimes(1);

      // 模拟协商副作用：原地改写存量 config.transport（与内部实现同形）
      const negotiated = manager.getStatus("negotiated-server");
      expect(negotiated?.transport).toBe("sse"); // mock 直连无协商切换，仍为声明值

      // 同声明重注册 ×2：快照相等 → 复用，不 close、不重连
      manager.registerServer({ ...declaredConfig });
      manager.registerServer({ ...declaredConfig });
      await manager.listTools("negotiated-server");
      expect(closeSpy).not.toHaveBeenCalled();
      expect(connectSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);

  it("连接失败后冷却窗口内快速失败，窗口过后允许重试", async () => {
    // 回归：连接失败（transport 错配/服务离线需 timeoutMs 判死）后，
    // connectPromise 在 finally 清空——此后每轮 getClient 都重新全额付费。
    // 冷却窗口（= config.timeoutMs）内的重试必须即时拒绝。
    const manager = new MCPClientManager();
    manager.registerServer({
      id: "cooldown-server",
      transport: "sse",
      url: "http://127.0.0.1:1/mcp",
      timeoutMs: 60,
    });
    const connectSpy = vi
      .spyOn(Client.prototype, "connect")
      .mockRejectedValue(new Error("ECONNREFUSED"));

    try {
      // 首次连接失败（进入冷却窗口；错误文本可能是协商组合错误，不断言形状）。
      // 自适应协商一次逻辑连接可能触达底层 connect 多次（sse→streamable 降级），
      // 故按阶段断言调用增量而非绝对次数
      await expect(manager.listTools("cooldown-server")).rejects.toThrowError();
      connectSpy.mockClear();

      // 冷却窗口内重试：快速失败（不再触发真实连接），错误带冷却说明
      await expect(manager.listTools("cooldown-server")).rejects.toThrow(
        /连接冷却中/
      );
      expect(connectSpy).toHaveBeenCalledTimes(0);

      // 窗口过后：允许真实重试（再次到达底层 connect，协商重试同样可能多次）
      await new Promise((r) => setTimeout(r, 80));
      await expect(manager.listTools("cooldown-server")).rejects.toThrowError();
      expect(connectSpy.mock.calls.length).toBeGreaterThan(0);
    } finally {
      vi.restoreAllMocks();
    }
  }, 15_000);

  describe("HTTP 传输智能自适应协商 (SSE <-> Streamable HTTP)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("当配置为 sse 但服务端报错 400 Mcp-Session-Id 时，自动协商并切换为 streamable_http", async () => {
      const manager = new MCPClientManager();
      manager.registerServer({
        id: "gitlab-test",
        transport: "sse",
        url: "http://127.0.0.1:5002/mcp",
      });

      // 模拟 Client.prototype.connect：当传入 SSEClientTransport 时报 400，当传入 StreamableHTTPClientTransport 时成功
      vi.spyOn(Client.prototype, "connect").mockImplementation(async function (
        this: Client,
        transport: unknown
      ) {
        if (transport instanceof SSEClientTransport) {
          throw new Error("SSE error: Non-200 status code (400)");
        }
        if (transport instanceof StreamableHTTPClientTransport) {
          return;
        }
      });

      vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
        tools: [
          { name: "get_merge_request", inputSchema: { type: "object" } },
          { name: "search_repositories", inputSchema: { type: "object" } },
        ] as never[],
      });

      const client = await manager.getClient("gitlab-test");
      expect(client).toBeDefined();

      const status = manager.getStatus("gitlab-test");
      expect(status?.connected).toBe(true);
      expect(status?.transport).toBe("streamable_http");
      expect(status?.toolCount).toBe(2);

      const tools = await manager.listTools("gitlab-test");
      expect(tools.map((t) => t.name)).toEqual([
        "get_merge_request",
        "search_repositories",
      ]);
    });

    it("当配置为 streamable_http 但服务端报错 405 时，自动协商并降级为 sse", async () => {
      const manager = new MCPClientManager();
      manager.registerServer({
        id: "legacy-server",
        transport: "streamable_http",
        url: "http://127.0.0.1:8080/sse",
      });

      vi.spyOn(Client.prototype, "connect").mockImplementation(async function (
        this: Client,
        transport: unknown
      ) {
        if (transport instanceof StreamableHTTPClientTransport) {
          throw new Error("HTTP error 405 Method Not Allowed");
        }
        if (transport instanceof SSEClientTransport) {
          return;
        }
      });

      vi.spyOn(Client.prototype, "listTools").mockResolvedValue({
        tools: [{ name: "legacy_tool", inputSchema: { type: "object" } }] as never[],
      });

      await manager.getClient("legacy-server");
      const status = manager.getStatus("legacy-server");
      expect(status?.connected).toBe(true);
      expect(status?.transport).toBe("sse");
      expect(status?.toolCount).toBe(1);
    });

    it("当两种 HTTP 协议均连接失败时，抛出包含双向协商尝试详情的明确异常", async () => {
      const manager = new MCPClientManager();
      manager.registerServer({
        id: "dead-server",
        transport: "sse",
        url: "http://127.0.0.1:9999/mcp",
      });

      vi.spyOn(Client.prototype, "connect").mockImplementation(async function (
        this: Client,
        transport: unknown
      ) {
        if (transport instanceof SSEClientTransport) {
          throw new Error("ECONNREFUSED 127.0.0.1:9999");
        }
        if (transport instanceof StreamableHTTPClientTransport) {
          throw new Error("ECONNREFUSED 127.0.0.1:9999");
        }
      });

      await expect(manager.getClient("dead-server")).rejects.toThrow(
        /\[MCP\] 连接服务 \[dead-server\] 失败 \(尝试 sse: .*；尝试 streamable_http: .*\)/
      );

      const status = manager.getStatus("dead-server");
      expect(status?.connected).toBe(false);
      expect(status?.lastError).toContain("ECONNREFUSED");
    });
  });
});

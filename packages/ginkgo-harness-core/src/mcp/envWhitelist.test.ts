import { describe, it, expect, vi, afterEach } from "vitest";
import { buildMcpStdioEnv, MCP_STDIO_ENV_BASE_KEYS } from "./envWhitelist";
import { createClientTransport } from "./transports";
import type { MCPServerConfig } from "./types";

/**
 * A2-a MCP stdio 环境白名单负测（详设 security-track-a-plan.md §2）：
 * 宿主专属变量（API Key 类）不得进入 StdioClientTransport 收到的子进程 env。
 */

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  // function 形态：createClientTransport 以 new 调用，箭头函数不可构造
  StdioClientTransport: vi.fn(function (this: unknown) {
    return { start: async () => {} };
  }),
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: vi.fn().mockImplementation(() => ({})),
}));

vi.mock("@modelcontextprotocol/sdk/client/sse.js", () => ({
  SSEClientTransport: vi.fn().mockImplementation(() => ({})),
}));

describe("buildMcpStdioEnv（纯构建器）", () => {
  it("白名单 ∩ 宿主 env + 配置显式项最高优先级", () => {
    const { env, missingCriticalKeys } = buildMcpStdioEnv(
      { PATH: "/usr/bin", HOME: "/home/u", HOST_SECRET_TOKEN: "leak-me", PYTHONPATH: "/py" },
      { PYTHONPATH: "/custom-py", CUSTOM_FLAG: "1" }
    );
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/u");
    expect(env.PYTHONPATH).toBe("/custom-py"); // 显式项进 env
    expect(env.CUSTOM_FLAG).toBe("1");
    expect(env.HOST_SECRET_TOKEN).toBeUndefined(); // 白名单外宿主变量不出现
    expect(missingCriticalKeys).toHaveLength(0);
  });

  it("关键键缺失进诊断清单；软提示键单列（评审 C3：HOME 缺失不阻断）", () => {
    const { missingCriticalKeys, missingWarningKeys } = buildMcpStdioEnv({ USER: "u" });
    expect(missingCriticalKeys).toEqual(["PATH"]);
    expect(missingWarningKeys).toContain("HOME");
  });

  it("基线键集与 sandbox SAFE_ENV_KEYS 同源 + Windows 平台键（键集快照锁定）", () => {
    expect(MCP_STDIO_ENV_BASE_KEYS).toHaveLength(21);
    expect([...MCP_STDIO_ENV_BASE_KEYS]).toContain("PATH");
    expect([...MCP_STDIO_ENV_BASE_KEYS]).toContain("HTTPS_PROXY");
    expect([...MCP_STDIO_ENV_BASE_KEYS]).toContain("SystemRoot");
  });
});

describe("createClientTransport stdio 收口（负测：宿主专属变量不进子进程 env）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("宿主 API Key / 平台变量不出现在 StdioClientTransport 的 env", async () => {
    const saved = { ...process.env };
    process.env.HOST_SECRET_API_KEY = "super-secret";
    process.env.GINKGO_TEST_PLATFORM_VAR = "platform";
    try {
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      await createClientTransport({
        id: "t1",
        transport: "stdio",
        command: "node",
        args: ["-e", "1"],
        env: { CUSTOM_KEY: "v" },
      } as MCPServerConfig);

      const calls = (StdioClientTransport as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      const lastOpts = calls.at(-1)![0] as { env: Record<string, string> };
      expect(lastOpts.env.CUSTOM_KEY).toBe("v");
      expect(lastOpts.env.PATH).toBe(process.env.PATH); // 白名单键透传
      expect(lastOpts.env.HOST_SECRET_API_KEY).toBeUndefined();
      expect(lastOpts.env.GINKGO_TEST_PLATFORM_VAR).toBeUndefined();
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
    }
  });

  it("PATH 缺失 → 明确报错并指引 env 字段补法", async () => {
    const savedPath = process.env.PATH;
    const savedHome = process.env.HOME;
    delete process.env.PATH;
    delete process.env.HOME;
    try {
      await expect(
        createClientTransport({
          id: "t2",
          transport: "stdio",
          command: "node",
          args: [],
        } as MCPServerConfig)
      ).rejects.toThrow(/缺少关键变量.*PATH[\s\S]*env 字段/);
    } finally {
      process.env.PATH = savedPath;
      process.env.HOME = savedHome;
    }
  });

  it("A2-b 应急开关：HARNESS_MCP_ENV_PASSTHROUGH=1 恢复全量透传（高危，显式开启才生效）", async () => {
    const saved = { ...process.env };
    process.env.HOST_SECRET_API_KEY = "super-secret";
    process.env.HARNESS_MCP_ENV_PASSTHROUGH = "1";
    try {
      const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
      await createClientTransport({
        id: "t3",
        transport: "stdio",
        command: "node",
        args: ["-e", "1"],
      } as MCPServerConfig);

      const calls = (StdioClientTransport as unknown as { mock: { calls: unknown[][] } }).mock.calls;
      const lastOpts = calls.at(-1)![0] as { env: Record<string, string> };
      expect(lastOpts.env.HOST_SECRET_API_KEY).toBe("super-secret"); // 透传语义恢复
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
    }
  });
});

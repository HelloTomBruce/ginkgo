import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { assembleTurn } from "./turnAssembly";
import { MCP_SOURCES_SECTION_MARKER } from "./platformPrompt";
import type { AnalyzeHandlerOptions } from "./contracts";

/**
 * MCP 源装配的 clientSources 语义回归（2026-12-24 实测坑）：
 * 无输入插槽的应用（通用助手）恒发 sources: []（数据源域组装约定）——
 * 空数组是 truthy，旧的 `clientSources ? filter : all` 判定会把平台级 MCP
 * 装配静默清零（工具不挂、源摘要为空、系统提示清单段不渲染）。
 * 契约：**空数组 = 未限定**，只有显式非空集合才视为过滤。
 */

const { getCoreToolsFromMcpMock } = vi.hoisted(() => ({
  getCoreToolsFromMcpMock: vi.fn(),
}));

vi.mock("@ginkgolab/harness-core", async (importOriginal) => {
  // 部分 mock：toolCapability 还从本模块导入 createTelemetryInterceptor 等，
  // 整仓替换会让 instrumentTools 抛错 → MCP 装配被降级（假阴性）
  const actual = await importOriginal<typeof import("@ginkgolab/harness-core")>();
  return { ...actual, getCoreToolsFromMcp: getCoreToolsFromMcpMock };
});

/** 两个 MCP 服务的最小配置 */
const SERVER_A = { id: "mcp-a", name: "Service A", transport: "sse" as const, enabled: true };
const SERVER_B = { id: "mcp-b", name: "Service B", transport: "sse" as const, enabled: true };

/** fake 工具：manager.listTools 装配产物（每服务两个） */
const fakeToolsFor = (configs: Array<{ id: string }>) =>
  Object.fromEntries(
    configs.flatMap((c) =>
      ["tool1", "tool2"].map((t) => [
        `${c.id}_${t}`,
        {
          description: `fake ${c.id} tool`,
          inputSchema: z.object({}),
          execute: async () => "ok",
        },
      ])
    )
  ) as never;

function makeOpts(overrides?: Partial<AnalyzeHandlerOptions>): AnalyzeHandlerOptions {
  return {
    mcp: {
      manager: {
        registerServers: vi.fn(),
        getStatus: vi.fn((id: string) =>
          id === "mcp-a" ? { serverId: id, connected: true, transport: "sse", toolCount: 2, instructions: "Use tool1 first." } : undefined
        ),
      } as never,
      getServers: async () => [SERVER_A, SERVER_B],
    },
    resolveAppPrompt: async () => "APP PROMPT",
    ...overrides,
  } as AnalyzeHandlerOptions;
}

function makeDeps(clientSources?: unknown) {
  return {
    opts: makeOpts(),
    runId: "run-1",
    telemetry: { emit: vi.fn() } as never,
    sessionIdForEvents: "sess-1",
    clientSessionId: "sess-1",
    clientAppId: "general",
    clientSources,
    mode: "build" as const,
    confirm: false,
    messages: [],
  };
}

describe("assembleTurn MCP 源装配（clientSources 语义）", () => {
  beforeEach(() => {
    getCoreToolsFromMcpMock.mockReset();
    getCoreToolsFromMcpMock.mockImplementation(
      async (_manager: unknown, configs: Array<{ id: string }>) => fakeToolsFor(configs)
    );
  });

  it("clientSources 缺省 → 全量装配：工具挂载 + 系统提示含 MCP 源清单段", async () => {
    const { loadedTools, systemPrompt } = await assembleTurn(makeDeps(undefined) as never);
    expect(Object.keys(loadedTools)).toEqual(
      expect.arrayContaining(["mcp-a_tool1", "mcp-b_tool2"])
    );
    expect(systemPrompt).toContain(MCP_SOURCES_SECTION_MARKER);
    expect(systemPrompt).toContain("### Service A (id: mcp-a)");
    expect(systemPrompt).toContain("Tools: mcp-a_tool1, mcp-a_tool2");
    // server 级介绍（协议 instructions）随清单注入
    expect(systemPrompt).toContain("Use tool1 first.");
    expect(systemPrompt).toContain("### Service B (id: mcp-b)");
  });

  it("clientSources 为空数组（显式清空全部源）→ 不挂载任何 MCP", async () => {
    // 有输入插槽的应用取消全部勾选时发 []：这是用户显式意图（评审 R1 消歧）——
    // 与「字段缺省 = 未限定 → 全量装配」必须可区分
    const { loadedTools, systemPrompt } = await assembleTurn(makeDeps([]) as never);
    expect(Object.keys(loadedTools)).toEqual([]);
    expect(systemPrompt).not.toContain(MCP_SOURCES_SECTION_MARKER);
  });

  it("clientSources 为显式非空集合 → 按 sources 过滤（只装载命中的源）", async () => {
    const { loadedTools, systemPrompt } = await assembleTurn(
      makeDeps(["mcp-a"]) as never
    );
    expect(Object.keys(loadedTools)).toContain("mcp-a_tool1");
    expect(Object.keys(loadedTools)).not.toContain("mcp-b_tool1");
    expect(systemPrompt).toContain("(id: mcp-a)");
    expect(systemPrompt).not.toContain("(id: mcp-b)");
  });
});

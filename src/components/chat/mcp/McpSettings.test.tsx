import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { McpSettings } from "./McpSettings";

const mockServers = [
  {
    id: "gitlab-mcp",
    name: "GitLab 协同",
    transport: "stdio" as const,
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-gitlab"],
    enabled: true,
  },
  {
    id: "zentao-mcp",
    name: "ZenTao 禅道",
    transport: "sse" as const,
    url: "http://localhost:8080/sse",
    enabled: false,
  },
];

describe("McpSettings Component", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url === "/api/mcp") {
          return Promise.resolve({
            ok: true,
            json: async () => ({ servers: mockServers }),
          });
        }
        if (url === "/api/mcp/probe") {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              ok: true,
              latencyMs: 28,
              tools: [{ name: "search_issues", description: "Search issues" }],
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true }),
        });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("渲染 MCP 服务器列表卡片与状态徽章", async () => {
    render(<McpSettings />);

    await waitFor(() => {
      expect(screen.getByText("GitLab 协同")).toBeInTheDocument();
      expect(screen.getByText("ZenTao 禅道")).toBeInTheDocument();
    });

    expect(screen.getByText("Stdio 进程")).toBeInTheDocument();
    expect(screen.getByText("SSE / HTTP")).toBeInTheDocument();
    expect(screen.getByText("已启用")).toBeInTheDocument();
    expect(screen.getByText("已停用")).toBeInTheDocument();
  });

  it("点击「测试探活」触发探活并展开扫描到的 Tools", async () => {
    render(<McpSettings />);

    await waitFor(() => {
      expect(screen.getByText("GitLab 协同")).toBeInTheDocument();
    });

    const probeButtons = screen.getAllByRole("button", { name: /测试探活/ });
    fireEvent.click(probeButtons[0]);

    await waitFor(() => {
      expect(screen.getByText(/连通正常（耗时 28ms）/)).toBeInTheDocument();
      expect(screen.getByText("search_issues")).toBeInTheDocument();
    });
  });

  it("点击「注册 MCP 服务」打开宽表单弹窗，支持配置 HTTP Headers 与 Stdio Env 变量", async () => {
    render(<McpSettings />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /注册 MCP 服务/ })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /注册 MCP 服务/ }));

    expect(screen.getByText("注册 MCP 服务器")).toBeInTheDocument();
    // 确认已移除预设快速填充
    expect(screen.queryByText("从常用生态预设快速填充：")).not.toBeInTheDocument();

    // 默认 SSE 模式下展示 HTTP 请求头 Headers（JSON 格式）输入
    expect(screen.getByText(/HTTP 请求头 Headers（JSON 格式/)).toBeInTheDocument();
    const headersInput = screen.getByPlaceholderText(/Authorization/);
    const jsonVal = '{\n  "Authorization": "Bearer my-secret-token"\n}';
    fireEvent.change(headersInput, { target: { value: jsonVal } });
    expect(headersInput).toHaveValue(jsonVal);
    expect(screen.getByText(/✓ JSON 有效/)).toBeInTheDocument();

    // 切换至 Stdio 本地进程模式
    const stdioRadio = screen.getByRole("radio", { name: /Stdio 本地进程/ });
    fireEvent.click(stdioRadio);

    // Stdio 模式下展示环境变量注入输入
    expect(screen.getByText(/环境变量注入 Environment Variables/)).toBeInTheDocument();
    const envInput = screen.getByPlaceholderText(/GITHUB_PERSONAL_ACCESS_TOKEN/);
    fireEvent.change(envInput, { target: { value: "GITHUB_TOKEN=ghp_test\nAPI_HOST=localhost" } });
    expect(envInput).toHaveValue("GITHUB_TOKEN=ghp_test\nAPI_HOST=localhost");
  });

  it("删除流程：非阻塞确认弹窗，初始焦点在取消，busy 在途 Esc 不关，成功后关窗刷新", async () => {
    // DELETE 用手动 resolve 的 deferred，便于断言在途态（busy/焦点/不可关）
    let resolveDelete!: () => void;
    const deletePromise = new Promise((resolve) => {
      resolveDelete = () =>
        resolve({ ok: true, json: async () => ({ success: true }) });
    });
    const fetchMock = vi.fn((url: string) => {
      if (url.startsWith("/api/mcp?")) return deletePromise;
      if (url === "/api/mcp") {
        return Promise.resolve({ ok: true, json: async () => ({ servers: mockServers }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<McpSettings />);
    await waitFor(() => expect(screen.getByText("GitLab 协同")).toBeInTheDocument());

    fireEvent.click(screen.getAllByLabelText("删除服务")[0]);
    await waitFor(() =>
      expect(screen.getByText(/确定要移除 MCP 服务器「gitlab-mcp」吗？/)).toBeInTheDocument()
    );
    // 初始焦点落取消键（基座 AlertDialog 契约：不可逆操作回车误触落安全侧）
    expect(document.activeElement?.textContent).toBe("取消");

    // 确认删除 → busy：双钮禁用；Esc 被在途守卫拦截，弹窗保持
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByRole("button", { name: "删除" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(document.body, { key: "Escape", bubbles: true });
    expect(screen.getByText(/确定要移除 MCP 服务器「gitlab-mcp」吗？/)).toBeInTheDocument();

    // 完成：成功关窗 + fetchServers 刷新（DELETE 端点被调用）
    act(() => resolveDelete());
    await waitFor(() =>
      expect(screen.queryByText(/确定要移除 MCP 服务器「gitlab-mcp」吗？/)).toBeNull()
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/mcp?id=gitlab-mcp"),
      expect.anything()
    );
  });

  it("删除失败：留在弹窗内（错误 toast 反馈，不静默丢失意图）", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.startsWith("/api/mcp?")) return Promise.resolve({ ok: false });
      if (url === "/api/mcp") {
        return Promise.resolve({ ok: true, json: async () => ({ servers: mockServers }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
    }));
    render(<McpSettings />);
    await waitFor(() => expect(screen.getByText("GitLab 协同")).toBeInTheDocument());

    fireEvent.click(screen.getAllByLabelText("删除服务")[0]);
    await waitFor(() =>
      expect(screen.getByText(/确定要移除 MCP 服务器「gitlab-mcp」吗？/)).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    // 失败：弹窗保持打开（pendingDeleteId 不清除），确认钮恢复可点
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "删除" })).toHaveProperty("disabled", false)
    );
    expect(screen.getByText(/确定要移除 MCP 服务器「gitlab-mcp」吗？/)).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { UsagePanel } from "./UsagePanel";

/**
 * B3-1 用量面板三态渲染（评审 R10 补组件测试）：
 * - enabled: 数据出格
 * - enabled:false: 启用指引（不得误渲染成数据）
 * - HTTP 失败: failed 态（评审 R8：非 2xx 不得被吞成「未启用」）
 */

function mockFetchOnce(payload: unknown, ok = true, status = 200): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({ ok, status, json: () => Promise.resolve(payload) } as Response)
    )
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("UsagePanel", () => {
  it("enabled：token 与成本出格", async () => {
    mockFetchOnce({ enabled: true, tenant: "anon", tokens: 128_000, costUsd: 0.42 });
    render(<UsagePanel />);
    await waitFor(() => expect(screen.getByTestId("usage-panel").textContent).toContain("128.0K"));
    expect(screen.getByTestId("usage-panel").textContent).toContain("$0.4200");
  });

  it("enabled:false：展示启用指引而非数据（评审 R9 指引变量指向 LLM_TENANT_TOKEN_LIMIT）", async () => {
    mockFetchOnce({ enabled: false });
    render(<UsagePanel />);
    await waitFor(() => expect(screen.getByTestId("usage-panel").textContent).toContain("LLM_TENANT_TOKEN_LIMIT"));
  });

  it("HTTP 500：failed 态而非「未启用」误导（评审 R8）", async () => {
    mockFetchOnce({ error: "boom" }, false, 500);
    render(<UsagePanel />);
    await waitFor(() => expect(screen.getByTestId("usage-panel").textContent).toContain("读取失败"));
  });

  it("costUsd ≥$1 显示两位小数（Nit）", async () => {
    mockFetchOnce({ enabled: true, tokens: 5_000_000, costUsd: 12.5 });
    render(<UsagePanel />);
    await waitFor(() => expect(screen.getByTestId("usage-panel").textContent).toContain("$12.50"));
  });
});

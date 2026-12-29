import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AppStoreModal } from "./AppStoreModal";
import { toast } from "@ginkgolab/components/ui/toast";

describe("AppStoreModal 应用中心组件", () => {
  const mockApps = [
    {
      id: "analytics",
      name: "智能数据分析",
      description: "数据分析描述",
      icon: "TrendingUp",
      category: "数据智能",
      enabled: true,
      builtin: true,
      isRegistered: true,
      health: { healthy: true, status: "ready", message: "就绪" },
    },
    {
      id: "design",
      name: "体验设计工坊",
      description: "设计描述",
      icon: "Palette",
      category: "体验设计",
      enabled: true,
      builtin: false,
      isRegistered: true,
      health: {
        healthy: false,
        status: "missing_deps",
        missingCapabilities: ["cli:claude-data"],
        remediationGuide: "npm install -g claude-data",
        message: "缺少工具",
      },
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/apps") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ apps: mockApps }),
        });
      }
      if (url === "/api/apps/updates/check") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              updates: [
                {
                  appId: "design",
                  currentVersion: "1.0.0",
                  latestVersion: "1.1.0",
                  hasUpdate: true,
                },
                { appId: "analytics", hasUpdate: false },
              ],
            }),
        });
      }
      if (url.includes("/update") && url.includes("design")) {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: () =>
            Promise.resolve({
              success: false,
              appId: "design",
              code: "permissions_required",
              name: "体验设计工坊",
              requiredPermissions: ["datasources.read"],
            }),
        });
      }
      if (url.includes("/toggle")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });
  });

  it("打开弹窗时正常请求 /api/apps 并渲染应用列表", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("智能数据分析")).toBeDefined();
      expect(screen.getByText("体验设计工坊")).toBeDefined();
    });

    expect(screen.getByText("能力就绪")).toBeDefined();
    expect(screen.getByText("依赖缺失 (点击自愈)")).toBeDefined();
  });

  it("点击启停开关调用 toggle 接口", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("智能数据分析")).toBeDefined();
    });

    const switches = screen.getAllByRole("switch");
    expect(switches.length).toBeGreaterThan(0);

    fireEvent.click(switches[0]);
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/apps/analytics/toggle",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("搜索输入框能实时筛选应用", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("智能数据分析")).toBeDefined();
    });

    const searchInput = screen.getByPlaceholderText(/搜索应用名称/);
    fireEvent.change(searchInput, { target: { value: "体验设计" } });

    expect(screen.queryByText("智能数据分析")).toBeNull();
    expect(screen.getByText("体验设计工坊")).toBeDefined();
  });

  it("点击依赖缺失徽标展示自愈命令指引", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("依赖缺失 (点击自愈)")).toBeDefined();
    });

    fireEvent.click(screen.getByText("依赖缺失 (点击自愈)"));
    expect(screen.getByText("npm install -g claude-data")).toBeDefined();
  });

  it("权限降级（status=degraded）渲染「能力降级」徽标而非「依赖缺失」，指引文案去重", async () => {
    // 回归：strict default-deny（权限模型 v2）下，已注册应用会以
    // status="degraded" 降级（如声明 getTools 但缺 toolPermissions 映射）。
    // 此前 UI 不看 status 一律渲染「依赖缺失 (点击自愈)」，误导用户去装依赖。
    const degradedApp = {
      ...mockApps[1],
      id: "ppt",
      name: "演示工坊",
      health: {
        healthy: false,
        status: "degraded",
        missingCapabilities: [],
        // 宿主现状：message 与 remediationGuide 填同一段文案
        remediationGuide: "请升级应用补齐工具权限映射后在应用中心重新授权。",
        message: "请升级应用补齐工具权限映射后在应用中心重新授权。",
      },
    };
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/apps") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ apps: [mockApps[0], degradedApp] }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });

    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("能力降级 (点击查看指引)")).toBeDefined();
    });
    expect(screen.queryByText("依赖缺失 (点击自愈)")).toBeNull();

    fireEvent.click(screen.getByText("能力降级 (点击查看指引)"));
    // 标题按 status 区分（不再是「外部依赖自愈建议」）
    expect(screen.getByText("应用 [演示工坊] 能力降级原因与指引")).toBeDefined();
    // message 与 remediationGuide 同文时只渲染一遍
    expect(
      screen.getAllByText("请升级应用补齐工具权限映射后在应用中心重新授权。").length
    ).toBe(1);
  });

  it("打开弹窗只发起一次 GET /api/apps（取数逻辑仅一份）", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("智能数据分析")).toBeDefined();
    });

    const appListCalls = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .filter((call) => call[0] === "/api/apps");
    expect(appListCalls).toHaveLength(1);
  });

  it("启停失败时弹出错误提示，且开关状态不被乐观更新", async () => {
    const errorSpy = vi.spyOn(toast, "error");
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/apps") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ apps: mockApps }),
        });
      }
      if (url.includes("/toggle")) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: "配置已损坏" }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }) as unknown as typeof fetch;

    render(<AppStoreModal isOpen={true} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("智能数据分析")).toBeDefined();
    });

    const switchBefore = screen.getAllByRole("switch")[0];
    expect(switchBefore.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(switchBefore);

    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith("配置已损坏"));
    // 失败不做乐观更新
    expect(
      screen.getAllByRole("switch")[0].getAttribute("aria-checked")
    ).toBe("true");
  });

  it("未注册应用展示「载入失败」并可在指引面板看到具体原因", async () => {
    const brokenApp = {
      ...mockApps[1],
      id: "demo",
      name: "演示插件",
      builtin: false,
      isRegistered: false,
      loadError: "无法在插件目录解析包 \"@demo/app\"",
      health: { healthy: false, status: "missing_deps", message: "应用未注册" },
    };
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/apps") {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ apps: [brokenApp] }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }) as unknown as typeof fetch;

    render(<AppStoreModal isOpen={true} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("载入失败 (点击查看)")).toBeDefined();
    });

    fireEvent.click(screen.getByText("载入失败 (点击查看)"));
    expect(screen.getByText(/无法在插件目录解析包/)).toBeDefined();
  });
  it("选中的分类随应用列表消失时回落「全部」，而不是停在空结果上", async () => {
    // 首轮：两个分类
    let payload = [{ ...mockApps[0] }, { ...mockApps[1] }];
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/apps") {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ apps: payload }) });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    }) as unknown as typeof fetch;

    const { rerender } = render(<AppStoreModal isOpen={true} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("智能数据分析")).toBeDefined());

    // 切到「体验设计」：另一个分类的应用被筛掉
    fireEvent.click(screen.getByRole("button", { name: "体验设计" }));
    await waitFor(() => expect(screen.queryByText("智能数据分析")).toBeNull());

    // 「体验设计」分类下的应用被卸载，重新打开弹窗触发第二次取数
    payload = [{ ...mockApps[0] }];
    rerender(<AppStoreModal isOpen={false} onClose={() => {}} />);
    rerender(<AppStoreModal isOpen={true} onClose={() => {}} />);

    // 若停在已失效的分类筛选上，列表会是空的、这条断言就不会通过
    await waitFor(() => expect(screen.getByText("智能数据分析")).toBeDefined());
  });

  it("registry 源应用显示可升级徽标与更新按钮（内置应用不显示）", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByTestId("update-available-badge")).toBeDefined();
    });
    expect(screen.getByTestId("update-app-button")).toBeDefined();
    // 内置（seeded）应用无更新按钮
    expect(
      document.querySelector('[data-testid="update-app-button"]')
        ?.textContent ?? ""
    ).not.toContain("更新中");
    const buttons = document.querySelectorAll('[data-testid="update-app-button"]');
    expect(buttons).toHaveLength(1); // 只有 design（非内置 + hasUpdate）有按钮
  });

  it("点击更新 → 内联确认弹窗 → 确认后 409 delta 握手 → 复用权限确认面板（更新模式）", async () => {
    render(<AppStoreModal isOpen={true} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getByTestId("update-app-button")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("update-app-button"));

    // 确认弹窗（弹窗组件而非浏览器 confirm）→ 点击确认按钮
    await waitFor(() => {
      expect(screen.getByTestId("confirm-update-button")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("confirm-update-button"));
    await waitFor(() => {
      expect(screen.getByTestId("permission-confirm-panel")).toBeDefined();
    });
    expect(screen.getByText("datasources.read")).toBeDefined();
    // 确认后走 /update 重试（POST 带 acknowledgedPermissions）
    fireEvent.click(screen.getByTestId("confirm-permissions-button"));
    await waitFor(() => {
      const updateCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([u, opts]) =>
          String(u).includes("design/update") &&
          (opts as { body?: string })?.body?.includes("acknowledgedPermissions")
      );
      expect(updateCalls.length).toBeGreaterThan(0);
    });
  });
});

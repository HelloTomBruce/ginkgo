import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AppSwitcher } from "./AppSwitcher";
import type { AppDefinition } from "@/types/app";

const mockApps: AppDefinition[] = [
  {
    manifest: {
      id: "analytics",
      name: "智能数据分析师",
      description: "数据分析与图表生成",
      icon: "TrendingUp",
    },
    client: { welcomeMessage: "欢迎", presetQueries: [], hasWorkspace: true },
    server: { buildSystemPrompt: () => "analytics prompt" },
  },
  {
    manifest: {
      id: "general",
      name: "通用智能助手",
      description: "通用问答与代码工程",
      icon: "Bot",
    },
    client: { welcomeMessage: "欢迎", presetQueries: [] },
    server: { buildSystemPrompt: () => "general prompt" },
  },
];

describe("AppSwitcher 组件", () => {
  it("正确渲染当前激活的应用信息", () => {
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={vi.fn()}
        apps={mockApps}
      />
    );

    expect(screen.getByText("智能数据分析师")).toBeDefined();
    expect(screen.getByText("数据分析与图表生成")).toBeDefined();
  });

  it("传入 currentApp（本地化 client）时，当前应用按钮优先显示 client 显示字段", () => {
    const localized: AppDefinition = {
      ...mockApps[0],
      client: {
        ...mockApps[0].client,
        appName: "数据分析师 Pro",
        appDescription: "英文环境下的描述",
        appCategory: "Analytics",
      },
    };
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={vi.fn()}
        apps={mockApps}
        currentApp={localized}
      />
    );

    // 当前按钮三个展示位全部取本地化覆盖
    expect(screen.getByText("数据分析师 Pro")).toBeInTheDocument();
    expect(screen.getByText("英文环境下的描述")).toBeInTheDocument();
    expect(screen.getByText("Analytics")).toBeInTheDocument();
    // 清单行仍为 manifest 原文（列表本地化待服务端投影专项）
    fireEvent.click(screen.getByTestId("app-switcher-button"));
    expect(screen.getByText("通用智能助手")).toBeInTheDocument();
  });

  it("client 未声明显示字段时，当前按钮回落 manifest 原文", () => {
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={vi.fn()}
        apps={mockApps}
        currentApp={mockApps[0]}
      />
    );

    expect(screen.getByText("智能数据分析师")).toBeInTheDocument();
    expect(screen.getByText("数据分析与图表生成")).toBeInTheDocument();
  });

  it("点击按钮可展开应用下拉菜单并支持切换", () => {
    const handleSwitch = vi.fn();
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={handleSwitch}
        apps={mockApps}
      />
    );

    const button = screen.getByTestId("app-switcher-button");
    fireEvent.click(button);

    // 下拉框展开后能看到另一个应用
    const menu = screen.getByTestId("app-switcher-menu");
    expect(menu).toBeDefined();
    expect(screen.getByText("通用智能助手")).toBeDefined();

    // 点击切换应用
    const generalOption = screen.getByText("通用智能助手").closest("button");
    expect(generalOption).not.toBeNull();
    fireEvent.click(generalOption!);

    expect(handleSwitch).toHaveBeenCalledWith("general");
  });

  it("为有正在输出会话的应用展示「输出中」标记（当前应用/菜单行）", () => {
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={vi.fn()}
        apps={mockApps}
        streamingAppIds={new Set(["analytics", "general"])}
      />
    );

    // 当前应用按钮也显示输出中
    expect(screen.getByTestId("app-switcher-current-streaming")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("app-switcher-button"));
    expect(screen.getByTestId("app-switcher-streaming-analytics")).toBeInTheDocument();
    expect(screen.getByTestId("app-switcher-streaming-general")).toBeInTheDocument();
  });

  it("当下拉展开且传入 onOpenAppStore 时，渲染应用中心入口并可点击触发", () => {
    const handleOpenAppStore = vi.fn();
    render(
      <AppSwitcher
        activeAppId="analytics"
        onSwitchApp={vi.fn()}
        apps={mockApps}
        onOpenAppStore={handleOpenAppStore}
      />
    );

    const button = screen.getByTestId("app-switcher-button");
    fireEvent.click(button);

    const storeBtn = screen.getByTestId("open-app-store-button");
    expect(storeBtn).toBeDefined();
    expect(screen.getByText("探索与管理应用中心")).toBeDefined();

    fireEvent.click(storeBtn);
    expect(handleOpenAppStore).toHaveBeenCalled();
  });
});

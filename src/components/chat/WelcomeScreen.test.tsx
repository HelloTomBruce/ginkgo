/**
 * @vitest-environment jsdom
 */
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { WelcomeScreen } from "./WelcomeScreen";

const presets = [
  { id: "p1", title: "指标体系盘点", query: "帮我盘点核心指标体系" },
  { id: "p2", title: "异动归因", query: "各渠道近三月转化率为何下滑" },
];

afterEach(() => cleanup());

describe("WelcomeScreen 欢迎空态", () => {
  it("ready：渲染应用名、应用欢迎语与推荐项；点击推荐只回填 query（不发送）", () => {
    const onPresetSelect = vi.fn();
    render(
      <WelcomeScreen
        state="ready"
        appName="智能数据分析"
        welcomeMessage="你好！我是智能数据分析师。"
        presetQueries={presets}
        onPresetSelect={onPresetSelect}
      />
    );

    expect(screen.getByTestId("welcome-state")).toHaveAttribute(
      "data-welcome-state",
      "ready"
    );
    expect(screen.getByRole("heading", { name: "智能数据分析" })).toBeInTheDocument();
    expect(screen.getByText("你好！我是智能数据分析师。")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "异动归因" }));
    expect(onPresetSelect).toHaveBeenCalledWith("各渠道近三月转化率为何下滑");
  });

  it("ready 且无推荐项：不渲染推荐区（也不崩）", () => {
    render(<WelcomeScreen state="ready" appName="通用智能助手" welcomeMessage="你好" />);

    expect(screen.queryByText("试试这些")).toBeNull();
    expect(screen.getByRole("heading", { name: "通用智能助手" })).toBeInTheDocument();
  });

  it("loading：只渲染中性加载提示，不渲染任何应用身份", () => {
    render(
      <WelcomeScreen
        state="loading"
        appName="应用注册表不可用"
        welcomeMessage="应用注册表暂不可用（启动引导失败）。"
      />
    );

    expect(screen.getByTestId("welcome-state")).toHaveAttribute(
      "data-welcome-state",
      "loading"
    );
    expect(screen.getByText("正在准备应用…")).toBeInTheDocument();
    // 兜底定义的名字/诊断文案绝不能出现在欢迎屏上
    expect(screen.queryByText("应用注册表不可用")).toBeNull();
    expect(screen.queryByText(/应用注册表暂不可用/)).toBeNull();
  });

  it("unavailable：渲染可操作的中性提示（引导去应用生态排查）", () => {
    render(<WelcomeScreen state="unavailable" />);

    expect(screen.getByTestId("welcome-state")).toHaveAttribute(
      "data-welcome-state",
      "unavailable"
    );
    expect(
      screen.getByText(/应用目录暂不可用，请到「应用生态」检查应用状态后重试/)
    ).toBeInTheDocument();
  });
});

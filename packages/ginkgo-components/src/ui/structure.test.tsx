/**
 * P1 结构展示五件套行为测试：
 * 1. Card 槽位复合（data-slot 层级）与自定义类穿透；
 * 2. Separator 双向 + role=separator；
 * 3. EmptyState 图标/标题/描述/动作区渲染；
 * 4. Avatar 字符回退、图片错误降级、尺寸档；
 * 5. Alert 四态配色、danger/warning 用 role=alert、关闭按钮。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardBody,
  CardFooter,
} from "./card";
import { Separator } from "./separator";
import { EmptyState } from "./empty-state";
import { Avatar } from "./avatar";
import { Alert } from "./alert";

afterEach(cleanup);

describe("Card", () => {
  it("槽位复合：title/description/body/footer 各就各位", () => {
    render(
      <Card data-testid="card">
        <CardHeader>
          <CardTitle>标题</CardTitle>
          <CardDescription>说明</CardDescription>
        </CardHeader>
        <CardBody>内容</CardBody>
        <CardFooter>动作</CardFooter>
      </Card>
    );
    const card = screen.getByTestId("card");
    expect(card.querySelector('[data-slot="card-title"]')?.textContent).toBe("标题");
    expect(card.querySelector('[data-slot="card-body"]')?.textContent).toBe("内容");
    expect(card.querySelector('[data-slot="card-footer"]')?.textContent).toBe("动作");
  });
});

describe("Separator", () => {
  it("role=separator；水平为 h-px、垂直为 w-px", () => {
    render(<Separator data-testid="h" />);
    const h = screen.getByTestId("h");
    expect(h.getAttribute("role")).toBe("separator");
    expect(h.className).toContain("h-px");

    render(<Separator data-testid="v" orientation="vertical" />);
    expect(screen.getByTestId("v").className).toContain("w-px");
  });
});

describe("EmptyState", () => {
  it("图标/标题/描述/动作区齐全", () => {
    render(
      <EmptyState icon={<span data-testid="icon" />} title="暂无数据" description="试试新建">
        <button>新建</button>
      </EmptyState>
    );
    expect(screen.getByTestId("icon")).toBeTruthy();
    expect(screen.getByText("暂无数据")).toBeTruthy();
    expect(screen.getByText("试试新建")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建" })).toBeTruthy();
  });
});

describe("Avatar", () => {
  it("无图时回退字符（name 首字符大写）", () => {
    render(<Avatar alt="zhang bei" />);
    expect(screen.getByText("Z")).toBeTruthy();
  });

  it("fallback 节点优先于字符推导", () => {
    render(<Avatar alt="zhang" fallback={<span data-testid="fb">己</span>} />);
    expect(screen.getByTestId("fb")).toBeTruthy();
  });

  it("图片加载失败降级到字符", () => {
    render(<Avatar src="/broken.png" alt="li" />);
    const img = screen.getByRole("img") as HTMLImageElement;
    fireEvent.error(img);
    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("尺寸档透传 data-size", () => {
    render(<Avatar alt="a" size="lg" />);
    expect(screen.getByText("A").parentElement?.getAttribute("data-size")).toBe("lg");
  });
});

describe("Alert", () => {
  it.each([
    ["info", "status"],
    ["success", "status"],
    ["warning", "alert"],
    ["danger", "alert"],
  ] as const)("%s 态 role=%s 且配色类正确", (tone, role) => {
    render(<Alert tone={tone}>提示内容</Alert>);
    const el = screen.getByRole(role);
    expect(el.textContent).toContain("提示内容");
    expect(el.className).toContain(`bg-${tone}-soft`);
  });

  it("title 加粗行 + onDismiss 渲染关闭按钮", () => {
    const onDismiss = vi.fn();
    render(
      <Alert tone="danger" title="保存失败" onDismiss={onDismiss} dismissLabel="关闭提示">
        请稍后重试
      </Alert>
    );
    expect(screen.getByText("保存失败")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("关闭提示"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

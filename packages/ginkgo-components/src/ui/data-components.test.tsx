/**
 * P2 七件行为测试：
 * 1. Drawer：开合 + Portal + role=dialog + Escape/遮罩关闭 + 滚动锁/焦点归还；
 * 2. Accordion：受控开合 + aria-expanded/region + disabled；
 * 3. Table 槽位复合（thead/th/td 结构）；
 * 4. Pagination：页码窗口/省略号/aria-current/边界禁用 + <=1 页不渲染；
 * 5. Breadcrumb：nav/ol/li + BreadcrumbPage aria-current；
 * 6. Kbd 语义元素；7. ScrollArea 容器溢出类。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { Drawer } from "./drawer";
import { Accordion } from "./accordion";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./table";
import { Pagination } from "./pagination";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./breadcrumb";
import { Kbd } from "./kbd";
import { ScrollArea } from "./scroll-area";

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

describe("Drawer", () => {
  it("打开渲染 Portal 面板（role=dialog）；Escape 与遮罩点击关闭", () => {
    const onClose = vi.fn();
    render(
      <Drawer open={true} onClose={onClose} label="设置面板">
        <p>面板内容</p>
      </Drawer>
    );
    const panel = screen.getByRole("dialog", { name: "设置面板" });
    // Portal 挂 body（面板父级是遮罩层）
    expect(panel.parentElement?.parentElement).toBe(document.body);
    expect(screen.getByText("面板内容")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    fireEvent.click(panel.parentElement!); // 遮罩（面板外层）
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByText("面板内容")).toBeTruthy(); // stopPropagation 未关闭面板本身
  });

  it("打开锁 body 滚动，关闭还原并归还焦点", () => {
    function Holder() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>打开</button>
          <Drawer open={open} onClose={() => setOpen(false)} label="抽屉">
            内容
          </Drawer>
        </>
      );
    }
    render(<Holder />);
    const opener = screen.getByRole("button", { name: "打开" });
    opener.focus(); // jsdom 的 click 不聚焦（真实浏览器会），显式模拟
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "抽屉" })).toBeTruthy();
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(opener); // 焦点归还
  });
});

describe("Accordion", () => {
  const ITEMS = [
    { value: "a", title: "第一项", content: "内容甲" },
    { value: "b", title: "第二项", content: "内容乙" },
    { value: "c", title: "禁用项", content: "内容丙", disabled: true },
  ];

  it("受控开合：aria-expanded + region 显隐 + onToggle", () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <Accordion items={ITEMS} openValues={["a"]} onToggle={onToggle} />
    );
    const btnA = screen.getByRole("button", { name: /第一项/ });
    expect(btnA.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("内容甲").closest("[role=region]")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /第二项/ }));
    expect(onToggle).toHaveBeenCalledWith("b");

    rerender(<Accordion items={ITEMS} openValues={["a", "b"]} onToggle={onToggle} />);
    expect(screen.getByRole("button", { name: /第二项/ }).getAttribute("aria-expanded")).toBe(
      "true"
    );
  });

  it("disabled 项点击不回调", () => {
    const onToggle = vi.fn();
    render(<Accordion items={ITEMS} openValues={[]} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: /禁用项/ }));
    expect(onToggle).not.toHaveBeenCalled();
  });
});

describe("Table", () => {
  it("thead/th/td 结构与容器溢出", () => {
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>源甲</TableCell>
            <TableCell>激活</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "名称" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "源甲" })).toBeTruthy();
  });
});

describe("Pagination", () => {
  it("页码渲染 + aria-current + 点击回调", () => {
    const onChange = vi.fn();
    render(<Pagination page={3} pageCount={10} onChange={onChange} />);
    const cur = screen.getByRole("button", { name: "第 3 页" });
    expect(cur.getAttribute("aria-current")).toBe("page");
    expect((cur as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "第 4 页" }));
    expect(onChange).toHaveBeenCalledWith(4);
  });

  it("大页数出现省略号且首尾恒显", () => {
    render(<Pagination page={5} pageCount={20} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "第 1 页" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "第 20 页" })).toBeTruthy();
    expect(screen.getAllByText("…").length).toBeGreaterThanOrEqual(1);
  });

  it("边界禁用：第 1 页上一页禁用；单页不渲染", () => {
    const { rerender } = render(
      <Pagination page={1} pageCount={5} onChange={vi.fn()} />
    );
    expect(
      (screen.getByRole("button", { name: "上一页" }) as HTMLButtonElement).disabled
    ).toBe(true);

    rerender(<Pagination page={1} pageCount={1} onChange={vi.fn()} />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("Breadcrumb", () => {
  it("nav/ol 结构；BreadcrumbPage 标记 aria-current", () => {
    render(
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">首页</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>详情</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    );
    const nav = screen.getByRole("navigation", { name: "breadcrumb" });
    expect(nav.querySelector("ol")).toBeTruthy();
    expect(screen.getByText("详情").getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("首页").getAttribute("href")).toBe("/");
  });
});

describe("Kbd / ScrollArea", () => {
  it("Kbd 渲染语义 <kbd>", () => {
    render(<Kbd>⌘K</Kbd>);
    expect(screen.getByText("⌘K").tagName).toBe("KBD");
  });

  it("ScrollArea 是 overflow-auto 容器", () => {
    render(
      <ScrollArea data-testid="sa">
        <div>长内容</div>
      </ScrollArea>
    );
    expect(screen.getByTestId("sa").className).toContain("overflow-auto");
  });
});

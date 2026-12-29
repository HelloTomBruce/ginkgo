import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import {
  useAppClientEntry,
  resetAppClientModuleCacheForTesting,
} from "./useAppClientEntry";

/** 桩掉 script 注入：jsdom 不会执行外部脚本，手动模拟 onload 与全局赋值 */
function stubScriptInjection(behavior: {
  onLoad?: () => void;
  fail?: boolean;
}) {
  const appended: HTMLScriptElement[] = [];
  const original = document.head.appendChild.bind(document.head);
  const spy = vi
    .spyOn(document.head, "appendChild")
    .mockImplementation(((node: Node) => {
      if (node instanceof HTMLScriptElement) {
        appended.push(node);
        queueMicrotask(() => {
          if (behavior.fail) {
            node.onerror?.(new Event("error"));
          } else {
            behavior.onLoad?.();
            node.onload?.(new Event("load"));
          }
        });
        return node;
      }
      return original(node);
    }) as typeof document.head.appendChild);
  return { appended, restore: () => spy.mockRestore() };
}

describe("useAppClientEntry 第三方客户端组件加载器", () => {
  beforeEach(() => {
    resetAppClientModuleCacheForTesting();
  });

  afterEach(() => {
    (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = undefined;
    vi.restoreAllMocks();
  });

  it("未声明 clientEntry 时不加载（idle，无脚本注入）", () => {
    const { appended, restore } = stubScriptInjection({});
    const { result } = renderHook(() => useAppClientEntry("ppt", undefined));
    expect(result.current.state).toBe("idle");
    expect(result.current.WorkspaceComponent).toBeNull();
    expect(appended).toHaveLength(0);
    restore();
  });

  it("声明 clientEntry → 注入脚本并从 __GINKGO_PLUGIN__ 取回组件", async () => {
    const Dummy = () => null;
    const { appended, restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          WorkspaceComponent: Dummy,
        };
      },
    });

    const { result } = renderHook(() => useAppClientEntry("ppt", "dist/client.js"));

    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.WorkspaceComponent).toBe(Dummy);
    expect(appended[0]?.src).toContain("/api/apps/ppt/client-entry");
    // 一次性全局消费
    expect(
      (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__
    ).toBeUndefined();
    restore();
  });

  it("脚本加载失败 → error 态且组件为 null（调用方回落通用视图）", async () => {
    const { restore } = stubScriptInjection({ fail: true });
    const { result } = renderHook(() => useAppClientEntry("ppt", "dist/client.js"));
    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current.WorkspaceComponent).toBeNull();
    restore();
  });

  it("模块级缓存：同一应用第二次挂载不再注入脚本", async () => {
    const Dummy = () => null;
    const first = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          WorkspaceComponent: Dummy,
        };
      },
    });
    const hook1 = renderHook(() => useAppClientEntry("ppt", "dist/client.js"));
    await waitFor(() => expect(hook1.result.current.state).toBe("ready"));
    expect(first.appended).toHaveLength(1);
    first.restore();

    const second = stubScriptInjection({});
    const hook2 = renderHook(() => useAppClientEntry("ppt", "dist/client.js"));
    await waitFor(() => expect(hook2.result.current.state).toBe("ready"));
    expect(second.appended).toHaveLength(0);
    second.restore();
  });

  it("仅导出 InputAccessoryComponent / settingsSections 等非工作台插槽时也视为 ready 并返回 runtimeModule", async () => {
    const DummyAccessory = () => null;
    const DummySettings = () => null;
    const { restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          InputAccessoryComponent: DummyAccessory,
          settingsSections: [
            { key: "ext", label: "扩展设置", Component: DummySettings },
          ],
        };
      },
    });

    const { result } = renderHook(() => useAppClientEntry("custom", "dist/client.js"));
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(result.current.WorkspaceComponent).toBeNull();
    expect(result.current.runtimeModule?.InputAccessoryComponent).toBe(DummyAccessory);
    expect(result.current.runtimeModule?.settingsSections?.[0]?.Component).toBe(
      DummySettings
    );
    restore();
  });
});


/** C3 降级告警（评审 R1 补验收：详设 track-c-plan.md §3.3 负正测） */
describe("useAppClientEntry C3 降级告警（dev 检测）", () => {
  beforeEach(() => {
    resetAppClientModuleCacheForTesting();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = undefined;
    vi.restoreAllMocks();
  });

  it("嵌套导出（白名单外唯一对象键）→ warn 含修复指引", async () => {
    const { restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          __plugin_inner__: { WorkspaceComponent: () => null },
        };
      },
    });
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    });
    const { result } = renderHook(() =>
      useAppClientEntry("nested_app", "dist/client.js")
    );
    await waitFor(() => expect(result.current.state).toBe("error"));
    // 嵌套插件无可用插槽（宿主回落通用视图）——本检测的价值是给出「为什么」
    expect(warns.some((w) => w.includes("疑似嵌套导出"))).toBe(true);
    restore();
  });

  it("合法单导出对象型插槽（uiSpecLibrary）→ 不误报嵌套（评审 R2）", async () => {
    const { restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          uiSpecLibrary: { components: [] },
        };
      },
    });
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    });
    const { result } = renderHook(() =>
      useAppClientEntry("uispec_only", "dist/client.js")
    );
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(warns.some((w) => w.includes("疑似嵌套导出"))).toBe(false);
    restore();
  });

  it("契约声明 workspaceMount 但导出缺失 → 声明缺失 warn", async () => {
    const { restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          uiSpecLibrary: { components: [] }, // 没有 WorkspaceComponent
        };
      },
    });
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    });
    const { result } = renderHook(() =>
      useAppClientEntry("missing_ws", "dist/client.js", {
        declaredRuntimeSlots: ["WorkspaceComponent"],
      })
    );
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(
      warns.some((w) => w.includes("WorkspaceComponent") && w.includes("导出缺失"))
    ).toBe(true);
    restore();
  });

  it("正常应用零 warn（无嵌套/无未知键/声明齐备）", async () => {
    const Dummy = () => null;
    const { restore } = stubScriptInjection({
      onLoad: () => {
        (window as unknown as { __GINKGO_PLUGIN__?: unknown }).__GINKGO_PLUGIN__ = {
          WorkspaceComponent: Dummy,
        };
      },
    });
    const warns: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warns.push(args.map(String).join(" "));
    });
    const { result } = renderHook(() =>
      useAppClientEntry("clean_app", "dist/client.js", {
        declaredRuntimeSlots: ["WorkspaceComponent"],
      })
    );
    await waitFor(() => expect(result.current.state).toBe("ready"));
    expect(warns.filter((w) => w.includes("[client-entry]"))).toEqual([]);
    restore();
  });
});

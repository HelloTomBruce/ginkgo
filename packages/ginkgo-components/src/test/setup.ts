import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// vmThreads 复用同一 jsdom 实例:逐用例清理已挂载树,防跨文件 DOM/事件泄漏
afterEach(() => {
  cleanup();
});

// Radix UI（Tooltip 等）依赖的浏览器 API 在 jsdom 中缺失，统一 mock
// （与宿主 src/test/setup.ts 同款；node 环境的测试没有 DOM，守卫跳过）
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
}

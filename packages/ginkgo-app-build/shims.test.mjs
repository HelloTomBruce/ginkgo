import { describe, it, expect, beforeAll } from "vitest";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";

/**
 * C6 机械同源断言（research 清单）：shim 的符号面必须 ⊆ 宿主运行时契约
 * （window.__GINKGO_RUNTIME__ 提供的实例成员）——此前靠注释约束双端同步，
 * 单侧修改（如 React 19 移除 API / 宿主桥漏出口）会静默漂移成线上 hooks 报错。
 * 本测试把「符号面对齐」变成 CI 红线。
 */
const RUNTIME = {
  React,
  jsxRuntime,
  createLibrary: (/* stub */) => ({}),
  createParser: (/* stub */) => ({}),
  defineComponent: (/* stub */) => ({}),
  Renderer: (/* stub */) => ({}),
  useTriggerAction: (/* stub */) => ({}),
  useSetFieldValue: (/* stub */) => ({}),
};

describe("shims ↔ 宿主运行时机械同源（C6）", () => {
  beforeAll(() => {
    globalThis.__GINKGO_RUNTIME__ = RUNTIME;
  });

  it("react shim：每个导出都对应真实 React 成员且引用同源", async () => {
    const mod = await import("./shims/react.ts");
    for (const [name, value] of Object.entries(mod)) {
      if (name === "default") {
        expect(value).toBe(React); // default = 宿主同一 React 实例（同源断言）
        continue;
      }
      // 不做 ?? 兜底——兜底会让「宿主 React 移除该 API」的漂移恒绿，
      // 正是本测试要拦截的形态
      expect(React[name], `react shim 导出 ${name} 在宿主 React 上不存在`).toBeDefined();
      expect(value, `react shim 导出 ${name} 与宿主 React 引用不同源`).toBe(React[name]);
    }
  });

  it("jsxRuntime shim：导出与宿主 jsxRuntime 同源", async () => {
    const mod = await import("./shims/jsxRuntime.ts");
    for (const [name, value] of Object.entries(mod)) {
      expect(jsxRuntime[name], `jsxRuntime shim 导出 ${name} 在宿主 jsx-runtime 上不存在`).toBeDefined();
      expect(value, `jsxRuntime shim 导出 ${name} 与宿主引用不同源`).toBe(jsxRuntime[name]);
    }
  });

  it("reactLang shim：符号面 ⊆ 运行时契约（缺出口 = 静默漂移）", async () => {
    const mod = await import("./shims/reactLang.ts");
    const required = ["Renderer", "createLibrary", "createParser", "defineComponent", "useTriggerAction", "useSetFieldValue"];
    for (const name of required) {
      expect(mod[name], `reactLang shim 缺少契约符号 ${name}`).toBeDefined();
    }
  });
});

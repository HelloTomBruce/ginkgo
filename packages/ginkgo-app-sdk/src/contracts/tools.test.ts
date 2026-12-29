import { describe, it, expect } from "vitest";
import { defineTool, defineTools, type AppToolTable } from "./tools";
import type { AppPackageDefinition } from "../types";

/**
 * C1 工具类型契约（详设 docs/track-c-plan.md §1）：
 * - defineTool 恒等 + execute 入参由 schema 类型参数直接推导（编译期锁定）
 * - defineTools 记录恒等（键级类型保留）
 * - 产物可直接赋给 server.getTools 现有签名（零迁移兼容）
 * - **零 zod 依赖实证**：手写 safeParse schema（鸭子类型）——zod 对象天然
 *   满足同一接口（harness-core zodTool 已在生产路径验证）
 */

/** 手写最小 schema（鸭子类型满足 ToolInputSchema——不 import zod） */
function stringSchema(): ToolInputSchemaShim<{ text: string }> {
  return {
    safeParse: (input: unknown) => {
      const v = (input as { text?: unknown })?.text;
      return typeof v === "string"
        ? { success: true as const, data: { text: v } }
        : { success: false as const, error: "text must be string" };
    },
  };
}

/** zod ZodType 的最小同构 shim（测试期类型；结构满足 ToolInputSchema） */
interface ToolInputSchemaShim<S> {
  safeParse(input: unknown): { success: true; data: S } | { success: false; error: unknown };
}

const tools = defineTools({
  notes_append: defineTool({
    description: "追加备忘",
    inputSchema: stringSchema(),
    execute: async (args) => {
      // 编译期锁定：args 由 schema 类型参数直接推导为 { text: string }
      const t: string = args.text;
      return { ok: true, echo: t };
    },
  }),
  probe: defineTool({
    description: "无参探查",
    inputSchema: { safeParse: () => ({ success: true as const, data: {} }) } as ToolInputSchemaShim<Record<string, never>>,
    execute: async () => ({ available: true }),
  }),
});

describe("defineTools/defineTool（C1 工具类型契约）", () => {
  it("恒等运行时：键集保持", () => {
    expect(tools.notes_append).toBeDefined();
    expect(Object.keys(tools).sort()).toEqual(["notes_append", "probe"]);
  });

  it("execute 可真实调用且入参形状由 schema 推导", async () => {
    const r = (await tools.notes_append.execute(
      { text: "hello" },
      {} as Parameters<typeof tools.notes_append.execute>[1]
    )) as { ok: boolean; echo: string };
    expect(r.echo).toBe("hello");
  });

  it("产物兼容 server.getTools 现有返回签名（Record<string, unknown>）——零迁移", () => {
    const server = {
      getTools: (): Record<string, unknown> => tools,
    };
    expect(Object.keys(server.getTools())).toContain("notes_append");
  });

  it("AppToolTable 类型面：键级保留（编译期锁定，运行时形状断言）", () => {
    const table: AppToolTable = tools;
    expect(Object.keys(table)).toHaveLength(2);
  });

  it("defineTools 产物可入 AppPackageDefinition.server.getTools（契约面贯通）", () => {
    const def: AppPackageDefinition = {
      manifest: { id: "t", name: "t", description: "t", icon: "Box" },
      client: { welcomeMessage: "hi", presetQueries: [] },
      server: { getTools: () => tools },
    };
    expect(def.server?.getTools).toBeDefined();
  });
});

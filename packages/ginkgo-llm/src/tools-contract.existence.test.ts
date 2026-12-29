import { describe, it, expect } from "vitest";
import { asSchema } from "./ai"; // 防腐层：ai 适配层出口（守卫按文本扫描，注释避免字面量）
import { z } from "zod";
import { defineTool } from "@ginkgolab/app-sdk";

/**
 * C1 存在性单测（评审 R5，详设 docs/track-c-plan.md §1）：defineTool 产物
 * （zod inputSchema）经 AI SDK asSchema 全链产出非空 JSON Schema——
 * 「运行时解析由宿主管道保证」的运行期背书（zodTool.ts 曾记录 ai@4.3+zod@4
 * schema 丢失事故：参数全空，模型侧工具不可用）。
 */
describe("defineTool 产物 × AI SDK asSchema 全链（C1 存在性）", () => {
  it("zod inputSchema 经 asSchema 产出非空 JSON Schema（工具入参对模型可见）", () => {
    // 运行期 def.inputSchema 就是这个 z 对象（契约面的 ToolInputSchema<S>
    // 是类型窄化视图——鸭子接口的 S 关联正是 zod 的解析类型）
    const inputSchema = z.object({ text: z.string().describe("内容") });
    const def = defineTool({
      description: "探针",
      inputSchema,
      execute: async () => ({ ok: true }),
    });
    const schema = asSchema(def.inputSchema as z.ZodType<{ text: string }>);
    const json = schema.jsonSchema as { type: string; properties?: Record<string, unknown> };
    expect(json.type).toBe("object");
    expect(json.properties?.text).toBeDefined();
  });
});

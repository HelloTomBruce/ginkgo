/* eslint-disable @typescript-eslint/no-explicit-any --
 * 工具集记录的异构泛型约束：Record<string, AppToolDef<any, any>> 的 any 是
 * 推导的必要擦除（AI SDK tool() 同款形态）；行为由 tools.test.ts 类型面锁定 */
/**
 * 工具执行调用选项（AI SDK `ToolCallOptions` 的最小同构子集）：
 * 运行期由宿主管道（AI SDK 工具执行）原样透传。
 * ⚠️ **应用上下文（AppToolsContext）不在此注入**——ctx 类资源（storage 等）
 * 请经 getTools 闭包捕获（模板 appendNoteTool 的 notesCollection() 同款模式）。
 */
export interface AppToolCallOptions {
  toolCallId: string;
  abortSignal?: AbortSignal;
}

/** 单工具定义：execute 入参直接关联 schema 类型参数 S（无条件类型，推导直达） */
export interface AppToolDef<S, O = unknown> {
  description: string;
  inputSchema: ToolInputSchema<S>;
  /**
   * 工具执行体。入参类型 = inputSchema 的解析类型（S）；callOpts 为 AI SDK
   * 工具调用的最小选项（toolCallId/abortSignal）——**不是 AppToolsContext**
   * （评审 C1 修正：那由 getTools 闭包捕获，宿主不在 execute 注入 ctx）。
   */
  execute(args: S, callOpts: AppToolCallOptions): Promise<O> | O;
}

/**
 * @ginkgolab/app-sdk · 工具定义类型契约（轨道 C1，详设 docs/track-c-plan.md §1）。
 *
 * 目的：应用工具的 `execute` 入参从 schema **自动推导**——第三方开发者写一遍
 * schema 即获得参数类型与补全，不再手写两遍（schema 字段 + 泛型）。
 *
 * 归属 L0 的纪律：
 * - **零运行时依赖**：本文件只有类型与恒等 helper，不做 schema 执行
 *   （运行时校验仍是 harness-core `zodTool` / 宿主管道的职责）；
 * - **零新依赖**：schema 形态用最小结构接口描述——zod 对象天然满足本接口
 *   （`safeParse` 返回 `{ success: true; data: I }`），app-sdk 不引入 zod 依赖；
 * - **兼容**：`defineTools` 产物可直接赋给 `server.getTools` 现有返回签名
 *   （`Record<string, unknown>` 的子类型），存量应用零迁移。
 *
 * 推导设计（实测约束）：execute 入参**直接关联 schema 的类型参数 S**
 * （`ToolInputSchema<S>` 的 S = 解析后入参类型）——不经条件类型（延迟条件
 * 类型在推断期为 unknown）。因此单工具经 `defineTool` 获得参数推导，
 * `defineTools` 负责记录键级类型（恒等）。
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * import { defineTool, defineTools } from "@ginkgolab/app-sdk";
 *
 * export const appTools = defineTools({
 *   notes_append: defineTool({
 *     description: "追加备忘",
 *     inputSchema: z.object({ text: z.string() }),
 *     execute: async (args, ctx) => {
 *       args.text;        // ✅ 自动推导 string（有补全）
 *       return { ok: true };
 *     },
 *   }),
 * });
 * // server.getTools: (ctx) => appTools   ← 直接返回，键级类型保留
 * ```
 */

/**
 * 工具入参 schema 的最小结构接口：类型参数 S = **解析后的入参类型**。
 * zod 的 `ZodType<S>` 天然满足（`safeParse` 成功分支返回 `{ data: S }`）。
 * 运行时解析语义由调用方（宿主管道/zodTool）保证，本契约只承载类型。
 */
export interface ToolInputSchema<S> {
  safeParse(input: unknown): { success: true; data: S } | { success: false; error: unknown };
}

/** 单工具定义：execute 入参直接关联 schema 类型参数 S（无条件类型，推导直达） */
export interface AppToolDef<S, O = unknown> {
  description: string;
  inputSchema: ToolInputSchema<S>;
  /**
   * 工具执行体。入参类型 = inputSchema 的解析类型（S）；callOpts 为 AI SDK
   * 工具调用的最小选项（toolCallId/abortSignal）——**不是 AppToolsContext**
   * （评审 C1 修正：应用上下文经 getTools 闭包捕获，宿主不在 execute 注入 ctx）。
   */
  execute(args: S, callOpts: AppToolCallOptions): Promise<O> | O;
}

/** defineTools 产物表：工具名 → 定义（键级类型保留，供 server 契约面消费） */
export type AppToolTable = Record<string, AppToolDef<any, any>>;

/**
 * 单工具定义 helper（恒等运行时）：schema 推 execute 入参类型的**推导点**。
 * 记录级聚合用 defineTools（恒等）。
 */
export function defineTool<S, O = unknown>(def: AppToolDef<S, O>): AppToolDef<S, O> {
  return def;
}

/**
 * 工具集定义 helper（恒等运行时）：只为键级契约面服务，
 * 不改写、不校验、不包装——传入什么返回什么。
 */
export function defineTools<T extends Record<string, AppToolDef<any, any>>>(tools: T): T {
  return tools;
}

// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { newRunId, type TelemetrySink } from "@ginkgolab/harness-core";
import { resolveTurnParams, TASK_TOKEN_BUDGET_WINDOW_FACTOR, type ResolveTurnParamsDeps } from "./modelParams";
import type { ModelCatalog } from "@ginkgolab/harness-core";

/**
 * B3-2 缺省任务 token 预算——**行为级**测试（评审 R7 重写：原 tautology 文件
 * 手抄公式断言自己，已删）。直接驱 resolveTurnParams，锁定优先级矩阵：
 *   客户端显式 >0 → 钳 10k–5M 生效；客户端显式 ≤0 → 关闭（null）；
 *   env 显式 >0 生效；env "abc"（NaN）→ **落缺省**（行为与旧「关闭」不同——
 *   垃圾输入的语义在 B3-2 有意变化为宽预算）；缺省 = catalog 窗口 × 2。
 */

const telemetry: TelemetrySink = { emit: () => {} };
/** 测试 catalog：固定 128k 窗口 → 缺省预算 256k */
const testModelCatalog: ModelCatalog = {
  resolveContextWindow: () => 128_000,
} as unknown as ModelCatalog;

function makeDeps(budgetTokens?: number | string): ResolveTurnParamsDeps {
  return {
    rawBody: {
      messages: [],
      apiKey: "test-key",
      ...(budgetTokens !== undefined ? { budgetTokens } : {}),
    } as ResolveTurnParamsDeps["rawBody"],
    auth: null,
    sanitizedMessages: [],
    clientAppId: "general",
    defaultAppId: "general",
    modelCatalog: testModelCatalog,
    telemetry,
    runId: newRunId(),
  };
}

async function resolveBudget(budgetTokens?: number | string, envValue?: string): Promise<number | null> {
  if (envValue === undefined) delete process.env.LLM_TASK_TOKEN_BUDGET;
  else process.env.LLM_TASK_TOKEN_BUDGET = envValue;
  const result = await resolveTurnParams(makeDeps(budgetTokens));
  if (result.kind !== "params") return null;
  return result.params.taskTokenBudget;
}

describe("B3-2 缺省任务 token 预算（优先级矩阵）", () => {
  afterEach(() => {
    delete process.env.LLM_TASK_TOKEN_BUDGET;
  });

  it("倍率契约 = 2（改动需更新 DEC-1798536845885）", () => {
    expect(TASK_TOKEN_BUDGET_WINDOW_FACTOR).toBe(2);
  });

  it("三态皆未提供 → 缺省 = 128k × 2 = 256000", async () => {
    expect(await resolveBudget(undefined, undefined)).toBe(256_000);
  });

  it("客户端显式 >0 覆盖 env 与缺省（钳 10k–5M）", async () => {
    expect(await resolveBudget(50_000, "900_000")).toBe(50_000);
    expect(await resolveBudget(500, undefined)).toBe(10_000); // 下限钳
    expect(await resolveBudget(99_999_999, undefined)).toBe(5_000_000); // 上限钳
  });

  it("客户端显式 ≤0 → 关闭（null，逃生舱保留）", async () => {
    expect(await resolveBudget(0, "900_000")).toBeNull();
    expect(await resolveBudget(-5, undefined)).toBeNull();
  });

  it("env 显式 >0 生效（客户端未提供时）", async () => {
    expect(await resolveBudget(undefined, "300000")).toBe(300000);
  });

  it("env 带下划线分隔（'300_000' → Number 为 NaN）→ 落缺省（env 惯例纯数字）", async () => {
    expect(await resolveBudget(undefined, "300_000")).toBe(256_000);
  });

  it("env 垃圾输入（'abc' → NaN）→ 落缺省宽预算（B3-2 有意语义：宁可用宽护栏也不裸奔）", async () => {
    expect(await resolveBudget(undefined, "abc")).toBe(256_000);
  });

  it("env 空串（Number('')=0）→ 视为显式关闭", async () => {
    expect(await resolveBudget(undefined, "")).toBeNull();
  });

  it("客户端空串 → 跳过客户端位，env 正常生效", async () => {
    expect(await resolveBudget("", "300000")).toBe(300000);
  });
});

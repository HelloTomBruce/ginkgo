// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { newRunId, type TelemetrySink } from "@ginkgolab/harness-core";
import { resolveTurnParams, type ResolveTurnParamsDeps } from "./modelParams";

const telemetry: TelemetrySink = { emit: () => {} };

function makeDeps(toolTimeoutMs?: number | string): ResolveTurnParamsDeps {
  return {
    rawBody: {
      messages: [],
      apiKey: "test-key",
      ...(toolTimeoutMs !== undefined ? { toolTimeoutMs } : {}),
    } as ResolveTurnParamsDeps["rawBody"],
    auth: null,
    sanitizedMessages: [],
    clientAppId: "general",
    defaultAppId: "general",
    telemetry,
    runId: newRunId(),
  };
}

async function resolveToolTimeoutMs(
  toolTimeoutMs?: number | string,
  envValue?: string
): Promise<number | null> {
  if (envValue === undefined) delete process.env.LLM_TOOL_TIMEOUT_MS;
  else process.env.LLM_TOOL_TIMEOUT_MS = envValue;
  const result = await resolveTurnParams(makeDeps(toolTimeoutMs));
  if (result.kind !== "params") return null;
  return result.params.toolTimeoutMs;
}

describe("resolveTurnParams: toolTimeoutMs 优先级与钳制（T2）", () => {
  afterEach(() => {
    delete process.env.LLM_TOOL_TIMEOUT_MS;
  });

  it("缺省 90000（客户端与环境都未提供）", async () => {
    expect(await resolveToolTimeoutMs(undefined, undefined)).toBe(90_000);
  });

  it("优先级：客户端字段 > env LLM_TOOL_TIMEOUT_MS > 缺省", async () => {
    // 客户端给 10000，env 给 300000 → 取客户端
    expect(await resolveToolTimeoutMs(10_000, "300000")).toBe(10_000);
    // 客户端未给，env 给 300000 → 取 env
    expect(await resolveToolTimeoutMs(undefined, "300000")).toBe(300_000);
  });

  it("钳制 5000–600000：低于下限抬到 5s，高于上限压到 10min", async () => {
    expect(await resolveToolTimeoutMs(100)).toBe(5_000);
    expect(await resolveToolTimeoutMs(999_999)).toBe(600_000);
    // env 路径同样被钳
    expect(await resolveToolTimeoutMs(undefined, "50")).toBe(5_000);
    expect(await resolveToolTimeoutMs(undefined, "99999999")).toBe(600_000);
  });

  it("非法值回落缺省：客户端空串/NaN、env 非数字或 <=0 均不生效", async () => {
    expect(await resolveToolTimeoutMs("", undefined)).toBe(90_000);
    expect(await resolveToolTimeoutMs("abc", undefined)).toBe(90_000);
    expect(await resolveToolTimeoutMs(undefined, "not-a-number")).toBe(90_000);
    expect(await resolveToolTimeoutMs(undefined, "-5000")).toBe(90_000);
    expect(await resolveToolTimeoutMs(undefined, "0")).toBe(90_000);
  });

  it("客户端显式 0 视为无效（回落缺省 90000，不产生 0 = 关闭语义）", async () => {
    // 注：环境变量 0 走 env 分支的 >0 守卫同样回落缺省；关闭兜底的能力
    // 目前未开放（如需关闭语义应显式设计，不能靠 0 值副作用）
    expect(await resolveToolTimeoutMs(0, undefined)).toBe(90_000);
  });
});

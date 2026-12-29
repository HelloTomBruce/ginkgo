// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { newRunId, type TelemetrySink } from "@ginkgolab/harness-core";
import { resolveTurnParams, type ResolveTurnParamsDeps } from "./modelParams";
import type { ModelCatalog } from "@ginkgolab/models";

const telemetry: TelemetrySink = { emit: () => {} };
/** 测试 catalog：固定 128k 窗口（缺省预算 = 256k，B3-2） */
const testModelCatalog: ModelCatalog = {
  resolveContextWindow: () => 128_000,
} as unknown as ModelCatalog;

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
    modelCatalog: testModelCatalog,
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

/** 来源 C 合议夹具：显式 mode/confirm + 可选 hook + 可选会话 id */
function depsWith(opts: {
  mode?: unknown;
  confirm?: unknown;
  hook?: ResolveTurnParamsDeps["resolveAuthoritativeTurn"];
  /** undefined = 缺省带会话 id；null = 不带会话 id */
  sessionId?: string | null;
}): ResolveTurnParamsDeps {
  return {
    ...makeDeps(),
    clientSessionId: opts.sessionId === undefined ? "sess-hook" : (opts.sessionId ?? undefined),
    ...(opts.hook ? { resolveAuthoritativeTurn: opts.hook } : {}),
    rawBody: {
      messages: [],
      apiKey: "test-key",
      ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
      ...(opts.confirm !== undefined ? { confirm: opts.confirm } : {}),
    } as ResolveTurnParamsDeps["rawBody"],
  };
}

async function resolveMode(deps: ResolveTurnParamsDeps): Promise<{ mode: string; confirm: boolean }> {
  const result = await resolveTurnParams(deps);
  if (result.kind !== "params") throw new Error("expect params");
  return { mode: result.params.mode, confirm: result.params.confirm };
}

describe("resolveTurnParams: 来源 C 会话态合议（resolveAuthoritativeTurn，elevate-only）", () => {
  it("请求 plan + 权威 build → 生效 build（elevate，事故形态：旧链路丢确认语义）", async () => {
    const r = await resolveMode(
      depsWith({ mode: "plan", hook: async () => ({ mode: "build", confirm: false }) }),
    );
    expect(r).toEqual({ mode: "build", confirm: false });
  });

  it("请求 build + 权威 plan → 维持 build（clamp 不降档，PUT 时延竞态保护）", async () => {
    const r = await resolveMode(
      depsWith({ mode: "build", hook: async () => ({ mode: "plan", confirm: false }) }),
    );
    expect(r).toEqual({ mode: "build", confirm: false });
  });

  it("confirm 轮不吃合议且 hook 不调用（confirm 蕴含 build，语义独立）", async () => {
    const hook = vi.fn(async () => ({ mode: "build" as const, confirm: false }));
    const r = await resolveMode(depsWith({ mode: "plan", confirm: true, hook }));
    expect(r).toEqual({ mode: "build", confirm: true });
    expect(hook).not.toHaveBeenCalled();
  });

  it("hook 抛错 → 按请求归一值继续（不阻断轮次）+ AUTHORITATIVE_TURN_HOOK_FAILED 遥测", async () => {
    const emit = vi.fn();
    const r = await resolveMode({
      ...depsWith({
        mode: "plan",
        hook: async () => {
          throw new Error("store down");
        },
      }),
      telemetry: { emit },
    });
    expect(r).toEqual({ mode: "plan", confirm: false });
    expect(
      emit.mock.calls.some(
        (c) => (c[0] as { code?: string }).code === "AUTHORITATIVE_TURN_HOOK_FAILED",
      ),
    ).toBe(true);
  });

  it("hook 返回 undefined（无意见）→ 按请求归一值继续", async () => {
    const r = await resolveMode(depsWith({ mode: "plan", hook: async () => undefined }));
    expect(r).toEqual({ mode: "plan", confirm: false });
  });

  it("无会话 id / 未注入 hook → 现状不变（请求归一值直通，hook 不调用）", async () => {
    const hook = vi.fn(async () => ({ mode: "build" as const, confirm: false }));
    expect(await resolveMode(depsWith({ mode: "plan", sessionId: null, hook }))).toEqual({
      mode: "plan",
      confirm: false,
    });
    expect(hook).not.toHaveBeenCalled();
    expect(await resolveMode(depsWith({ mode: "plan" }))).toEqual({
      mode: "plan",
      confirm: false,
    });
  });
});

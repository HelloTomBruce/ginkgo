import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createResilientFetch,
  resolveResiliencePolicy,
} from "./resilience";

/** 韧性 env 兜底直读 process.env：用例间清理避免互相污染与本机环境干扰 */
const RESILIENCE_ENV_KEYS = [
  "HARNESS_RESILIENCE_MAX_RETRIES",
  "HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS",
  "HARNESS_RESILIENCE_TIMEOUT_MS",
  "HARNESS_RESILIENCE_FALLBACK_MODELS",
  "HARNESS_FALLBACK_MODELS",
  "LLM_MAX_RETRIES",
  "LLM_REQUEST_TIMEOUT_MS",
  "LLM_FALLBACK_MODELS",
];

let envBackup: Record<string, string | undefined>;

beforeEach(() => {
  envBackup = {};
  for (const key of RESILIENCE_ENV_KEYS) {
    envBackup[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of RESILIENCE_ENV_KEYS) {
    if (envBackup[key] === undefined) delete process.env[key];
    else process.env[key] = envBackup[key];
  }
  vi.restoreAllMocks();
});

describe("resolveResiliencePolicy 配置归一（P1-1）", () => {
  it("无任何来源时使用缺省（maxRetries=2 / requestTimeoutMs=60000 / 无 fallback）", () => {
    const policy = resolveResiliencePolicy(undefined);
    expect(policy.maxRetries).toBe(2);
    expect(policy.requestTimeoutMs).toBe(60000);
    expect(policy.fallbacks).toEqual([]);
  });

  it("configResilience（resolved config）生效：maxRetries / timeoutMs / fallbackModels", () => {
    const policy = resolveResiliencePolicy(undefined, {
      maxRetries: 4,
      timeoutMs: 45000,
      fallbackModels: ["cfg-a", "cfg-b"],
    });
    expect(policy.maxRetries).toBe(4);
    expect(policy.requestTimeoutMs).toBe(45000);
    expect(policy.fallbacks.map((s) => s.model)).toEqual(["cfg-a", "cfg-b"]);
  });

  it("env 兜底链：HARNESS_RESILIENCE_* 新名优先，LLM_* deprecated 兼容", () => {
    // 新名生效
    process.env.HARNESS_RESILIENCE_MAX_RETRIES = "5";
    process.env.HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS = "12000";
    process.env.HARNESS_RESILIENCE_FALLBACK_MODELS = '["new-name"]';
    const viaNew = resolveResiliencePolicy(undefined);
    expect(viaNew.maxRetries).toBe(5);
    expect(viaNew.requestTimeoutMs).toBe(12000);
    expect(viaNew.fallbacks.map((s) => s.model)).toEqual(["new-name"]);

    // 旧名（deprecated）仍兼容
    delete process.env.HARNESS_RESILIENCE_MAX_RETRIES;
    delete process.env.HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS;
    delete process.env.HARNESS_RESILIENCE_FALLBACK_MODELS;
    process.env.LLM_MAX_RETRIES = "1";
    process.env.LLM_REQUEST_TIMEOUT_MS = "9000";
    process.env.LLM_FALLBACK_MODELS = '["legacy-name"]';
    const viaLegacy = resolveResiliencePolicy(undefined);
    expect(viaLegacy.maxRetries).toBe(1);
    expect(viaLegacy.requestTimeoutMs).toBe(9000);
    expect(viaLegacy.fallbacks.map((s) => s.model)).toEqual(["legacy-name"]);

    // 新旧并存：新名胜出
    process.env.HARNESS_RESILIENCE_MAX_RETRIES = "3";
    const viaBoth = resolveResiliencePolicy(undefined);
    expect(viaBoth.maxRetries).toBe(3);
  });

  it("configResilience 与 env 并存时 config 胜出；请求体始终最高", () => {
    process.env.HARNESS_RESILIENCE_MAX_RETRIES = "1";
    const policy = resolveResiliencePolicy(undefined, { maxRetries: 4 });
    expect(policy.maxRetries).toBe(4);

    const viaBody = resolveResiliencePolicy({ maxRetries: 0 }, { maxRetries: 4 });
    expect(viaBody.maxRetries).toBe(0);
  });

  it("请求体显式空数组 fallbacks 覆盖 config 链（含空数组的显式语义）", () => {
    const policy = resolveResiliencePolicy(
      { fallbacks: [] },
      { fallbackModels: ["cfg-a"] }
    );
    expect(policy.fallbacks).toEqual([]);
  });

  it("钳制边界：maxRetries 钳 0–5、requestTimeoutMs 钳 5s–300s", () => {
    expect(resolveResiliencePolicy({ maxRetries: 99 }).maxRetries).toBe(5);
    expect(resolveResiliencePolicy({ requestTimeoutMs: 1 }).requestTimeoutMs).toBe(5000);
    expect(resolveResiliencePolicy({ requestTimeoutMs: 999_999 }).requestTimeoutMs).toBe(300000);
  });
});

describe("combineAbortSignals 监听器治理（P2）", () => {
  it("重试迭代结束摘除 callerSignal 监听器：N 次重试不残留 N 对 pending 监听器", async () => {
    let calls = 0;
    const failingFetch: typeof fetch = async () => {
      calls++;
      return new Response("boom", { status: 500 });
    };
    const fetchWithRetry = createResilientFetch(
      failingFetch,
      { maxRetries: 3, backoffBaseMs: 0, requestTimeoutMs: 5000 },
      { sleep: async () => {} }
    );
    const caller = new AbortController();

    const removeSpy = vi.spyOn(AbortSignal.prototype, "removeEventListener");
    const addSpy = vi.spyOn(AbortSignal.prototype, "addEventListener");

    const res = await fetchWithRetry("https://x.test/", { signal: caller.signal });
    expect(res.status).toBe(500);
    // 最后一轮迭代的 dispose 延迟到响应体生命周期结束（评审 major 修复）：
    // 上层 SDK 解析错误前总会先消费错误体——这里 text() 读毕即触发摘除
    await res.text();
    // 首次 + 3 次重试 = 4 次 fetch
    expect(calls).toBe(4);
    // 每次迭代给 caller 与 timeout signal 各挂 1 对监听器（共 2），fetch settle 后
    // dispose 摘除同一对——add 与 remove 逐步配对，不随重试次数累积
    expect(addSpy.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(removeSpy.mock.calls.length).toBeGreaterThanOrEqual(8);
  });

  it("caller 中途 abort：中止语义不受 dispose 影响", async () => {
    let calls = 0;
    const failingFetch: typeof fetch = async (_input, init) => {
      calls++;
      // 首次调用返回可重试的 500，推进到下一次迭代
      if (calls === 1) return new Response("boom", { status: 500 });
      // 第二次迭代内触发 caller abort（combineAbortSignals 同步传导到 init.signal）
      caller.abort(new Error("user stop"));
      if (init?.signal?.aborted) {
        throw init.signal.reason ?? new Error("aborted");
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason ?? new Error("aborted"))
        );
      });
    };
    const fetchWithRetry = createResilientFetch(
      failingFetch,
      { maxRetries: 5, backoffBaseMs: 0, requestTimeoutMs: 5000 },
      { sleep: async () => {} }
    );
    const caller = new AbortController();
    await expect(
      fetchWithRetry("https://x.test/", { signal: caller.signal })
    ).rejects.toThrow("user stop");
    // 中止发生在第 2 次调用：未被透明重试吞掉
    expect(calls).toBe(2);
  });
});

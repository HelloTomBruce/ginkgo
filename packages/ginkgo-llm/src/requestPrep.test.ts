import { describe, it, expect, vi } from "vitest";
import { newRunId } from "@ginkgolab/harness-core";
import { createAdmissionGate } from "./admission";
import { prepareTurn, type PrepareTurnDeps } from "./requestPrep";

const telemetry = { emit: vi.fn(), flush: async () => {} } as never;

const streamHub = {
  runningCount: async () => 0,
  hasTask: async () => false,
  getTask: async () => undefined,
  createResponse: async () => null,
  abortTask: async () => undefined,
} as never;

const makeRequest = (body: unknown) =>
  new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const baseDeps = (admission: PrepareTurnDeps["admission"], extra: Partial<PrepareTurnDeps> = {}) =>
  ({
    req: makeRequest({ sessionId: "sess_regression", messages: [] }),
    opts: { defaultAppId: "general" },
    telemetry,
    runId: newRunId(),
    streamHub,
    maxConcurrentTasks: 1,
    admission,
    ...extra,
  }) as PrepareTurnDeps;

describe("prepareTurn 准入顺序与租约", () => {
  it("配额拒绝不泄漏并发名额（回归：曾把 8 个名额吃满导致永久 429）", async () => {
    const gate = createAdmissionGate({ limit: 1, runningCount: async () => 0 });
    const result = await prepareTurn(
      baseDeps(gate, {
        quota: { tenantTokenLimit: 100, windowMs: 1000 },
        costLedger: { sumUsage: async () => ({ tokens: 200 }) } as never,
      })
    );

    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(429);
    // 关键断言：拒绝路径不得占用名额
    expect(gate.reservedCount()).toBe(0);
  });

  it("准入通过返回租约，释放后名额归零", async () => {
    const gate = createAdmissionGate({ limit: 1, runningCount: async () => 0 });
    const result = await prepareTurn(baseDeps(gate));

    expect(result.kind).toBe("turn");
    if (result.kind !== "turn") return;
    expect(result.turn.lease).not.toBeNull();
    expect(gate.reservedCount()).toBe(1);

    result.turn.lease!.release();
    expect(gate.reservedCount()).toBe(0);
  });

  it("并发已满时返回 429 且不再叠加占位", async () => {
    const gate = createAdmissionGate({ limit: 1, runningCount: async () => 0 });
    const first = await gate.tryAcquire();
    expect(first).not.toBeNull();

    const result = await prepareTurn(baseDeps(gate));
    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(429);
    expect(gate.reservedCount()).toBe(1);
  });

  it("重连接入不占并发名额", async () => {
    const gate = createAdmissionGate({ limit: 1, runningCount: async () => 0 });
    const reconnectHub = {
      runningCount: async () => 0,
      hasTask: async () => true,
      getTask: async () => ({ chunks: [] }),
      createResponse: async () => new Response("reconnected", { status: 200 }),
      abortTask: async () => undefined,
    } as never;

    const result = await prepareTurn(
      baseDeps(gate, {
        req: makeRequest({ sessionId: "sess_regression", reconnect: true, messages: [] }),
        streamHub: reconnectHub,
      })
    );

    expect(result.kind).toBe("response");
    if (result.kind === "response") expect(result.response.status).toBe(200);
    expect(gate.reservedCount()).toBe(0);
  });
});

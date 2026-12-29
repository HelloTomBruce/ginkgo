// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";

/**
 * TASK-124 · analyzeRuntime 组合根遥测断言（C0-B verdict 透传 + hook outcome）。
 *
 * 通过 mock createAnalyzeHandler 捕获真实装配的 opts，驱动**真实接线**的
 * sessions 适配器与 onTaskFinish 转发段（非平行复刻实现）：
 *   - [context-update]：verdict 失败不再被当成功吞没（T0.4 F7 闭合），
 *     结构化字段 sessionId/appId/keys/reason 齐备，verdict 回传调用方；
 *   - [hook-outcome] host-forward 段：hook 成功/失败/未注册三型 outcome
 *     落日志，失败重抛交由 llm 段（finishPipeline HOOK_OUTCOME）接力记录；
 *   - 集成：sessions 适配器 × 真实文件存储（临时目录）——C0 修复后的
 *     写 + 清链路经真实 funnel 落盘（criticality high 的持久化证明）。
 */

type Store = ReturnType<typeof import("@/lib/sessionStore").createSessionStore>;
type AnalyzeOpts = Parameters<
  typeof import("@ginkgolab/llm").createAnalyzeHandler
>[0];

const holder = vi.hoisted(() => {
  return {
    store: null as Store | null,
    dir: "",
    captured: null as AnalyzeOpts | null,
    resolveRuntimeServer: vi.fn(),
  };
});

vi.mock("@/lib/sessionStore", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const actual = await vi.importActual<
    typeof import("@/lib/sessionStore")
  >("@/lib/sessionStore");
  holder.dir = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-rt-"));
  holder.store = actual.createSessionStore({ dir: holder.dir });
  return { sessionStore: holder.store };
});

vi.mock("@ginkgolab/llm", () => ({
  buildGenericSummaryPrompt: () => "",
  createAnalyzeHandler: (opts: AnalyzeOpts) => {
    holder.captured = opts;
    return async () => new Response("ok");
  },
}));

vi.mock("@/lib/mcpStore", () => ({
  getMcpManager: () => ({}),
  loadMcpServers: async () => [],
}));

vi.mock("@/lib/apps/runtimeServers", () => ({
  resolveRuntimeServer: holder.resolveRuntimeServer,
}));

import { createTaskFinishForwarder } from "./analyzeRuntime";

async function createSession(): Promise<string> {
  const store = holder.store!;
  const verdict = (await store.create({ title: "rt" })) as {
    ok: boolean;
    record?: { id: string };
    errors?: string[];
  };
  if (!verdict.ok) throw new Error(`create 失败: ${verdict.errors?.join(";")}`);
  return verdict.record!.id;
}

let warnSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  holder.resolveRuntimeServer.mockReset();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  logSpy.mockRestore();
  if (holder.dir) fs.rmSync(holder.dir, { recursive: true, force: true });
});

// ---------- C0-B：sessions 适配器 verdict 透传 ----------

describe("sessions.updateContext：verdict 透传（C0-B）", () => {
  it("成功写入：回传 {ok:true}，不产生 [context-update] 告警", async () => {
    const id = await createSession();
    const result = await holder.captured!.sessions!.updateContext(id, {
      pendingPlan: { methodIds: ["m1"] },
    });
    expect(result).toEqual({ ok: true });
    expect(
      warnSpy.mock.calls.some((c: unknown[]) =>
        String(c[0]).includes("[context-update]")
      )
    ).toBe(false);
  });

  it("校验拒绝（400）：回传 {ok:false} + [context-update] 结构化告警（sessionId/appId/keys/reason）", async () => {
    const id = await createSession();
    const result = await holder.captured!.sessions!.updateContext(id, {
      pendingHumanInput: 42 as unknown as never,
    });
    expect(result).toMatchObject({ ok: false });
    expect((result as { reason?: string }).reason).toContain("400");

    const line = warnSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[context-update]"));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!.slice("[context-update] ".length)) as {
      sessionId: string;
      appId: string | null;
      keys: string[];
      ok: boolean;
      reason: string;
    };
    expect(payload.sessionId).toBe(id);
    expect(payload.appId).toBe("general"); // 失败路径回查会话记录补齐
    expect(payload.keys).toEqual(["pendingHumanInput"]);
    expect(payload.ok).toBe(false);
    expect(payload.reason).toContain("pendingHumanInput");
  });

  it("会话不存在（404）：verdict 失败可见，appId 回查为 null", async () => {
    const result = await holder.captured!.sessions!.updateContext(
      "sess_00000000",
      { resumable: null }
    );
    expect(result).toMatchObject({ ok: false });
    const line = warnSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[context-update]"));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!.slice("[context-update] ".length)) as {
      sessionId: string;
      appId: string | null;
      reason: string;
    };
    expect(payload.sessionId).toBe("sess_00000000");
    expect(payload.appId).toBeNull();
    expect(payload.reason).toContain("404");
  });

  it("集成：适配器 × 真实文件存储——pendingHumanInput 写 + null 清经真实 funnel 落盘", async () => {
    const id = await createSession();
    const patch = {
      id: "u-1",
      purpose: "question",
      instruction: "补充参数",
      askedAt: "2026-12-25T08:00:00.000Z",
    };
    const set = await holder.captured!.sessions!.updateContext(id, {
      pendingHumanInput: patch,
    });
    expect(set).toEqual({ ok: true });

    let record = (await holder.store!.get(id)) as {
      context?: Record<string, unknown>;
    };
    expect(record.context?.pendingHumanInput).toEqual(patch);
    // 【TASK-123 命名空间迁移改写——非静默】原断言锁定旧扁平落盘形态；v2 下
    // 宿主治理键落 context.host（消费面扁平投影语义不变，schemaVersion=2）。
    const rawSet = JSON.parse(
      fs.readFileSync(`${holder.dir}/${id}.json`, "utf-8")
    ) as {
      schemaVersion?: number;
      context?: { host?: Record<string, unknown> };
    };
    expect(rawSet.schemaVersion).toBe(2);
    expect(rawSet.context?.host?.pendingHumanInput).toEqual(patch);

    const clear = await holder.captured!.sessions!.updateContext(id, {
      pendingHumanInput: null,
    });
    expect(clear).toEqual({ ok: true });
    record = (await holder.store!.get(id)) as {
      context?: Record<string, unknown>;
    };
    expect(record.context?.pendingHumanInput).toBeNull();
  });
});

// ---------- hook outcome：宿主转发段三型 ----------

describe("onTaskFinish 转发段：[hook-outcome] outcome 遥测", () => {
  const baseEvent = {
    appId: "demo_app",
    sessionId: "sess_abc",
    mode: "build" as const,
    confirm: false,
    finalText: "done",
  };

  it("hook 成功：handled:true + ok:true 落 stdout 结构化 JSON，事件字段透传", async () => {
    const appHook = vi.fn<(event: unknown) => Promise<void>>(async () => {});
    holder.resolveRuntimeServer.mockReturnValue({ onTaskFinish: appHook });
    const forwarder = createTaskFinishForwarder();

    await forwarder({ ...baseEvent });

    expect(appHook).toHaveBeenCalledTimes(1);
    expect(appHook.mock.calls[0][0]).toMatchObject({
      appId: "demo_app",
      sessionId: "sess_abc",
      mode: "build",
      confirm: false,
      finalText: "done",
    });
    const line = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[hook-outcome]"));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!.slice("[hook-outcome] ".length)) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      hook: "onTaskFinish",
      stage: "host-forward",
      appId: "demo_app",
      sessionId: "sess_abc",
      ok: true,
      handled: true,
    });
    expect(typeof payload.durationMs).toBe("number");
  });

  it("hook 失败：ok:false + error 落 stderr 告警，且重抛（llm 段接力记录带 runId 的链路终态）", async () => {
    holder.resolveRuntimeServer.mockReturnValue({
      onTaskFinish: vi.fn(async () => {
        throw new Error("hook exploded");
      }),
    });
    const forwarder = createTaskFinishForwarder();

    await expect(forwarder({ ...baseEvent })).rejects.toThrow("hook exploded");

    const line = warnSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[hook-outcome]"));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!.slice("[hook-outcome] ".length)) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      hook: "onTaskFinish",
      stage: "host-forward",
      appId: "demo_app",
      ok: false,
      handled: true,
      error: "hook exploded",
    });
  });

  it("应用未注册 hook：handled:false 正常完成（配置事实留痕，不阻塞流）", async () => {
    holder.resolveRuntimeServer.mockReturnValue({});
    const forwarder = createTaskFinishForwarder();

    await expect(forwarder({ ...baseEvent })).resolves.toBeUndefined();

    const line = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[hook-outcome]"));
    expect(line).toBeDefined();
    const payload = JSON.parse(line!.slice("[hook-outcome] ".length)) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({ ok: true, handled: false });
  });

  it("resolveRuntimeServer 返回 undefined（应用未注册）：同 handled:false 路径", async () => {
    holder.resolveRuntimeServer.mockReturnValue(undefined);
    const forwarder = createTaskFinishForwarder();
    await expect(forwarder({ ...baseEvent })).resolves.toBeUndefined();
    const line = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .find((s: string) => s.includes("[hook-outcome]"));
    expect(line).toBeDefined();
    expect(
      JSON.parse(line!.slice("[hook-outcome] ".length))
    ).toMatchObject({ ok: true, handled: false });
  });
});

// ---------- 来源 C：resolveAuthoritativeTurn 接线（会话态合议，elevate-only） ----------

describe("resolveAuthoritativeTurn：会话态合议接线（来源 C）", () => {
  it("会话 planMode=false + 请求 plan → 返回 build，发 [mode-drift]（elevate）", async () => {
    const id = await createSession();
    const verdict = await holder.store!.update(id, { planMode: false });
    if (!verdict.ok) throw new Error(`planMode 写入失败: ${verdict.errors?.join(";")}`);
    const hook = holder.captured!.resolveAuthoritativeTurn!;
    const r = await hook({ sessionId: id, request: { mode: "plan", confirm: false } });
    expect(r).toEqual({ mode: "build", confirm: false });
    expect(
      warnSpy.mock.calls.some((c: unknown[]) => {
        const line = String(c[0]);
        if (!line.includes("[mode-drift]")) return false;
        const event = JSON.parse(line.slice("[mode-drift] ".length)) as {
          request?: string;
          direction?: string;
        };
        return event.request === "plan" && event.direction === "elevate";
      }),
    ).toBe(true);
  });

  it("会话 planMode=true + 请求 build → 返回 plan（llm 层 clamp 忽略降档）", async () => {
    const id = await createSession();
    const verdict = await holder.store!.update(id, { planMode: true });
    if (!verdict.ok) throw new Error(`planMode 写入失败: ${verdict.errors?.join(";")}`);
    const r = await holder.captured!.resolveAuthoritativeTurn!({
      sessionId: id,
      request: { mode: "build", confirm: false },
    });
    expect(r).toEqual({ mode: "plan", confirm: false });
  });

  it("会话无 planMode 字段 → undefined（无意见，按请求归一值）", async () => {
    const id = await createSession();
    const r = await holder.captured!.resolveAuthoritativeTurn!({
      sessionId: id,
      request: { mode: "plan", confirm: false },
    });
    expect(r).toBeUndefined();
  });

  it("会话不存在 → undefined（无意见）", async () => {
    const r = await holder.captured!.resolveAuthoritativeTurn!({
      sessionId: "no-such-session",
      request: { mode: "plan", confirm: false },
    });
    expect(r).toBeUndefined();
  });
});

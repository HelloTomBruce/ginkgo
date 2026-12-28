// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";

/**
 * TASK-123 · 应用通道 appId 隔离执法断言（O5 / DEC-1798185079292）。
 *
 * 通过 mock createAnalyzeHandler 捕获真实装配的 opts（与 hookOutcome 同法：
 * 驱动**真实接线**，非平行复刻）：
 *   - scopeAppSessionChannel：应用 patch 触碰宿主治理键 → 结构化拒绝
 *     （400 + reason，[context-update] funnel 遥测 channel=app-scoped）；
 *   - 应用键收窄落 context.apps[appId] 域（磁盘命名空间形态证据）；
 *   - getContext：宿主治理键不可见 + 跨 appId 隔离（会话归属 ≠ 通道应用）；
 *   - llm 原始通道不受包装影响（host 键照常写读）；
 *   - onTaskFinish 转发段：event.sessions 经同一收窄包装进应用 hook。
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

vi.mock("@/lib/sessionStore", async (importOriginal) => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const actual = await importOriginal<
    typeof import("@/lib/sessionStore")
  >();
  holder.dir = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-scoped-"));
  holder.store = actual.createSessionStore({ dir: holder.dir });
  // 保留真实键域词汇/纯函数（scopeAppSessionChannel 消费），仅换存储实例
  return { ...actual, sessionStore: holder.store };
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

import {
  createTaskFinishForwarder,
  scopeAppSessionChannel,
} from "./analyzeRuntime";

async function createSession(appId?: string): Promise<string> {
  const store = holder.store!;
  const verdict = (await store.create(
    appId ? { title: "scoped", appId } : { title: "scoped" }
  )) as { ok: boolean; record?: { id: string }; errors?: string[] };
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

function contextUpdateLines(): string[] {
  return warnSpy.mock.calls
    .map((c: unknown[]) => String(c[0]))
    .filter((s: string) => s.includes("[context-update]"));
}

describe("scopeAppSessionChannel：键域执法（DEC-1798185079292）", () => {
  it("应用 patch 写宿主治理键 → 结构化拒绝（400 + reason），funnel 落 channel=app-scoped", async () => {
    const id = await createSession("analytics");
    const scoped = scopeAppSessionChannel("analytics", holder.captured!.sessions!);
    const result = await scoped.updateContext(id, {
      // 应用冒充平台写治理锚点（T0.4 §2.2-1 缺口 payload）
      lastPromptTokens: 999999,
      pendingPlan: { methodIds: ["m1"] },
    } as never);
    expect(result).toMatchObject({ ok: false });
    expect((result as { reason?: string }).reason).toContain("400");
    expect((result as { reason?: string }).reason).toContain("lastPromptTokens");

    // funnel 单点：结构化遥测（channel/deniedKeys 域执法字段齐备）
    const lines = contextUpdateLines();
    expect(lines).toHaveLength(1);
    const payload = JSON.parse(lines[0].slice("[context-update] ".length)) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      sessionId: id,
      appId: "analytics",
      channel: "app-scoped",
      ok: false,
    });
    expect(payload.deniedKeys).toEqual(["lastPromptTokens"]);

    // 拒绝写零落盘（既无 host 键、应用键也未落——整 patch 被拒）
    const record = await holder.store!.get(id);
    expect(record?.context?.lastPromptTokens).toBeUndefined();
    expect(record?.context?.pendingPlan).toBeUndefined();
  });

  it("应用 patch 写应用键 → 收窄落 apps[appId] 域（磁盘命名空间证据）", async () => {
    const id = await createSession("analytics");
    const scoped = scopeAppSessionChannel("analytics", holder.captured!.sessions!);
    const result = await scoped.updateContext(id, {
      pendingPlan: { methodIds: ["m1", "m2"] },
      appCustomKey: { v: 1 },
    } as never);
    expect(result).toEqual({ ok: true });

    const raw = JSON.parse(
      fs.readFileSync(`${holder.dir}/${id}.json`, "utf-8")
    ) as {
      context?: { host?: Record<string, unknown>; apps?: Record<string, Record<string, unknown>> };
    };
    expect(raw.context?.apps?.analytics).toMatchObject({
      pendingPlan: { methodIds: ["m1", "m2"] },
      appCustomKey: { v: 1 },
    });
    expect(raw.context?.host).toBeUndefined();
    // 应用自有键经收窄通道透传存活（域内键集归应用自治）
    const record = await holder.store!.get(id);
    expect(record?.context?.appCustomKey).toMatchObject({ v: 1 });
  });

  it("应用通道 getContext：宿主治理键不可见，应用域键可见", async () => {
    const id = await createSession("analytics");
    // 宿主（llm 原始通道）写治理键 + 应用写编排键
    await holder.captured!.sessions!.updateContext(id, {
      lastPromptTokens: 42,
      summary: "宿主摘要",
    });
    const scoped = scopeAppSessionChannel("analytics", holder.captured!.sessions!);
    await scoped.updateContext(id, {
      pendingPlan: { methodIds: ["a1"] },
    } as never);

    const view = await scoped.getContext(id);
    expect(view).toMatchObject({ pendingPlan: { methodIds: ["a1"] } });
    expect(view).not.toHaveProperty("lastPromptTokens");
    expect(view).not.toHaveProperty("summary");

    // llm 原始通道投影不受包装影响（host + app 两域扁平合并，消费面零改动）
    const raw = await holder.captured!.sessions!.getContext(id);
    expect(raw).toMatchObject({
      lastPromptTokens: 42,
      summary: "宿主摘要",
      pendingPlan: { methodIds: ["a1"] },
    });
  });

  it("跨 appId 隔离：会话归属应用 ≠ 通道应用 → getContext 不可见（fail-closed）", async () => {
    // 会话归属 analytics；general 通道来读/写
    const id = await createSession("analytics");
    await holder.captured!.sessions!.updateContext(id, {
      pendingPlan: { methodIds: ["a1"] },
    });
    const generalScoped = scopeAppSessionChannel("general", holder.captured!.sessions!);

    const view = await generalScoped.getContext(id);
    expect(view).toBeUndefined();

    // general 的写落自己名下（apps.general），analytics 通道读不到
    const write = await generalScoped.updateContext(id, {
      generalOnly: true,
    } as never);
    expect(write).toEqual({ ok: true });
    const analyticsScoped = scopeAppSessionChannel(
      "analytics",
      holder.captured!.sessions!
    );
    const analyticsView = await analyticsScoped.getContext(id);
    expect(analyticsView).not.toHaveProperty("generalOnly");
    expect(analyticsView).toMatchObject({ pendingPlan: { methodIds: ["a1"] } });
  });
});

describe("onTaskFinish 转发段：event.sessions 经收窄包装进应用 hook", () => {
  const baseEvent = {
    appId: "demo_app",
    sessionId: "sess_abc",
    mode: "build" as const,
    confirm: false,
    finalText: "done",
  };

  it("hook 收到的 sessions 为 appId 隔离通道：host 键写被拒，应用键落自己域", async () => {
    const id = await createSession("demo_app");
    const received: unknown[] = [];
    const appHook = vi.fn(async (event: { sessions?: unknown }) => {
      received.push(event.sessions);
    });
    holder.resolveRuntimeServer.mockReturnValue({ onTaskFinish: appHook });
    const forwarder = createTaskFinishForwarder();

    await forwarder({
      ...baseEvent,
      sessionId: id,
      sessions: holder.captured!.sessions!,
    });

    expect(appHook).toHaveBeenCalledTimes(1);
    const scoped = received[0] as {
      updateContext: (id: string, patch: Record<string, unknown>) => Promise<{ ok: boolean; reason?: string }>;
    };
    // host 键 → 结构化拒绝
    const denied = await scoped.updateContext(id, { summary: "冒充宿主" });
    expect(denied.ok).toBe(false);
    expect(denied.reason).toContain("400");
    // 应用键 → 落 apps.demo_app 域
    const accepted = await scoped.updateContext(id, {
      pendingPlan: { methodIds: ["d1"] },
    });
    expect(accepted).toEqual({ ok: true });
    const raw = JSON.parse(
      fs.readFileSync(`${holder.dir}/${id}.json`, "utf-8")
    ) as { context?: { apps?: Record<string, Record<string, unknown>> } };
    expect(raw.context?.apps?.demo_app).toMatchObject({
      pendingPlan: { methodIds: ["d1"] },
    });
  });

  it("event.sessions 缺省（undefined）：转发不受影响（零破坏）", async () => {
    const appHook = vi.fn<(event: { sessions?: unknown }) => Promise<void>>(
      async () => {}
    );
    holder.resolveRuntimeServer.mockReturnValue({ onTaskFinish: appHook });
    const forwarder = createTaskFinishForwarder();
    await forwarder({ ...baseEvent });
    const event = appHook.mock.calls[0][0];
    expect(event.sessions).toBeUndefined();
  });
});

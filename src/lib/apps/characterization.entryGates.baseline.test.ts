// @vitest-environment node
/**
 * 入口 × 模式/权限基线锁（TASK-098/T0.3 设立 → **TASK-117/118 裁决翻转**）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ⚖️ 裁决注明（2026-12-25，RFC-2 F4.8/F6.4/F6.7；参照 SQL 基线改写先例）：
 *
 * 本文件三条用例原锁「Phase 0 现状」——① action ctx 无 mode（模式盲 RPC）；
 * ② catch-all 对 scope 声明无条件分发（scope 死预留）；③（本轮补）宿主管理面
 * 边界。TASK-117/118 按 RFC-2 有意翻转如下，本文件自此锁**新语义基线**：
 *
 * 1. action 网关（POST /api/apps/[appId]/action）构造的 dispatchAction ctx
 *    **必含服务端权威 mode**（normalizeTurn 单点归一，F6.7：请求原文永不透传）
 *    与 evaluator 解析结果 execution（F4.6 唯一透出口）；
 * 2. catch-all（/api/apps/[appId]/[...path])**读 handler 声明执法**（F4.8
 *    scope 活化）：policy 单点优先 → scope 糖映射 → 未声明；Plan 档未声明/
 *    不满足 plan-safe 四条件（F6.4）一律拒绝（fail-closed 无兼容期），
 *    拒绝带七值枚举 reason 并发 [plan-deny] 审计；
 * 3. 宿主管理面（workspace/datasources/install/toggle）**不受会话 Plan 约束**
 *    （F4.5/HC1）——执法消费面仅限应用域两入口，源码扫描锁定。
 *
 * Build 档未声明条目现状放行（strict 未声明剥离翻转归 TASK-116 统一切换），
 * 本文件同步锁定该过渡语义，116 翻转时随本基线一并改写。
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST as actionPOST } from "@/app/api/apps/[appId]/action/route";
import {
  GET as catchAllGET,
  POST as catchAllPOST,
} from "@/app/api/apps/[appId]/[...path]/route";
import { appRegistry } from "@/lib/apps/registry";
import {
  clearTrustAnnotations,
  recordTrustClass,
} from "@/lib/apps/trustClass";
import type { AppGrantsView } from "@/lib/apps/appGrants";
import type {
  AppActionContext,
  AppHttpRequest,
  AppPackageDefinition,
} from "@ginkgolab/app-sdk";
import fs from "node:fs/promises";
import path from "node:path";

const mockDispatchAction = vi.fn();

vi.mock("@/lib/apps/appGrants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/apps/appGrants")>();
  return {
    ...actual,
    // grants 权威面（F6.1）在测试中隔离：不读真实 apps-state，按用例注入视图
    readAppGrants: vi.fn(async (): Promise<AppGrantsView> => ({
      fullAccess: false,
      grantedPermissions: [],
    })),
  };
});

vi.mock("@/lib/apps/runtimeServers", () => ({
  resolveRuntimeServer: (appId: string) => {
    if (appId === "probe-app") {
      return {
        dispatchAction: mockDispatchAction,
        // F4.9 actionPolicies：探针应用显式声明两个动作（Plan-safe 只读 + mutating）
        actionPolicies: {
          probe_read: {
            policyVersion: 1,
            sideEffect: "read-only",
            modeScopes: ["plan", "build"],
          },
          probe_write: {
            policyVersion: 1,
            sideEffect: "mutating",
            modeScopes: ["build"],
          },
        },
      };
    }
    return {};
  },
}));

vi.mock("@/lib/sessionStore", () => ({
  sessionStore: {
    get: vi.fn(async (id: string) => {
      if (id === "sess-probe") {
        return { id: "sess-probe", appId: "probe-app" };
      }
      return null;
    }),
  },
}));

vi.mock("@/lib/workspaceResolver", () => ({
  resolveWorkspaceForSession: vi.fn(async () => ({
    sandboxDir: "/tmp/t03-baseline-sandbox",
  })),
}));

const PROBE_APP: AppPackageDefinition = {
  manifest: {
    id: "probe-app",
    name: "ctx probe",
    description: "action ctx 基线探针",
    icon: "Box",
    version: "0.0.0",
    // 刻意不声明 permissions：探针动作均不要求权限（requiredPermissions 缺省）
  },
  client: { welcomeMessage: "probe", presetQueries: [] },
  server: {},
};

function postAction(body: Record<string, unknown>) {
  return actionPOST(
    new Request("http://localhost:3006/api/apps/probe-app/action", {
      method: "POST",
      body: JSON.stringify({ sessionId: "sess-probe", ...body }),
    }),
    { params: Promise.resolve({ appId: "probe-app" }) }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clearTrustAnnotations();
});

afterEach(() => {
  appRegistry.unregister("probe-app");
  appRegistry.unregister("scope-stub");
  clearTrustAnnotations();
});

// ═══════════════ 基线 1：action ctx 含服务端权威 mode（F6.7/F4.6） ═══════════════

describe("基线（TASK-117 翻转）：action 网关 ctx 服务端权威 mode + execution", () => {
  it("缺省请求 → ctx.mode = build；ctx.execution 为 evaluator 解析结果", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });
    mockDispatchAction.mockResolvedValue({ done: true });

    const res = await postAction({ action: "probe_read", payload: { x: 1 } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ done: true });
    expect(mockDispatchAction).toHaveBeenCalledTimes(1);

    const ctx = mockDispatchAction.mock.calls[0][2] as AppActionContext;
    // 新基线：ctx 必含服务端权威 mode（缺省请求归一为 build）+ execution
    expect(ctx.mode).toBe("build");
    expect(ctx.execution).toMatchObject({
      allowed: true,
      mode: "build",
      trustClass: "third-party", // 未标注 id fail-closed 兜底为 third-party（F4.5）
      grants: [],
    });
    // 形状控制：可信工作区与身份字段在位
    expect(ctx).toMatchObject({
      appId: "probe-app",
      sessionId: "sess-probe",
      workspaceDir: "/tmp/t03-baseline-sandbox",
    });
  });

  it("请求 mode=plan 且动作 plan-safe → ctx.mode = plan，分发放行", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });
    mockDispatchAction.mockResolvedValue({ done: true });

    const res = await postAction({ action: "probe_read", mode: "plan" });

    expect(res.status).toBe(200);
    const ctx = mockDispatchAction.mock.calls[0][2] as AppActionContext;
    expect(ctx.mode).toBe("plan");
    expect(ctx.execution).toMatchObject({ allowed: true, mode: "plan" });
  });

  it("请求 mode=direct（旧词汇）→ 归一为 build，原文永不透传", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });
    mockDispatchAction.mockResolvedValue({ done: true });

    const res = await postAction({ action: "probe_read", mode: "direct" });

    expect(res.status).toBe(200);
    const ctx = mockDispatchAction.mock.calls[0][2] as AppActionContext;
    // F6.7：归一点外的词汇（direct/execute）在 ctx 层不存在
    expect(ctx.mode).toBe("build");
  });

  it("Plan 档下 mutating 动作 → 403 结构化拒绝（mode-not-allowed + Build 引导）+ [plan-deny] 审计", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await postAction({ action: "probe_write", mode: "plan" });

      expect(res.status).toBe(403);
      const body = (await res.json()) as {
        error: string;
        rejection: { reason: string; mode: string };
      };
      // 七值枚举 reason + Build 引导文案（F4.2/F6.4 P3）
      expect(body.rejection.reason).toBe("mode-not-allowed");
      expect(body.rejection.mode).toBe("plan");
      expect(body.error).toContain("Build");
      // 未分发（fail-closed：拒绝即不到达应用）
      expect(mockDispatchAction).not.toHaveBeenCalled();
      // Gate 3：拒绝发结构化审计（[plan-deny] 前缀 + JSON 单行可机读）
      const denyLine = warnSpy.mock.calls
        .map((args: unknown[]) => String(args[0]))
        .find((line: string) => line.startsWith("[plan-deny]"));
      expect(denyLine).toBeDefined();
      const event = JSON.parse(denyLine!.replace("[plan-deny] ", "")) as Record<string, unknown>;
      expect(event).toMatchObject({
        appId: "probe-app",
        face: "action",
        target: "probe_write",
        mode: "plan",
        reason: "mode-not-allowed",
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("Plan 档下未声明 policy 的 action → 403 policy-missing（fail-closed）", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });

    const res = await postAction({ action: "undeclared_action", mode: "plan" });

    expect(res.status).toBe(403);
    const body = (await res.json()) as { rejection: { reason: string } };
    expect(body.rejection.reason).toBe("policy-missing");
    expect(mockDispatchAction).not.toHaveBeenCalled();
  });

  it("Build 档（缺省）下 mutating 动作按声明放行（modeScopes∋build）", async () => {
    appRegistry.register(PROBE_APP, { enabled: true });
    mockDispatchAction.mockResolvedValue({ done: true });

    const res = await postAction({ action: "probe_write" });

    expect(res.status).toBe(200);
    expect(mockDispatchAction).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════ 基线 2：catch-all scope 活化生效（F4.8/F6.4） ═══════════════

describe("基线（TASK-118 翻转）：catch-all 按声明执法", () => {
  const seen: AppHttpRequest[] = [];
  let warnSpy: ReturnType<typeof vi.spyOn>;

  const SCOPE_STUB: AppPackageDefinition = {
    manifest: {
      id: "scope-stub",
      name: "scope stub",
      description: "scope 活化基线",
      icon: "Box",
      version: "0.0.0",
    },
    client: { welcomeMessage: "hi", presetQueries: [] },
    server: {
      httpHandlers: [
        {
          method: "GET",
          pattern: "plan-only",
          scope: "plan", // 糖映射 {modeScopes:["plan"], sideEffect:"read-only"}
          handler: (req) => {
            seen.push(req);
            return Response.json({ dispatched: "plan-only" });
          },
        },
        {
          method: "POST",
          pattern: "exec-only",
          scope: "execute", // 糖映射 {modeScopes:["build"]}
          handler: (req) => {
            seen.push(req);
            return Response.json({ dispatched: "exec-only" });
          },
        },
        {
          method: "GET",
          pattern: "direct-only",
          scope: "direct", // 无糖映射 = 未声明（不构成 Plan 旁路）
          handler: (req) => {
            seen.push(req);
            return Response.json({ dispatched: "direct-only" });
          },
        },
        {
          method: "GET",
          pattern: "bare",
          handler: (req) => {
            seen.push(req);
            return Response.json({ dispatched: "bare" });
          },
        },
        {
          method: "POST",
          pattern: "declared-mutating",
          policy: {
            policyVersion: 1,
            sideEffect: "mutating",
            // modeScopes 含 plan：隔离 P3（sideEffect 不是 plan-safe）路径——
            // 若只声明 ["build"] 会先命中 P2
            modeScopes: ["plan", "build"],
          },
          handler: (req) => {
            seen.push(req);
            return Response.json({ dispatched: "declared-mutating" });
          },
        },
      ],
    },
  };

  function call(
    method: string,
    route: string[],
    query = ""
  ): Promise<Response> {
    const handler = method === "GET" ? catchAllGET : catchAllPOST;
    return handler(
      new Request(
        `http://localhost:3006/api/apps/scope-stub/${route.join("/")}${query}`,
        { method }
      ),
      { params: Promise.resolve({ appId: "scope-stub", path: route }) }
    );
  }

  beforeEach(() => {
    appRegistry.register(SCOPE_STUB, { enabled: true });
    seen.length = 0;
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("scope:'plan' handler——Plan 请求放行（糖映射 plan-safe），Build 请求 mode-not-allowed", async () => {
    const planRes = await call("GET", ["plan-only"], "?mode=plan");
    expect(planRes.status).toBe(200);
    expect(await planRes.json()).toEqual({ dispatched: "plan-only" });

    const buildRes = await call("GET", ["plan-only"]);
    expect(buildRes.status).toBe(403);
    const body = (await buildRes.json()) as { rejection: { reason: string } };
    expect(body.rejection.reason).toBe("mode-not-allowed");
    expect(seen).toHaveLength(1); // build 拒绝未分发
  });

  it("scope:'execute' handler——Build（缺省）放行，Plan 请求 mode-not-allowed", async () => {
    const buildRes = await call("POST", ["exec-only"]);
    expect(buildRes.status).toBe(200);
    expect(await buildRes.json()).toEqual({ dispatched: "exec-only" });

    const planRes = await call("POST", ["exec-only"], "?mode=plan");
    expect(planRes.status).toBe(403);
    const body = (await planRes.json()) as { rejection: { reason: string } };
    expect(body.rejection.reason).toBe("mode-not-allowed");
  });

  it("scope:'direct'——Plan 请求拒绝（无糖映射不构成旁路），Build 请求放行", async () => {
    const planRes = await call("GET", ["direct-only"], "?mode=plan");
    expect(planRes.status).toBe(403);
    const planBody = (await planRes.json()) as { rejection: { reason: string } };
    expect(planBody.rejection.reason).toBe("policy-missing");

    const buildRes = await call("GET", ["direct-only"]);
    expect(buildRes.status).toBe(200);
    expect(await buildRes.json()).toEqual({ dispatched: "direct-only" });
  });

  it("未声明 handler——Plan 请求 policy-missing 拒（fail-closed），Build 请求现状放行", async () => {
    const planRes = await call("GET", ["bare"], "?mode=plan");
    expect(planRes.status).toBe(403);
    const planBody = (await planRes.json()) as { rejection: { reason: string } };
    expect(planBody.rejection.reason).toBe("policy-missing");

    const buildRes = await call("GET", ["bare"]);
    expect(buildRes.status).toBe(200);
    expect(await buildRes.json()).toEqual({ dispatched: "bare" });
  });

  it("显式 policy mutating——Plan 请求 mode-not-allowed 拒（P3）+ [plan-deny] 审计", async () => {
    const planRes = await call("POST", ["declared-mutating"], "?mode=plan");
    expect(planRes.status).toBe(403);
    const body = (await planRes.json()) as {
      error: string;
      rejection: { reason: string; detail: string; mode: string };
    };
    expect(body.rejection.reason).toBe("mode-not-allowed");
    expect(body.rejection.detail).toContain("P3");
    expect(body.error).toContain("Build");

    // Gate 3 审计：face=http + target=METHOD /pattern
    const denyLine = warnSpy.mock.calls
      .map((args: unknown[]) => String(args[0]))
      .find((line: string) => line.startsWith("[plan-deny]"));
    expect(denyLine).toBeDefined();
    const event = JSON.parse(denyLine!.replace("[plan-deny] ", "")) as Record<string, unknown>;
    expect(event).toMatchObject({
      appId: "scope-stub",
      face: "http",
      target: "POST /declared-mutating",
      mode: "plan",
      reason: "mode-not-allowed",
    });
    expect(seen).toHaveLength(0);
  });

  it("handler 载荷保持 { raw, params }——mode 上下文只在门禁层，原文不透传", async () => {
    await call("GET", ["plan-only"], "?mode=plan");
    expect(seen).toHaveLength(1);
    expect(Object.keys(seen[0]).sort()).toEqual(["params", "raw"]);
  });
});

// ═══════════════ 基线 3：宿主管理面边界（F4.5/HC1，不受会话 Plan 约束） ═══════════════

describe("基线（TASK-118 翻转）：宿主管理面不受会话 Plan 约束", () => {
  const SRC_API = path.resolve(__dirname, "../../app/api");

  async function readIfExists(file: string): Promise<string> {
    try {
      return await fs.readFile(file, "utf-8");
    } catch {
      return "";
    }
  }

  async function collectFiles(dir: string): Promise<string[]> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const files: string[] = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...(await collectFiles(full)));
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
    return files;
  }

  it("执行策略 evaluator 的消费面 = 应用域两入口（action 网关 + catch-all）", async () => {
    // 源码扫描：import 指示符（executionGate"）的宿主消费点只允许两个应用域
    // 路由——/api/analyze 等编排面与全部管理面路由不得私接执法
    const srcRoot = path.resolve(__dirname, "../..");
    const all = await collectFiles(srcRoot);
    const consumers: string[] = [];
    for (const file of all) {
      const text = await fs.readFile(file, "utf-8");
      if (text.includes('executionGate"') && !file.includes(".test.")) {
        consumers.push(path.relative(srcRoot, file));
      }
    }
    expect(consumers.sort()).toEqual([
      "app/api/apps/[appId]/[...path]/route.ts",
      "app/api/apps/[appId]/action/route.ts",
    ]);
  });

  it("四个管理面路由（workspace/datasources/install/toggle）不引用执行策略门禁", async () => {
    const managementFiles = [
      path.join(SRC_API, "workspace/route.ts"),
      path.join(SRC_API, "workspace/pick-folder/route.ts"),
      path.join(SRC_API, "apps/install/route.ts"),
      path.join(SRC_API, "apps/[appId]/toggle/route.ts"),
    ];
    const datasourceFiles = await collectFiles(path.join(SRC_API, "datasources"));
    const sources: Array<{ file: string; text: string }> = [];
    for (const file of [...managementFiles, ...datasourceFiles]) {
      const text = await readIfExists(file);
      if (text) sources.push({ file, text });
    }
    expect(sources.length).toBeGreaterThan(0);

    const forbidden = [
      "executionGate",
      "normalizeTurn",
      "x-ginkgo-mode",
      "[plan-deny]",
      "plan-deny",
    ];
    for (const { file, text } of sources) {
      for (const token of forbidden) {
        expect(
          text.includes(token),
          `管理面路由不得引用会话 Plan 执法词汇「${token}」: ${file}`
        ).toBe(false);
      }
    }
  });

  it("豁免通道 Plan 门槛一致执法：platform-seed 未声明条目同样 mode-not-allowed（F6.8）", async () => {
    // trust 豁免「剥离」不豁免「Plan 门槛」——种子通道未声明条目 Plan 档拒绝，
    // 理由码为 mode-not-allowed（非 policy-missing，RFC-2 §4.5）
    appRegistry.unregister("scope-stub");
    appRegistry.register(
      {
        manifest: {
          id: "scope-stub",
          name: "scope stub",
          description: "trust/plan 分工基线",
          icon: "Box",
          version: "0.0.0",
        },
        client: { welcomeMessage: "hi", presetQueries: [] },
        server: {
          httpHandlers: [
            {
              method: "GET",
              pattern: "bare",
              handler: () => Response.json({ dispatched: "bare" }),
            },
          ],
        },
      },
      { enabled: true }
    );
    recordTrustClass("scope-stub", "platform-seed");

    const res = await catchAllGET(
      new Request("http://localhost:3006/api/apps/scope-stub/bare?mode=plan", {
        method: "GET",
      }),
      { params: Promise.resolve({ appId: "scope-stub", path: ["bare"] }) }
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as { rejection: { reason: string } };
    expect(body.rejection.reason).toBe("mode-not-allowed");
    // Build 档：trust 豁免剥离 → 未声明放行（第 5 级豁免）
    const buildRes = await catchAllGET(
      new Request("http://localhost:3006/api/apps/scope-stub/bare", { method: "GET" }),
      { params: Promise.resolve({ appId: "scope-stub", path: ["bare"] }) }
    );
    expect(buildRes.status).toBe(200);
  });
});

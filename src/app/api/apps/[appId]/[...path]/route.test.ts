// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET, POST, PUT, PATCH, DELETE } from "./route";
import { appRegistry } from "@/lib/apps/registry";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * 宿主 catch-all 挂载守卫（Phase 5）：门禁三重（已注册/已启用/路由匹配）
 * + params 注入。应用 REST 面的协议断言由应用包内测试覆盖（httpRoutes.test）。
 */

vi.mock("@/lib/datasources", () => ({ datasources: {} }));

const STUB_APP: AppPackageDefinition = {
  manifest: { id: "rest-stub", name: "REST stub", description: "catch-all 测试", icon: "Box", version: "0.0.0" },
  client: { welcomeMessage: "hi", presetQueries: [] },
  server: {
    httpHandlers: [
      {
        method: "GET",
        pattern: "things",
        handler: () => Response.json({ things: [] }),
      },
      {
        method: "POST",
        pattern: "things/:id/activate",
        handler: async (req) => Response.json({ activated: req.params.id }),
      },
      { method: "PUT", pattern: "things/:id", handler: async () => Response.json({ put: true }) },
      { method: "PATCH", pattern: "things/:id", handler: async () => Response.json({ patched: true }) },
      { method: "DELETE", pattern: "things/:id", handler: async () => Response.json({ deleted: true }) },
      {
        // 原样回显 param：用于区分「单次解码」与「二次解码」
        method: "GET",
        pattern: "echo/:value",
        handler: async (req) => Response.json({ value: req.params.value }),
      },
    ],
  },
};

beforeEach(() => {
  appRegistry.register(STUB_APP, { enabled: true });
});

afterEach(() => {
  appRegistry.unregister("rest-stub");
  vi.clearAllMocks();
});

const HANDLERS: Record<string, typeof GET> = { GET, POST, PUT, PATCH, DELETE };

/**
 * 直接以「Next 已解码后的 path 段」调用路由处理器——与真实运行时同形
 * （Next 的 route matcher 对 catch-all 段逐段 decodeURIComponent）。
 */
function call(method: string, appId: string, path: string[]) {
  const handler = HANDLERS[method];
  if (!handler) throw new Error(`路由未导出 ${method}（catch-all 必须覆盖五个方法）`);
  return handler(
    new Request(`http://localhost:3006/api/apps/${appId}/${path.join("/")}`, { method }),
    { params: Promise.resolve({ appId, path }) }
  );
}

describe("/api/apps/[appId]/[...path] catch-all 挂载（Phase 5）", () => {
  it("已注册 + 已启用 + 路由匹配 → 分发 handler", async () => {
    const res = await call("GET", "rest-stub", ["things"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ things: [] });
  });

  it(":param 段原样注入（Next 已解码，不得二次解码）", async () => {
    // 运行时交来的已是解码值：`%2F` 已还原为 `/`
    const res = await call("POST", "rest-stub", ["things", "a/b", "activate"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ activated: "a/b" });
  });

  it("含字面量 % 的段不再抛 URIError（二次解码回归防线）", async () => {
    // 二次解码会把 "50%" 再解一次 → URIError → 500；单次解码应原样透传
    const res = await call("GET", "rest-stub", ["echo", "50%"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ value: "50%" });
  });

  it("五个方法导出都指向同一处理器（漏一个 = 405 静默回归）", async () => {
    expect(
      await call("PUT", "rest-stub", ["things", "x"]).then((r) => r.json())
    ).toEqual({ put: true });
    expect(
      await call("PATCH", "rest-stub", ["things", "x"]).then((r) => r.json())
    ).toEqual({ patched: true });
    expect(
      await call("DELETE", "rest-stub", ["things", "x"]).then((r) => r.json())
    ).toEqual({ deleted: true });
  });

  it("未注册应用 → 404", async () => {
    const res = await call("GET", "ghost", ["things"]);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("not found");
  });

  it("已停用应用 → 403", async () => {
    appRegistry.setEnabled("rest-stub", false);
    const res = await call("GET", "rest-stub", ["things"]);
    expect(res.status).toBe(403);
  });

  it("未声明 httpHandlers → 404", async () => {
    appRegistry.register({
      ...STUB_APP,
      manifest: { ...STUB_APP.manifest, id: "no-rest" },
      server: {},
    });
    const res = await call("GET", "no-rest", ["anything"]);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("未声明 HTTP 路由面");
    appRegistry.unregister("no-rest");
  });

  it("method/pattern 不匹配 → 404", async () => {
    const res = await call("GET", "rest-stub", ["things", "extra"]);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("不支持的路由");
  });
});

// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
// connection()（动态守卫）依赖 Next 请求作用域——单测直调 handler 时不存在，
// mock 为空实现（与 apps/route.test 同款先例）
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
import { GET, resetClientEntryCacheForTesting } from "./route";
import { beforeEach } from "vitest";
import { appRegistry } from "@/lib/apps/registry";
import type { AppPackageDefinition } from "@ginkgolab/app-sdk";

/**
 * 桩：在 plugins 目录下造一个含客户端入口的应用包（隔离临时 GINKGO_HOME）。
 */
let home: string;
let previousHome: string | undefined;

function routeCtx(appId: string) {
  return { params: Promise.resolve({ appId }) };
}

describe("GET /api/apps/[appId]/client-entry 客户端入口下发", () => {
  // 进程内钉住缓存（重启生效语义）按用例清空——模拟每个用例新进程
  beforeEach(() => resetClientEntryCacheForTesting());

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-client-entry-"));
    previousHome = process.env.GINKGO_HOME;
    process.env.GINKGO_HOME = home;

    const pkgRoot = path.join(home, "plugins", "apps", "_demo_app-entry", "node_modules", "@demo", "app-entry");
    await fs.mkdir(path.join(pkgRoot, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(pkgRoot, "dist", "client-runtime.global.js"),
      'var __GINKGO_PLUGIN__ = { WorkspaceComponent: function(){} };',
      "utf-8"
    );
    await fs.writeFile(
      path.join(pkgRoot, "package.json"),
      JSON.stringify({ name: "@demo/app-entry", version: "0.0.0" }),
      "utf-8"
    );
  });

  afterAll(async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    if (previousHome === undefined) delete process.env.GINKGO_HOME;
    else process.env.GINKGO_HOME = previousHome;
    await fs.rm(home, { recursive: true, force: true });
  });

  const registerApp = (overrides: Partial<AppPackageDefinition["manifest"]> = {}) => {
    appRegistry.register({
      manifest: {
        id: "entry-demo",
        name: "入口演示",
        description: "test",
        icon: "Bot",
        package: "@demo/app-entry",
        clientEntry: "dist/client-runtime.global.js",
        ...overrides,
      },
      client: { welcomeMessage: "hi", presetQueries: [] },
      server: {},
    } as AppPackageDefinition);
  };

  it("已注册且启用 → 下发 JS 产物", async () => {
    registerApp();
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/javascript");
    // 强校验器 + no-cache：升级后立刻生效（ETag 变），同时省掉每次全量重下
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    const etag = res.headers.get("ETag");
    expect(etag).toMatch(/^W\/"/);
    expect(await res.text()).toContain("__GINKGO_PLUGIN__");

    // 带 If-None-Match 复核 → 304（不进 body）
    const revalidate = await GET(
      new Request("http://x", { headers: { "if-none-match": String(etag) } }),
      routeCtx("entry-demo")
    );
    expect(revalidate.status).toBe(304);
  });

  it("未注册应用 → 404", async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(404);
  });

  it("已停用应用 → 403（停用后不得再下发任意脚本）", async () => {
    registerApp();
    appRegistry.setEnabled("entry-demo", false);
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(403);
    appRegistry.setEnabled("entry-demo", true);
  });

  it("未声明 clientEntry → 404", async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    registerApp({ clientEntry: undefined });
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(404);
  });

  it("路径穿越（../../ 越出包目录）→ 400", async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    registerApp({ clientEntry: "../../../outside.js" });
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("越出应用包目录");
  });

  it("入口文件不存在 → 404", async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    registerApp({ clientEntry: "dist/missing.js" });
    const res = await GET(new Request("http://x"), routeCtx("entry-demo"));
    expect(res.status).toBe(404);
  });

  it("进程内钉住：盘上文件变化后仍服务首读内容（重启生效语义）", async () => {
    if (appRegistry.has("entry-demo")) appRegistry.unregister("entry-demo");
    registerApp();
    const req = new Request("http://localhost/api/apps/entry-demo/client-entry");
    const res1 = await GET(req, { params: Promise.resolve({ appId: "entry-demo" }) });
    expect(res1.status).toBe(200);
    const body1 = await res1.text();

    // 模拟更新 commit 后未重启：盘上文件被换入新内容
    const distFile = path.join(
      home, "plugins", "apps", "_demo_app-entry", "node_modules", "@demo", "app-entry", "dist", "client-runtime.global.js"
    );
    await fs.writeFile(distFile, "var NEW = 'replaced-on-disk';", "utf-8");

    // 钉住：仍服务首读旧版（重启前混合窗口归零）
    const res2 = await GET(req, { params: Promise.resolve({ appId: "entry-demo" }) });
    expect(res2.status).toBe(200);
    expect(await res2.text()).toBe(body1);
    expect(body1).not.toContain("replaced-on-disk");
  });
});

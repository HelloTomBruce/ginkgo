// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextResponse } from "next/server";
import { POST } from "./route";
import { AppPackageManager } from "@/lib/apps/packageManager";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";
import { resetAppsBootstrapForTesting } from "@/lib/apps/bootstrap";
import type { UpdateResult } from "@/lib/apps/appUpdater";

/**
 * 更新路由薄壳回归：三重闸门（共享 appInstallGate）→ 委托 updatePackage →
 * 状态码映射。领域逻辑归 updateFlow.test，此处只测壳。
 */

const mkResponse = (over: Partial<UpdateResult> & { success: boolean }) =>
  ({ message: "msg", appId: "demo_app", ...over }) as UpdateResult;

describe("POST /api/apps/[appId]/update 路由薄壳", () => {
  const originalEnv = process.env;
  let updateSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.GINKGO_HOME = "/tmp/ginkgo-update-route-test";
    resetStorageRootCacheForTesting();
    resetAppsBootstrapForTesting();
    // 默认开启安装/更新能力（闸门专项用例单独关）
    process.env.GINKGO_ALLOW_APP_INSTALL = "1";
    delete process.env.GINKGO_APP_INSTALL_TOKEN;
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  const call = async (body: Record<string, unknown>, appId = "demo_app") => {
    const req = new Request(`http://localhost/api/apps/${appId}/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return POST(req, { params: Promise.resolve({ appId }) });
  };

  it("能力开关关闭 → 403（共享闸门默认拒绝）", async () => {
    process.env.GINKGO_ALLOW_APP_INSTALL = "0";
    updateSpy = vi.spyOn(AppPackageManager, "updatePackage").mockResolvedValue(
      mkResponse({ success: true })
    );
    const res = await call({});
    expect(res.status).toBe(403);
    const data = (await res.json()) as { error?: string };
    expect(data.error).toContain("GINKGO_ALLOW_APP_INSTALL");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("令牌不匹配 → 401", async () => {
    process.env.GINKGO_APP_INSTALL_TOKEN = "secret";
    const req = new Request("http://localhost/api/apps/demo_app/update", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ginkgo-install-token": "wrong" },
      body: JSON.stringify({}),
    });
    const res = await POST(req, { params: Promise.resolve({ appId: "demo_app" }) });
    expect(res.status).toBe(401);
  });

  it("成功 → 200 透传（含 pendingRestart）", async () => {
    updateSpy = vi
      .spyOn(AppPackageManager, "updatePackage")
      .mockResolvedValue(
        mkResponse({
          success: true,
          fromVersion: "1.0.0",
          toVersion: "1.1.0",
          pendingRestart: true,
        })
      );
    const res = await call({ packageSpec: "/tmp/x.tgz" });
    expect(res.status).toBe(200);
    const data = (await res.json()) as UpdateResult;
    expect(data.pendingRestart).toBe(true);
    expect(AppPackageManager.updatePackage).toHaveBeenCalledWith("demo_app", {
      packageSpec: "/tmp/x.tgz",
    });
  });

  it.each([
    ["not_found", 404],
    ["seeded_rejected", 400],
    ["spec_required", 400],
    ["already_current", 409],
    ["incompatible_app", 409],
    ["permissions_required", 409],
    ["full_access_required", 409],
    ["install_failed", 500],
  ])("失败码 %s → 状态码 %i", async (code, expectedStatus) => {
    vi.spyOn(AppPackageManager, "updatePackage").mockResolvedValue(
      mkResponse({ success: false, code: code as UpdateResult["code"] })
    );
    const res = await call({});
    expect(res.status).toBe(expectedStatus);
  });

  it("permissions_required → 409 携带 delta 清单与确认提示", async () => {
    vi.spyOn(AppPackageManager, "updatePackage").mockResolvedValue(
      mkResponse({
        success: false,
        code: "permissions_required",
        requiredPermissions: ["datasources.read"],
      } as UpdateResult)
    );
    const res = await call({});
    const data = (await res.json()) as {
      requiredPermissions?: string[];
      hint?: string;
    };
    expect(res.status).toBe(409);
    expect(data.requiredPermissions).toEqual(["datasources.read"]);
    expect(data.hint).toContain("acknowledgedPermissions");
  });

  it(" NextResponse 类型防混淆：闸门拒绝返回的是 Response 实例", async () => {
    process.env.GINKGO_ALLOW_APP_INSTALL = "0";
    const res = await call({});
    expect(res).toBeInstanceOf(NextResponse);
  });
});

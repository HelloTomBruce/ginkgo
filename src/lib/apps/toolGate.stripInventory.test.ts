// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppPermission } from "@ginkgolab/app-sdk";
import { filterToolsByPermission } from "@ginkgolab/app-sdk";
import {
  clearTrustAnnotations,
  getTrustExemption,
  recordTrustClass,
} from "./trustClass";

/**
 * 剥离面清单守卫（TASK-116 交付 7）：`tasks/phase0/T0.5-default-deny-strip-inventory.json`
 * 的 `expectedUnderEmptyGrants` 作为断言样本——strict 切换后逐应用复核：
 *   - general（platform-seed）appliesTo=false：trust 豁免 ⇒ 空 grants 下工具全保留；
 *   - video（已声明）：appliesTo=true 但「已声明不剥离」——grants=声明集时
 *     16 键映射全量放行；grants=[]（握手未确认）时 16 键全剥；
 *   - analytics/design/ppt（未声明 third-party）：空 grants ⇒ 全剥（toolsMounted=[]）。
 *
 * 数据即断言：清单条目漂移（增删应用/改 toolPermissions）会让本守卫红灯，
 * 强制同步复核——清单不是装饰文档，是 G1 的机械对照基准。
 */

interface InventoryApp {
  appId: string;
  sourceChannel: string;
  manifestPermissions: string[] | null;
  toolPermissions: Record<string, string> | null;
  expectedUnderEmptyGrants: {
    appliesTo: boolean;
    toolsMounted: string[];
  };
}

const inventoryFile = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../tasks/phase0/T0.5-default-deny-strip-inventory.json"
);

const inventory = JSON.parse(
  fs.readFileSync(inventoryFile, "utf-8")
) as { apps: InventoryApp[] };

const FOUNTAIN_TOOLS = {
  read_file: {}, list_dir: {}, write_file: {}, edit_file: {},
  run_command: {}, checkpoint: {},
} as Record<string, unknown>;

describe("T0.5 剥离面清单 × strict default-deny 对照", () => {
  afterEach(() => clearTrustAnnotations());

  it("清单可读且含七个入口条目（清单漂移即红灯）", () => {
    expect(inventory.apps).toHaveLength(7);
  });

  it("general（platform-seed）：appliesTo=false ⇒ trust 豁免下空 grants 不剥离", () => {
    const general = inventory.apps.find((a) => a.appId === "general");
    expect(general?.expectedUnderEmptyGrants.appliesTo).toBe(false);
    expect(general?.manifestPermissions).toBeNull();

    // 豁免判定走 trust 标注（F4.5：豁免依据是通道身份，不是 permissions 缺省）
    recordTrustClass("general", "platform-seed");
    const { exemptFromPolicyStripping } = getTrustExemption("general");
    expect(exemptFromPolicyStripping).toBe(true);
    // 未标注对照：同一 id 若失去标注 → fail-closed third-party（豁免不可冒充）
    clearTrustAnnotations();
    expect(getTrustExemption("general").exemptFromPolicyStripping).toBe(false);
  });

  it("video（已声明）：grants=声明集 ⇒ 映射工具全量放行（已声明不剥离）", () => {
    const video = inventory.apps.find(
      (a) => a.appId === "video" && a.toolPermissions
    );
    expect(video?.manifestPermissions).not.toBeNull();
    const declared = video!.manifestPermissions as string[];
    const toolPermissions = video!.toolPermissions as Record<string, AppPermission>;

    const { tools: kept, stripped } = filterToolsByPermission({
      appId: "video",
      grants: { fullAccess: false, grantedPermissions: declared },
      toolPermissions,
      tools: Object.fromEntries(
        Object.keys(toolPermissions).map((name) => [name, {}])
      ),
    });
    // 16 键全映射且全部被声明集覆盖 → 全量放行（清单 toolsMountedNote：
    // 「用户确认全部 4 项权限时 16 键工具全量放行」）
    expect(Object.keys(kept)).toHaveLength(Object.keys(toolPermissions).length);
    expect(stripped).toEqual({});
  });

  it("video（已声明）：grants=[]（握手未确认）⇒ 16 键全剥（清单 appliesTo=true）", () => {
    const video = inventory.apps.find(
      (a) => a.appId === "video" && a.toolPermissions
    );
    expect(video?.expectedUnderEmptyGrants.appliesTo).toBe(true);
    const toolPermissions = video!.toolPermissions as Record<string, AppPermission>;
    const { tools: kept } = filterToolsByPermission({
      appId: "video",
      grants: { fullAccess: false, grantedPermissions: [] },
      toolPermissions,
      tools: Object.fromEntries(
        Object.keys(toolPermissions).map((name) => [name, {}])
      ),
    });
    expect(kept).toEqual({});
  });

  it.each(["analytics", "design", "ppt"] as const)(
    "%s（未声明 third-party）：空 grants ⇒ 全剥（toolsMounted=[]）",
    (appId) => {
      const app = inventory.apps.find((a) => a.appId === appId);
      expect(app?.manifestPermissions).toBeNull();
      expect(app?.expectedUnderEmptyGrants).toMatchObject({
        appliesTo: true,
        toolsMounted: [],
      });
      // 未声明 + 无映射 + 空 grants → 沙箱原子工具全剥（D1 fail-closed）
      const { tools: kept, stripped } = filterToolsByPermission({
        appId,
        grants: { fullAccess: false, grantedPermissions: [] },
        toolPermissions: undefined,
        tools: FOUNTAIN_TOOLS,
      });
      expect(kept).toEqual({});
      for (const name of Object.keys(FOUNTAIN_TOOLS)) {
        expect(stripped[name]?.reason).toBe("policy-missing");
      }
    }
  );
});

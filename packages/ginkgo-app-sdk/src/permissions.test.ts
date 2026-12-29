import { describe, it, expect } from "vitest";
import {
  APP_PERMISSION_LABELS,
  describeAppPermission,
  diffUnacknowledgedPermissions,
  filterToolsByPermission,
} from "./permissions";

/**
 * 权限模型 v2（strict default-deny，TASK-116 / RFC-2 F4.1+F6.1）守卫。
 *
 * **语义改写注记（G1 裁决）**：v1 的「未声明 manifest.permissions = 平台内置
 * 放行」（声明即授权）分支已移除——判定源改为调用方传入的 grants 视图
 * （宿主装配面经 resolveGrantsView 取得，F6.1 权威）；trust 豁免（种子/dev
 * 通道）在宿主装配面裁决，本层一律按 grants 集合判定，无通道推断。
 */
describe("filterToolsByPermission strict default-deny", () => {
  const tools = {
    sql_query: { name: "sql_query" },
    export_csv: { name: "export_csv" },
    mystery_tool: { name: "mystery_tool" },
  };

  it("守卫一：third-party + 空 grants ⇒ 全部剥离（D1 fail-closed）", () => {
    const { tools: kept, stripped } = filterToolsByPermission({
      appId: "third",
      grants: { fullAccess: false, grantedPermissions: [] },
      toolPermissions: { sql_query: "datasources.read" },
      tools,
    });
    expect(kept).toEqual({});
    expect(Object.keys(stripped).sort()).toEqual([
      "export_csv",
      "mystery_tool",
      "sql_query",
    ]);
    // 已映射但未授权 → permission-not-granted
    expect(stripped.sql_query).toEqual({
      reason: "permission-not-granted",
      detail: expect.stringContaining("datasources.read"),
    });
    // 未映射 → policy-missing（strict default-deny）
    expect(stripped.mystery_tool?.reason).toBe("policy-missing");
    expect(stripped.export_csv?.reason).toBe("policy-missing");
  });

  it("守卫二：grants.fullAccess 通配 ⇒ 权限要求全部放行（未映射工具仍 policy-missing）", () => {
    const { tools: kept, stripped } = filterToolsByPermission({
      appId: "third",
      grants: { fullAccess: true, grantedPermissions: [] },
      toolPermissions: { sql_query: "datasources.read" },
      tools,
    });
    // 通配覆盖的是「已声明的权限要求」（阶梯第 4 级）——未映射工具依旧被
    // policy-missing 剥离（阶梯第 2 级不因 grants 通配豁免）
    expect(Object.keys(kept)).toEqual(["sql_query"]);
    expect(stripped.export_csv?.reason).toBe("policy-missing");
    expect(stripped.mystery_tool?.reason).toBe("policy-missing");
  });

  it("守卫三：grants 有限集 ⇒ 按 grants 放行（授权即装配，未授权即剥离）", () => {
    const { tools: kept, stripped } = filterToolsByPermission({
      appId: "third",
      grants: {
        fullAccess: false,
        grantedPermissions: ["datasources.read"],
      },
      toolPermissions: {
        sql_query: "datasources.read",
        export_csv: "workspace.write",
      },
      tools,
    });
    // 授权覆盖 → 放行
    expect(Object.keys(kept)).toEqual(["sql_query"]);
    // 未覆盖 → permission-not-granted（不再出现 v1 的「缺少权限」自由文本）
    expect(stripped.export_csv).toEqual({
      reason: "permission-not-granted",
      detail: expect.stringContaining("workspace.write"),
    });
    // 未映射 → policy-missing
    expect(stripped.mystery_tool).toEqual({
      reason: "policy-missing",
      detail: expect.stringContaining("strict default-deny"),
    });
  });

  it("完全未声明 toolPermissions 时全部剥离（policy-missing）", () => {
    const { tools: kept, stripped } = filterToolsByPermission({
      appId: "third",
      grants: { fullAccess: false, grantedPermissions: ["datasources.read"] },
      toolPermissions: undefined,
      tools,
    });
    expect(kept).toEqual({});
    for (const name of Object.keys(tools)) {
      expect(stripped[name]?.reason).toBe("policy-missing");
    }
  });

  it("拒绝原因必属 ExecutionRejectionCode 七值枚举词汇（F4.2 无自由文本 reason）", () => {
    const LEGAL = new Set([
      "policy-denied",
      "policy-missing",
      "policy-invalid",
      "mode-not-allowed",
      "permission-not-granted",
      "approval-required",
      "resource-exceeded",
    ]);
    const { stripped } = filterToolsByPermission({
      appId: "third",
      grants: { fullAccess: false, grantedPermissions: [] },
      toolPermissions: { sql_query: "datasources.read" as never },
      tools,
    });
    for (const record of Object.values(stripped)) {
      expect(LEGAL.has(record.reason)).toBe(true);
    }
  });
});

describe("安装握手：未确认权限差集", () => {
  it("包未声明权限时无需确认", () => {
    expect(diffUnacknowledgedPermissions(undefined, undefined)).toEqual([]);
    expect(diffUnacknowledgedPermissions([], [])).toEqual([]);
  });

  it("返回声明但未确认的权限", () => {
    expect(
      diffUnacknowledgedPermissions(
        ["datasources.read", "shell.execute"],
        ["datasources.read"]
      )
    ).toEqual(["shell.execute"]);
  });

  it("全部确认后差集为空", () => {
    expect(
      diffUnacknowledgedPermissions(["shell.execute"], ["shell.execute"])
    ).toEqual([]);
  });
});

describe("权限展示名", () => {
  it("已知权限有中文说明，未知权限有兜底文案", () => {
    expect(describeAppPermission("shell.execute")).toContain("shell");
    expect(describeAppPermission("quantum.read")).toContain("未知权限");
    expect(Object.keys(APP_PERMISSION_LABELS)).toHaveLength(8);
  });
});

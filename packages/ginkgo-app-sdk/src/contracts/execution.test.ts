import { describe, expect, it } from "vitest";
import {
  EXECUTION_POLICY_VERSION,
  EXECUTION_READ_CAPABLE_PERMISSIONS,
  EXECUTION_WRITE_CAPABLE_PERMISSIONS,
  LEGACY_HTTP_SCOPE_SUGAR,
} from "./execution";
import type {
  ExecutionPolicy,
  ExecutionRejectionCode,
  ExecutionSideEffect,
  ExecutionTrustClass,
} from "./execution";

/**
 * ExecutionPolicy 契约冻结断言（RFC-2 / TASK-113，F6.6）：
 * 枚举与词汇是跨阶段契约——任何键集/枚举漂移必须先改 RFC-2 再改这里，
 * 本测试的红就是漂移的哨兵。禁止为过测试而放宽断言。
 */

describe("ExecutionPolicy 契约词汇冻结（F6.6）", () => {
  it("policyVersion 常量 = 1（唯一合法声明代际）", () => {
    expect(EXECUTION_POLICY_VERSION).toBe(1);
    expect(EXECUTION_POLICY_VERSION).toBe(1 as const);
  });

  it("ExecutionTrustClass 四值逐字冻结（F4.4 四通道映射）", () => {
    const samples: Record<ExecutionTrustClass, true> = {
      "platform-seed": true,
      "dev-workspace": true,
      "dev-link": true,
      "third-party": true,
    };
    expect(Object.keys(samples).sort()).toEqual(
      ["dev-link", "dev-workspace", "platform-seed", "third-party"].sort()
    );
  });

  it("ExecutionModeScope 二值冻结（与 TurnMode 同集合）", () => {
    const samples: Record<"plan" | "build", true> = { plan: true, build: true };
    expect(Object.keys(samples).sort()).toEqual(["build", "plan"]);
  });

  it("ExecutionSideEffect 三值逐字冻结（F6.5 分类基础）", () => {
    const samples: Record<ExecutionSideEffect, true> = {
      "read-only": true,
      mutating: true,
      external: true,
    };
    expect(Object.keys(samples).sort()).toEqual(["external", "mutating", "read-only"]);
  });

  it("ExecutionRejectionCode 七值逐字冻结（F4.2）", () => {
    const samples: Record<ExecutionRejectionCode, true> = {
      "policy-denied": true,
      "policy-missing": true,
      "policy-invalid": true,
      "mode-not-allowed": true,
      "permission-not-granted": true,
      "approval-required": true,
      "resource-exceeded": true,
    };
    expect(Object.keys(samples).sort()).toEqual(
      [
        "approval-required",
        "mode-not-allowed",
        "permission-not-granted",
        "policy-denied",
        "policy-invalid",
        "policy-missing",
        "resource-exceeded",
      ].sort()
    );
  });

  it("ExecutionPolicy 字段集冻结：六字段完整词汇（F6.6）", () => {
    // 用一个完整合法样例锁定键集；多键/少键都会让该样例类型错误或本断言变红
    const sample: ExecutionPolicy = {
      policyVersion: 1,
      requiredPermissions: ["workspace.read"],
      modeScopes: ["plan", "build"],
      sideEffect: "read-only",
      approvalRuleId: "rule.example",
      resources: { timeoutMs: 1000, maxResultBytes: 1024, maxCallsPerTurn: 5 },
    };
    expect(Object.keys(sample).sort()).toEqual(
      ["approvalRuleId", "modeScopes", "policyVersion", "requiredPermissions", "resources", "sideEffect"].sort()
    );
    expect(sample.policyVersion).toBe(EXECUTION_POLICY_VERSION);
  });

  it("ExecutionDecision 字段集冻结（Action ctx 唯一透出口，F4.6）", () => {
    const allowed: ExecutionDecisionShape = {
      allowed: true,
      grants: [],
      trustClass: "platform-seed",
      mode: "plan",
    };
    const denied: ExecutionDecisionShape = {
      allowed: false,
      reason: "mode-not-allowed",
      detail: "Plan 拒绝，切换 Build 后可用",
      grants: ["workspace.read"],
      trustClass: "third-party",
    };
    expect(Object.keys(allowed).sort()).toEqual(["grants", "mode", "trustClass", "allowed"].sort());
    // denied 未带 mode → 5 键（mode/reason/detail 均可选，reason 为 deny 必带）
    expect(Object.keys(denied).sort()).toEqual(
      ["allowed", "detail", "grants", "reason", "trustClass"].sort()
    );
  });
});

describe("plan-safe 规则常量冻结（F6.4/F6.5，Q4.2 定案）", () => {
  it("写能力词汇五键逐字冻结（只读声明与其相交 = 自相矛盾；A3 增 mcp.tools——MCP 工具面可触达外部系统变更）", () => {
    expect([...EXECUTION_WRITE_CAPABLE_PERMISSIONS].sort()).toEqual(
      ["app.storage", "mcp.tools", "network.outbound", "shell.execute", "workspace.write"].sort()
    );
  });

  it("只读能力词汇三键逐字冻结", () => {
    expect([...EXECUTION_READ_CAPABLE_PERMISSIONS].sort()).toEqual(
      ["datasources.read", "mcp.access", "workspace.read"].sort()
    );
  });

  it("写/读能力词汇互斥（同一权限不得同时归属两类）", () => {
    const write = new Set<string>(EXECUTION_WRITE_CAPABLE_PERMISSIONS);
    for (const p of EXECUTION_READ_CAPABLE_PERMISSIONS) {
      expect(write.has(p)).toBe(false);
    }
  });

  it("legacy scope 糖映射逐字冻结（F4.8）：plan/execute 两键，direct 无映射", () => {
    expect(Object.keys(LEGACY_HTTP_SCOPE_SUGAR).sort()).toEqual(["execute", "plan"]);
    expect(LEGACY_HTTP_SCOPE_SUGAR.plan).toEqual({
      modeScopes: ["plan"],
      sideEffect: "read-only",
    });
    expect(LEGACY_HTTP_SCOPE_SUGAR.execute).toEqual({ modeScopes: ["build"] });
    // "direct" 刻意不在映射表内：plan 档等同未声明（拒绝），不构成 Plan 旁路
    expect("direct" in LEGACY_HTTP_SCOPE_SUGAR).toBe(false);
  });
});

/** ExecutionDecision 形状引用（避免本测试文件直接依赖未落的 server.ts 增量） */
type ExecutionDecisionShape = {
  allowed: boolean;
  reason?: ExecutionRejectionCode;
  detail?: string;
  grants: string[];
  trustClass: ExecutionTrustClass;
  mode?: "plan" | "build";
};

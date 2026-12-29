// @vitest-environment node
/**
 * 执行策略 evaluator 单测（src/lib/apps/executionGate.ts，TASK-117/118）。
 *
 * 纯判定矩阵：F6.4 plan-safe 四条件（P1–P4）/ F4.1 阶梯（invalid → 显式路径）/
 * F6.8 trust 与 plan 分工 / F4.8 scope 糖映射与 "direct" 旁路封锁 / F6.5 词汇层
 * 验证 / Q6.1 approvalRuleId 服务端口径。grants/trust 由用例注入（无 IO）。
 */

import { describe, it, expect } from "vitest";
import {
  evaluateExecutionPolicy,
  resolveEffectiveDeclaration,
  resolveHttpRequestMode,
  validateExecutionPolicy,
  type ExecutionGateInput,
} from "./executionGate";
import type { AppGrantsView } from "./appGrants";
import type { AppApprovalRuleJson, ExecutionPolicy } from "@ginkgolab/app-sdk";

const THIRD_PARTY: ExecutionGateInput["trustClass"] = "third-party";
const SEED: ExecutionGateInput["trustClass"] = "platform-seed";

const EMPTY_GRANTS: AppGrantsView = { fullAccess: false, grantedPermissions: [] };
const READ_GRANTS: AppGrantsView = {
  fullAccess: false,
  grantedPermissions: ["datasources.read", "workspace.read"],
};
const FULL_ACCESS: AppGrantsView = { fullAccess: true, grantedPermissions: [] };

const PLAN_SAFE: ExecutionPolicy = {
  policyVersion: 1,
  sideEffect: "read-only",
  modeScopes: ["plan", "build"],
};
const BUILD_ONLY: ExecutionPolicy = {
  policyVersion: 1,
  sideEffect: "mutating",
  modeScopes: ["build"],
};

/** 形状非法夹具（词汇/代际违规在类型层不可表达，测试按声明面不可信数据注入） */
function invalidPolicy(patch: Record<string, unknown>): ExecutionPolicy {
  return { ...PLAN_SAFE, ...patch } as unknown as ExecutionPolicy;
}

const DEV_LINK: ExecutionGateInput["trustClass"] = "dev-link";

function gateInput(overrides: Partial<ExecutionGateInput>): ExecutionGateInput {
  return {
    appId: "probe-app",
    face: "action",
    target: "probe",
    mode: "build",
    grants: EMPTY_GRANTS,
    trustClass: THIRD_PARTY,
    ...overrides,
  };
}

describe("resolveEffectiveDeclaration（F4.8 糖映射）", () => {
  it("policy 存在 → 糖映射整体失效（policy 优先）", () => {
    const result = resolveEffectiveDeclaration({
      policy: { ...PLAN_SAFE },
      scope: "execute",
    });
    expect(result.via).toBe("policy");
    expect(result.policy).toEqual(PLAN_SAFE);
  });

  it("policy 缺省 → scope plan/execute 按常量糖映射补齐", () => {
    expect(resolveEffectiveDeclaration({ scope: "plan" })).toEqual({
      policy: { modeScopes: ["plan"], sideEffect: "read-only" },
      via: "scope-sugar",
    });
    expect(resolveEffectiveDeclaration({ scope: "execute" })).toEqual({
      policy: { modeScopes: ["build"] },
      via: "scope-sugar",
    });
  });

  it('"direct" 无糖映射 = 未声明（不构成 Plan 旁路）', () => {
    expect(resolveEffectiveDeclaration({ scope: "direct" })).toEqual({
      policy: undefined,
      via: "none",
    });
    expect(resolveEffectiveDeclaration({})).toEqual({
      policy: undefined,
      via: "none",
    });
  });
});

describe("validateExecutionPolicy（F6.6 形状词汇）", () => {
  it("合法最小声明通过", () => {
    expect(validateExecutionPolicy({ ...PLAN_SAFE })).toEqual({ ok: true });
    expect(validateExecutionPolicy({ ...BUILD_ONLY })).toEqual({ ok: true });
  });

  it("policyVersion 失配 / 非法 sideEffect / 未知字段 → policy-invalid 形状", () => {
    expect(validateExecutionPolicy({ ...PLAN_SAFE, policyVersion: 2 }).ok).toBe(false);
    expect(validateExecutionPolicy({ policyVersion: 1, sideEffect: "write" }).ok).toBe(false);
    expect(
      validateExecutionPolicy({ ...PLAN_SAFE, unknownField: 1 }).ok
    ).toBe(false);
    expect(validateExecutionPolicy({ ...PLAN_SAFE, modeScopes: ["staging"] }).ok).toBe(false);
    expect(validateExecutionPolicy({ ...PLAN_SAFE, requiredPermissions: [42] }).ok).toBe(false);
    expect(validateExecutionPolicy(null).ok).toBe(false);
  });
});

describe("evaluateExecutionPolicy：Plan 档 plan-safe 四条件（F6.4）", () => {
  it("P1：未声明 + 第三方 → policy-missing", () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "plan" }));
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("policy-missing");
  });

  it("P1：未声明 + 豁免通道 → mode-not-allowed（信任放宽剥离不放宽 Plan 收紧，F6.8）", () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "plan", trustClass: SEED }));
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("mode-not-allowed");
  });

  it('P1：scope "direct" → 拒绝且理由点明不构成 Plan 旁路（F4.8）', () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "plan", scope: "direct" }));
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("policy-missing");
    expect(d.detail).toContain("direct");
  });

  it("scope:'plan' 糖映射 → plan-safe 放行", () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "plan", scope: "plan" }));
    expect(d.allowed).toBe(true);
  });

  it("P2：modeScopes 不含 plan（scope:'execute' 糖映射）→ mode-not-allowed", () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "plan", scope: "execute" }));
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("mode-not-allowed");
    expect(d.detail).toContain("P2");
  });

  it("P3：mutating 声明（modeScopes 含 plan）→ mode-not-allowed", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "plan",
        policy: { ...BUILD_ONLY, modeScopes: ["plan", "build"] },
      })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("mode-not-allowed");
    expect(d.detail).toContain("P3");
  });

  it("P4：read-only 声明混入写能力词汇 → mode-not-allowed（F6.5 词汇层，豁免通道同样执法）", () => {
    for (const trustClass of [THIRD_PARTY, SEED]) {
      const d = evaluateExecutionPolicy(
        gateInput({
          mode: "plan",
          trustClass,
          policy: { ...PLAN_SAFE, requiredPermissions: ["workspace.write"] },
        })
      );
      expect(d.allowed).toBe(false);
      expect(d.reason).toBe("mode-not-allowed");
      expect(d.detail).toContain("P4");
    }
  });

  it("四条件全过 → 落入阶梯第 4 级，grants 不足仍拒（permission-not-granted）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "plan",
        policy: { ...PLAN_SAFE, requiredPermissions: ["datasources.read"] },
        grants: EMPTY_GRANTS,
      })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("permission-not-granted");
  });
});

describe("evaluateExecutionPolicy：Build 档（F4.1 阶梯）", () => {
  it("未声明 → 现状放行（strict 翻转归 TASK-116）", () => {
    const d = evaluateExecutionPolicy(gateInput({ mode: "build" }));
    expect(d.allowed).toBe(true);
    expect(d.detail).toContain("TASK-116");
  });

  it("modeScopes 不含 build → mode-not-allowed（显式声明的 mode 门）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ mode: "build", policy: { ...PLAN_SAFE, modeScopes: ["plan"] } })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("mode-not-allowed");
    expect(d.detail).not.toContain("P2"); // 非 plan 门槛路径
  });

  it("grants 判定：不足 → permission-not-granted；满足 / fullAccess 通配 → 放行", () => {
    const policy = { ...PLAN_SAFE, requiredPermissions: ["datasources.read" as const] };
    expect(
      evaluateExecutionPolicy(
        gateInput({ mode: "build", policy, grants: READ_GRANTS })
      ).allowed
    ).toBe(true);
    expect(
      evaluateExecutionPolicy(
        gateInput({ mode: "build", policy, grants: EMPTY_GRANTS })
      ).reason
    ).toBe("permission-not-granted");
    expect(
      evaluateExecutionPolicy(
        gateInput({ mode: "build", policy, grants: FULL_ACCESS })
      ).allowed
    ).toBe(true);
  });

  it("第三方声明形状非法 → policy-invalid（阶梯第 3 级先于一切下游判定）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ mode: "build", policy: invalidPolicy({ policyVersion: 99 }) })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("policy-invalid");
  });

  it("豁免通道声明非法 → 第 5 级豁免拒绝，build 档按未声明放行", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "build",
        trustClass: SEED,
        policy: invalidPolicy({ policyVersion: 99 }),
      })
    );
    expect(d.allowed).toBe(true);
  });

  it("豁免通道声明非法但 plan-safe 字段可读 → plan 档按可读字段执法（F6.8）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "plan",
        trustClass: SEED,
        policy: invalidPolicy({ policyVersion: 99 }),
      })
    );
    expect(d.allowed).toBe(true);
  });
});

describe("evaluateExecutionPolicy：approvalRuleId 服务端口径（Q6.1/G6）", () => {
  const RULES: AppApprovalRuleJson[] = [
    {
      id: "rule-1",
      toolName: "probe_write",
      riskLevel: "danger",
      title: "高危动作",
    },
    {
      id: "rule-2",
      toolName: "probe_write",
      riskLevel: "warning",
      title: "条件拦截",
      argsMatch: { field: "target", pattern: "^prod" },
    },
  ];

  it("无条件规则命中 → approval-required", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "build",
        policy: { ...BUILD_ONLY, approvalRuleId: "rule-1" },
        approvalRules: RULES,
        approvalToolName: "probe_write",
        approvalArgs: {},
      })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("approval-required");
    expect(d.detail).toContain("unconditional-rule");
  });

  it("argsMatch 未命中 → 放行；命中 → approval-required", () => {
    const base = {
      mode: "build" as const,
      policy: { ...BUILD_ONLY, approvalRuleId: "rule-2" },
      approvalRules: RULES,
      approvalToolName: "probe_write",
    };
    expect(
      evaluateExecutionPolicy(
        gateInput({ ...base, approvalArgs: { target: "staging-x" } })
      ).allowed
    ).toBe(true);
    expect(
      evaluateExecutionPolicy(
        gateInput({ ...base, approvalArgs: { target: "prod-db" } })
      ).reason
    ).toBe("approval-required");
  });

  it("A4-1 规则 pattern 编译失败 → fail-closed approval-required（G6 反转口径防回潮负测）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "build",
        policy: { ...BUILD_ONLY, approvalRuleId: "rule-bad" },
        approvalRules: [
          {
            id: "rule-bad",
            toolName: "probe_write",
            riskLevel: "danger",
            title: "坏正则规则",
            argsMatch: { field: "target", pattern: "(" }, // 编译失败
          },
        ],
        approvalToolName: "probe_write",
        approvalArgs: { target: "anything" },
      })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("approval-required");
    expect(d.detail).toContain("fail-closed-invalid-pattern");
  });

  it("悬空 approvalRuleId → fail-closed 拦截（approval-required）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({
        mode: "build",
        policy: { ...BUILD_ONLY, approvalRuleId: "ghost-rule" },
        approvalRules: RULES,
        approvalToolName: "probe_write",
      })
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("approval-required");
    expect(d.detail).toContain("ghost-rule");
  });
});

describe("resolveHttpRequestMode（F6.7 来源 B：同一 normalizeTurn 单点）", () => {
  const req = (query = "", headers: Record<string, string> = {}) =>
    new Request(`http://localhost:3006/api/apps/x/route${query}`, {
      method: "GET",
      headers,
    });

  it("缺省/非法 → build", () => {
    expect(resolveHttpRequestMode(req()).mode).toBe("build");
    expect(resolveHttpRequestMode(req("?mode=nonsense")).mode).toBe("build");
  });

  it("?mode=plan → plan；?mode=plan&confirm=true → build+confirm（互斥归一）", () => {
    expect(resolveHttpRequestMode(req("?mode=plan"))).toEqual({
      mode: "plan",
      confirm: false,
    });
    expect(resolveHttpRequestMode(req("?mode=plan&confirm=true"))).toEqual({
      mode: "build",
      confirm: true,
    });
  });

  it("x-ginkgo-mode 头优先于 query；confirm 字符串 true/false 归一布尔", () => {
    expect(
      resolveHttpRequestMode(req("?mode=build", { "x-ginkgo-mode": "plan" })).mode
    ).toBe("plan");
    expect(resolveHttpRequestMode(req("?confirm=true")).confirm).toBe(true);
    expect(resolveHttpRequestMode(req("?mode=build&confirm=true")).confirm).toBe(true);
    expect(resolveHttpRequestMode(req("?mode=build&confirm=false")).confirm).toBe(false);
  });
});

// ===== F4.1 第 4 级 trust 通道豁免（dev-link grants 未物化场景，2026-12-28 回归）=====

const APP_STORAGE_POLICY: ExecutionPolicy = {
  policyVersion: 1,
  sideEffect: "mutating",
  modeScopes: ["build"],
  requiredPermissions: ["app.storage"],
};

describe("Build 档第 4 级 grants 判定的通道豁免（F4.5 通道信任语义）", () => {
  it("third-party + requiredPermissions + 空 grants → permission-not-granted（严格不变）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ policy: APP_STORAGE_POLICY, grants: EMPTY_GRANTS, trustClass: THIRD_PARTY }),
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("permission-not-granted");
  });

  it("dev-link + requiredPermissions + 空 grants（apps-state 无条目）→ Build 档放行（通道信任）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ policy: APP_STORAGE_POLICY, grants: EMPTY_GRANTS, trustClass: DEV_LINK }),
    );
    expect(d.allowed).toBe(true);
    expect(d.reason).toBeUndefined();
  });

  it("platform-seed + requiredPermissions + 空 grants → Build 档放行（同豁免语义）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ policy: APP_STORAGE_POLICY, grants: EMPTY_GRANTS, trustClass: SEED }),
    );
    expect(d.allowed).toBe(true);
  });

  it("豁免通道 Plan 档不豁免：mutating 策略仍 mode-not-allowed（F6.8）", () => {
    const d = evaluateExecutionPolicy(
      gateInput({ policy: APP_STORAGE_POLICY, grants: EMPTY_GRANTS, trustClass: DEV_LINK, mode: "plan" }),
    );
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("mode-not-allowed");
  });

  it("describeExecutionDenial 按档位分档：Build 拒绝不再误称 Plan 模式", async () => {
    const { describeExecutionDenial } = await import("./executionGate");
    const d = evaluateExecutionPolicy(
      gateInput({ policy: APP_STORAGE_POLICY, grants: EMPTY_GRANTS, trustClass: THIRD_PARTY }),
    );
    const text = describeExecutionDenial(d);
    expect(text).toContain("Build 模式");
    expect(text).toContain("授权不足");
    expect(text).not.toContain("Plan 模式");
    const planDenied = evaluateExecutionPolicy(
      gateInput({ policy: PLAN_SAFE, trustClass: THIRD_PARTY, mode: "plan" }),
    );
    expect(describeExecutionDenial(planDenied)).toContain("Plan 模式");
  });
});

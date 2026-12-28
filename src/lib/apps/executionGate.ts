import type {
  AppToolApprovalRule,
  AppApprovalRuleJson,
  ExecutionDecision,
  ExecutionPolicy,
  ExecutionRejectionCode,
  ExecutionTrustClass,
  LegacyHttpScope,
} from "@ginkgolab/app-sdk";
import {
  EXECUTION_POLICY_VERSION,
  EXECUTION_WRITE_CAPABLE_PERMISSIONS,
  LEGACY_HTTP_SCOPE_SUGAR,
  evaluateApprovalRule,
  findApprovalRuleById,
} from "@ginkgolab/app-sdk";
import { normalizeTurn, type NormalizedTurn } from "@ginkgolab/llm";
import type { TurnMode } from "@ginkgolab/app-sdk";
import { readAppGrants, type AppGrantsView } from "./appGrants";
import { getTrustClass } from "./trustClass";

/**
 * 执行策略 evaluator（RFC-2 F4.1/F4.7/F6.4/F6.5/F6.8，宿主 L4 单一解释器）。
 *
 * 职责（O3 决策：L0 冻结词汇与纯规则常量住 app-sdk，解释与执法住本模块——
 * 全平台唯一入口，action 面（TASK-117）与 HTTP 面（TASK-118）共用，禁止在
 * 路由内私拆判定逻辑）：
 *   1. 声明解析：`policy` 单一声明点优先；缺省时旧 `scope` 经糖映射补齐
 *      （LEGACY_HTTP_SCOPE_SUGAR）；`"direct"` 无糖映射 = 未声明（plan 档拒绝，
 *      不构成 Plan 旁路，F4.8）；
 *   2. Plan 档 plan-safe 四条件派生（F6.4 P1–P4）+ 「验证只读」词汇层检查
 *      （F6.5：requiredPermissions 不得含写能力词汇）；
 *   3. F4.1 阶梯判定：invalid（policy 形状校验）→ 显式路径（mode ∈ modeScopes /
 *      grants ⊇ requiredPermissions / approvalRuleId 审批）；trust 豁免仅覆盖
 *      missing/invalid 的**剥离**（第 5 级），不豁免 plan 门槛（F6.8）；
 *   4. 每次拒绝输出 `[plan-deny]` 前缀的结构化 JSON 审计事件（Gate 3 口径：
 *      每次拒绝有审计可查；汇点归后续卡）。
 *
 * **执法边界（F4.5/HC1）**：本模块只辖应用域入口（action 网关 + 应用
 * catch-all 路由面）。宿主管理面（/api/workspace、/api/datasources、
 * /api/apps/install、/api/apps/[appId]/toggle）**不得 import 本模块**——
 * 管理面有自己的门禁，不受会话 Plan 约束。boundary.guard.test.ts 锁定。
 *
 * **Build 档未声明条目的现状放行**：strict default-deny 的「未声明 = 剥离」
 * 翻转属 TASK-116（tool 面 strict 切换统一拉闸，F5.4 发布顺序：宿主执法
 * 不先于声明补齐）；本卡（117/118）落 Plan 执法 + 已声明条目的全阶梯判定。
 * 未声明条目在 build 档按现状放行并留 detail 说明——116 strict 翻转时只需改
 * 本模块「未声明条目」分支一处（执法点单一，无第二判定面）。
 */

// ========== 声明解析（F4.8 糖映射 / F6.4 P1 单一声明点） ==========

export interface EffectiveDeclaration {
  /** 生效声明（含糖映射补齐产物；undefined = 未声明） */
  policy: Partial<ExecutionPolicy> | undefined;
  /** 声明来源：显式 policy 优先；缺省走 scope 糖映射；direct/无声明 = none */
  via: "policy" | "scope-sugar" | "none";
}

/**
 * 条目声明解析（纯函数）：policy 存在 → 糖映射整体失效（policy 优先，F4.8）；
 * policy 缺省 → scope 旧词汇按 LEGACY_HTTP_SCOPE_SUGAR 补齐；`"direct"` 刻意
 * 不在糖映射常量内 → none（plan 档等同未声明，Build 档按 grants 判定）。
 */
export function resolveEffectiveDeclaration(input: {
  policy?: ExecutionPolicy;
  scope?: LegacyHttpScope;
}): EffectiveDeclaration {
  if (input.policy && typeof input.policy === "object") {
    return { policy: input.policy, via: "policy" };
  }
  const sugar =
    input.scope !== undefined && input.scope !== "direct"
      ? LEGACY_HTTP_SCOPE_SUGAR[input.scope]
      : undefined;
  if (sugar) {
    return { policy: sugar, via: "scope-sugar" };
  }
  return { policy: undefined, via: "none" };
}

// ========== 形状校验（F6.6 六字段词汇；F4.1 第 3 级 policy-invalid） ==========

const POLICY_SIDE_EFFECTS = new Set(["read-only", "mutating", "external"]);
const POLICY_MODE_SCOPES = new Set(["plan", "build"]);
const POLICY_KNOWN_FIELDS = new Set([
  "policyVersion",
  "requiredPermissions",
  "modeScopes",
  "sideEffect",
  "approvalRuleId",
  "resources",
]);

export type PolicyShapeVerdict =
  | { ok: true }
  | { ok: false; detail: string };

/**
 * ExecutionPolicy 运行期形状校验（F6.6 逐字：六字段为完整词汇，未知字段/
 * 非法枚举/policyVersion 失配均 policy-invalid；安装期拒绝归 F4.3，运行期
 * fail-closed）。豁免通道（platform-seed/dev-*）在 F4.1 第 5 级豁免本级的
 * **拒绝**，但不豁免 plan 资格判定（F6.8）——调用方据 verdict 分流。
 */
export function validateExecutionPolicy(policy: unknown): PolicyShapeVerdict {
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    return { ok: false, detail: "policy 必须是对象" };
  }
  const p = policy as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    if (!POLICY_KNOWN_FIELDS.has(key)) {
      return { ok: false, detail: `未知字段「${key}」（词汇冻结 = F6.6 六字段）` };
    }
  }
  if (p.policyVersion !== EXECUTION_POLICY_VERSION) {
    return {
      ok: false,
      detail: `policyVersion 必须为 ${EXECUTION_POLICY_VERSION}（实际：${String(p.policyVersion)}）`,
    };
  }
  if (typeof p.sideEffect !== "string" || !POLICY_SIDE_EFFECTS.has(p.sideEffect)) {
    return {
      ok: false,
      detail: `sideEffect 必须是 "read-only" | "mutating" | "external"（实际：${String(p.sideEffect)}）`,
    };
  }
  if (p.modeScopes !== undefined) {
    if (
      !Array.isArray(p.modeScopes) ||
      p.modeScopes.some((m) => typeof m !== "string" || !POLICY_MODE_SCOPES.has(m))
    ) {
      return { ok: false, detail: "modeScopes 必须是由 \"plan\"/\"build\" 组成的数组" };
    }
  }
  if (p.requiredPermissions !== undefined) {
    if (
      !Array.isArray(p.requiredPermissions) ||
      p.requiredPermissions.some((perm) => typeof perm !== "string" || perm.length === 0)
    ) {
      return { ok: false, detail: "requiredPermissions 必须是非空字符串数组" };
    }
  }
  if (p.approvalRuleId !== undefined) {
    if (typeof p.approvalRuleId !== "string" || p.approvalRuleId.length === 0) {
      return { ok: false, detail: "approvalRuleId 必须是非空字符串" };
    }
  }
  if (p.resources !== undefined) {
    if (typeof p.resources !== "object" || p.resources === null || Array.isArray(p.resources)) {
      return { ok: false, detail: "resources 必须是对象" };
    }
    const r = p.resources as Record<string, unknown>;
    for (const key of ["timeoutMs", "maxResultBytes", "maxCallsPerTurn"] as const) {
      const value = r[key];
      if (value !== undefined && typeof value !== "number") {
        return { ok: false, detail: `resources.${key} 必须是数字` };
      }
    }
  }
  return { ok: true };
}

// ========== 纯判定（F6.4 四条件 + F4.1 阶梯；无 IO，全部可单测） ==========

export interface ExecutionGateInput {
  appId: string;
  /** 执法面（审计/诊断定位）：action 网关 | http catch-all */
  face: "action" | "http";
  /** 审计定位符：action 名或 `METHOD /pattern` */
  target: string;
  /** 服务端权威轮次档位（normalizeTurn 产物；路由层负责归一，原文不进本门） */
  mode: TurnMode;
  /** 条目声明（action 面 = actionPolicies[action]；http 面 = handler 的 policy/scope） */
  policy?: ExecutionPolicy;
  scope?: LegacyHttpScope;
  /** grants 读视图（F6.1 权威面；调用方经 readAppGrants 取得） */
  grants: AppGrantsView;
  /** trust class（F4.5 注册时赋予；调用方经 getTrustClass 取得） */
  trustClass: ExecutionTrustClass;
  /** 审批规则声明面（client.approvalRules；approvalRuleId 解析输入，Q6.1） */
  approvalRules?: readonly (AppToolApprovalRule | AppApprovalRuleJson)[];
  /** 审批 DSL 的 toolName 匹配键：action 面 = 动作名；http 面 = pattern */
  approvalToolName?: string;
  /** 审批 argsMatch 输入：action 面 = payload；http 面缺省（无参数语义） */
  approvalArgs?: Record<string, unknown>;
}

const TRUST_EXEMPT = new Set<ExecutionTrustClass>([
  "platform-seed",
  "dev-workspace",
  "dev-link",
]);

const BUILD_GUIDANCE =
  "切换到 Build 模式后重试，或由应用为该条目声明 plan-safe 执行策略（policy）";

function deny(
  input: ExecutionGateInput,
  reason: ExecutionRejectionCode,
  detail: string
): ExecutionDecision {
  return {
    allowed: false,
    reason,
    detail,
    grants: [...(input.grants.grantedPermissions ?? [])],
    trustClass: input.trustClass,
    mode: input.mode,
  };
}

function allow(input: ExecutionGateInput, detail?: string): ExecutionDecision {
  return {
    allowed: true,
    ...(detail !== undefined ? { detail } : {}),
    grants: [...(input.grants.grantedPermissions ?? [])],
    trustClass: input.trustClass,
    mode: input.mode,
  };
}

/**
 * 单一 evaluator（纯判定）：F4.1 阶梯第 3 级（policy-invalid）→ F6.4 plan-safe
 * 四条件（plan 档）→ 第 4 级显式路径。返回 ExecutionDecision（F4.6 唯一透出口）；
 * 审计事件由 evaluateExecutionGate 包装层统一发射。
 *
 * 判定序（命中即停，理由码唯一）：
 *   1. 第三方通道声明形状非法 → policy-invalid（阶梯第 3 级先于 plan 门槛）；
 *   2. plan 档四条件 P1–P4（F6.4；P1 失败按通道分流：豁免 = mode-not-allowed，
 *      第三方 = policy-missing——信任放宽剥离不放宽 Plan 收紧，F6.8）；
 *   3. 未声明 + build 档 = 现状放行（strict 翻转归 TASK-116；豁免通道声明非法
 *      在 build 档同样按未声明放行——第 5 级豁免 invalid 的拒绝）；
 *   4. 显式声明路径：mode ∈ modeScopes → grants ⊇ requiredPermissions →
 *      approvalRuleId 审批（G6 服务端口径，fail-closed）。
 */
export function evaluateExecutionPolicy(input: ExecutionGateInput): ExecutionDecision {
  const { policy, via } = resolveEffectiveDeclaration(input);
  const exempt = TRUST_EXEMPT.has(input.trustClass);
  // 形状校验只辖**显式 policy 声明**（F6.6 六字段词汇是应用声明面的完整词汇）；
  // scope 糖映射产物是宿主定义的 Partial 常量（LEGACY_HTTP_SCOPE_SUGAR），缺席
  // 字段按缺席参与派生（P2/P3 判定），不构成 policy-invalid。
  const explicitPolicy = via === "policy" ? policy : undefined;

  // ===== 阶梯第 3 级：声明形状（第三方 → policy-invalid，先于一切下游判定）=====
  if (explicitPolicy) {
    const shape = validateExecutionPolicy(explicitPolicy);
    if (!shape.ok) {
      if (!exempt) {
        return deny(input, "policy-invalid", shape.detail);
      }
      // 豁免通道：拒绝被第 5 级豁免，可读字段继续参与 plan 门槛（F6.8）；
      // build 档声明不可信 → 按未声明放行（见下方 allow 分支）。
    }
  }

  // ===== Plan 档：plan-safe 四条件（F6.4）=====
  if (input.mode === "plan") {
    // P1 单一声明点：未声明（含 "direct" 无糖映射）→ 拒
    if (!policy) {
      return deny(
        input,
        exempt ? "mode-not-allowed" : "policy-missing",
        via === "none" && input.scope === "direct"
          ? "scope \"direct\" 无糖映射，不构成 Plan 旁路（F4.8）"
          : "未声明执行策略（policy）——Plan 档 fail-closed 拒绝（F6.4 P1）"
      );
    }
    // P4 词汇层验证（F6.5：read-only 声明混入写能力词汇 = 声明自相矛盾；
    // 豁免通道同样执法——trust 豁免剥离不豁免 plan 门槛，F6.8）
    const required = policy.requiredPermissions ?? [];
    const writeCapable = required.filter((permission) =>
      (EXECUTION_WRITE_CAPABLE_PERMISSIONS as readonly string[]).includes(permission)
    );
    if (writeCapable.length > 0) {
      return deny(
        input,
        "mode-not-allowed",
        `read-only 声明混入写能力权限词汇 [${writeCapable.join(", ")}]——F6.5 词汇层验证失败（P4）`
      );
    }
    // P2 modeScopes ∋ plan（未声明 = plan 档拒绝）
    if (!(policy.modeScopes ?? []).includes("plan")) {
      return deny(input, "mode-not-allowed", "modeScopes 未声明 plan 档（F6.4 P2）");
    }
    // P3 sideEffect = read-only（mutating/external → 拒）
    if (policy.sideEffect !== "read-only") {
      return deny(
        input,
        "mode-not-allowed",
        `sideEffect=${String(policy.sideEffect)} 不是 plan-safe（F6.4 P3）`
      );
    }
    // plan-safe 通过 → 落入下方共同路径（阶梯第 4 级显式判定）
  }

  // ===== 未声明条目（Build 档现状放行；Plan 档已在上文拒绝）=====
  if (!policy) {
    return allow(
      input,
      "未声明执行策略——Build 档按现状放行（strict 未声明剥离翻转归 TASK-116 统一切换）"
    );
  }

  // 豁免通道 + 显式声明形状非法（第 5 级豁免 invalid 拒绝）：build 档按未声明放行
  if (explicitPolicy && input.mode === "build" && !validateExecutionPolicy(explicitPolicy).ok) {
    return allow(
      input,
      "声明形状非法但通道受 trust 豁免（F4.1 第 5 级）——Build 档按未声明放行"
    );
  }

  // ===== 阶梯第 4 级：显式声明路径逐项判定 =====
  // ① mode ∈ modeScopes（Plan 档已过 P2，此处实际约束 Build 档）
  const modeScopes = policy.modeScopes;
  if (modeScopes !== undefined && !modeScopes.includes(input.mode)) {
    return deny(
      input,
      "mode-not-allowed",
      `modeScopes=[${modeScopes.join(",")}] 不含当前档位 ${input.mode}`
    );
  }
  // ② grants ⊇ requiredPermissions（F6.1 权威面）。
  //    **trust 豁免通道（第 5 级同源语义）跳过本级**：信任来自通道身份
  //    （F4.5）——dev-workspace/dev-link 是开发者自己的代码与本地环境，
  //    grants 未物化（apps-state 无条目 → 空集 fail-closed）不应把 dev
  //    通道的合法声明变成全面禁用（否则 dev-link 失去意义，且与工具面
  //    「豁免通道全部放行」不一致：形状非法的声明在豁免通道反而放行，
  //    合法声明带 requiredPermissions 却被拒——倒挂）。third-party 严格
  //    按 grants 判定不变；Plan 门槛（P1–P4）对豁免通道完整执法（F6.8）。
  const required = policy.requiredPermissions ?? [];
  if (required.length > 0 && !exempt) {
    const missing = required.filter(
      (permission) =>
        input.grants.fullAccess !== true &&
        !(input.grants.grantedPermissions ?? []).includes(permission)
    );
    if (missing.length > 0) {
      return deny(
        input,
        "permission-not-granted",
        `缺少已授权权限 [${missing.join(", ")}]（grants 权威 = apps-state grantedPermissions，F6.1）`
      );
    }
  }
  // ③ approvalRuleId → 服务端口径审批求值（Q6.1 双向可解析；G6 升格口径
  //    fail-closed：悬空引用/求值异常均拦截）
  if (policy.approvalRuleId !== undefined) {
    const rule = findApprovalRuleById(input.approvalRules, policy.approvalRuleId);
    if (!rule) {
      return deny(
        input,
        "approval-required",
        `approvalRuleId「${policy.approvalRuleId}」悬空（无同 id 审批规则）——fail-closed 拦截`
      );
    }
    const verdict = evaluateApprovalRule(
      rule as AppApprovalRuleJson,
      input.approvalToolName ?? input.target,
      input.approvalArgs
    );
    if (verdict.intercept) {
      return deny(
        input,
        "approval-required",
        `审批规则命中（${verdict.reason}）${verdict.detail ? `：${verdict.detail}` : ""}`
      );
    }
  }

  return allow(input);
}

// ========== 审计事件（Gate 3：每次拒绝有审计可查；汇点归后续卡） ==========

export interface PlanDenyAuditEvent {
  appId: string;
  face: "action" | "http";
  target: string;
  mode: TurnMode;
  reason: ExecutionRejectionCode;
  detail?: string;
  trustClass: ExecutionTrustClass;
  ts: string;
}

/** 结构化拒绝审计（console JSON 前缀 `[plan-deny]`，可 grep；单行 JSON 可机读） */
export function auditPlanDeny(event: PlanDenyAuditEvent): void {
  console.warn(`[plan-deny] ${JSON.stringify(event)}`);
}

// ========== 路由包装层（IO 装配 + 审计发射） ==========

/**
 * action / HTTP 两面共用的执法入口：装配 grants/trust → 纯判定 → 拒绝时发射
 * `[plan-deny]` 审计。mode 必须已经路由层 normalizeTurn 归一（F6.7 单一归一点）。
 */
export async function evaluateExecutionGate(input: {
  appId: string;
  face: "action" | "http";
  target: string;
  mode: TurnMode;
  policy?: ExecutionPolicy;
  scope?: LegacyHttpScope;
  approvalRules?: readonly (AppToolApprovalRule | AppApprovalRuleJson)[];
  approvalToolName?: string;
  approvalArgs?: Record<string, unknown>;
}): Promise<ExecutionDecision> {
  const [grants, trustClass] = await Promise.all([
    readAppGrants(input.appId),
    Promise.resolve(getTrustClass(input.appId)),
  ]);
  const decision = evaluateExecutionPolicy({
    appId: input.appId,
    face: input.face,
    target: input.target,
    mode: input.mode,
    policy: input.policy,
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    grants,
    trustClass,
    ...(input.approvalRules !== undefined ? { approvalRules: input.approvalRules } : {}),
    ...(input.approvalToolName !== undefined
      ? { approvalToolName: input.approvalToolName }
      : {}),
    ...(input.approvalArgs !== undefined ? { approvalArgs: input.approvalArgs } : {}),
  });
  if (!decision.allowed) {
    auditPlanDeny({
      appId: input.appId,
      face: input.face,
      target: input.target,
      mode: input.mode,
      reason: decision.reason ?? "policy-missing",
      ...(decision.detail !== undefined ? { detail: decision.detail } : {}),
      trustClass: decision.trustClass,
      ts: new Date().toISOString(),
    });
  }
  return decision;
}

// ========== HTTP 面轮次归一（F6.7 来源 B：同一 normalizeTurn 单点） ==========

/**
 * HTTP 直调请求的轮次档位解析：`x-ginkgo-mode` / `x-ginkgo-confirm` 请求头
 * 优先，回落 `?mode=` / `?confirm=` query 参数（body 由 handler 自行消费，
 * 门禁不得预读）。值经同一 normalizeTurn 归一：缺省/非法 → build；原文永不
 * 透传给应用（AppHttpRequest 无 mode 字段，执法只发生在门禁层）。
 */
export function resolveHttpRequestMode(request: Request): NormalizedTurn {
  let queryMode: unknown;
  let queryConfirm: unknown;
  try {
    const url = new URL(request.url);
    queryMode = url.searchParams.get("mode") ?? undefined;
    const confirmParam = url.searchParams.get("confirm");
    queryConfirm = confirmParam === null ? undefined : confirmParam;
  } catch {
    // URL 解析失败按无参处理（normalizeTurn 缺省 → build，fail-safe）
  }
  const headerMode = request.headers.get("x-ginkgo-mode");
  const headerConfirm = request.headers.get("x-ginkgo-confirm");
  const rawMode = headerMode ?? queryMode;
  const rawConfirmRaw = headerConfirm ?? queryConfirm;
  // query/header 通道是字符串——先归一布尔语义再进 normalizeTurn（严格 === true）
  const rawConfirm =
    rawConfirmRaw === true || rawConfirmRaw === "true"
      ? true
      : rawConfirmRaw === false || rawConfirmRaw === "false"
        ? false
        : undefined;
  return normalizeTurn(rawMode, rawConfirm);
}

/** 拒绝响应的人读文案（**按实际档位分档**；reason 枚举仍是机器判定的唯一事实）。
 *  此前硬编码「Plan 模式」——Build 档的 grants 拒绝会误导用户去切模式。 */
export function describeExecutionDenial(decision: ExecutionDecision): string {
  const reasonText = decision.reason ?? "policy-missing";
  const detailText = decision.detail ? `：${decision.detail}` : "";
  if (decision.mode === "build") {
    if (decision.reason === "permission-not-granted") {
      return `当前会话处于 Build 模式，该请求因授权不足被拒（${reasonText}${detailText}）。请在应用中心对该应用执行授权（安装/更新握手物化 grants）后重试；本地开发请以 ginkgo dev（dev-link 通道）方式运行。`;
    }
    return `当前会话处于 Build 模式，该请求被执行策略拒绝（${reasonText}${detailText}）。`;
  }
  return `当前会话处于 Plan 模式，该请求被执行策略拒绝（${reasonText}${detailText}）。${BUILD_GUIDANCE}`;
}

/** 兼容别名（历史调用方；内部按 decision.mode 分档） */
export const describePlanDenial = describeExecutionDenial;

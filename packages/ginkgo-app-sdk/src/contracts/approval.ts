/**
 * L0 approval DSL 纯 JSON 收敛（TASK-119 · Q6.1 定案词汇 + 可复用 evaluator）。
 * 纯类型 + 纯规则函数：本文件不得 import 任何运行时实现（零 I/O、零宿主依赖），
 * 与 contracts/execution.ts 平级；宿主 install 校验面（appHandshake）、投影面
 * （clientProjection）与服务端执法卡（G6/G7 升格，TASK-116 之后）共用本实现，
 * 消除「宿主唯一实现」漂移与「静默退化」隐式行为。
 *
 * 契约权威：
 *   - tasks/phase0/T3.1-execution-policy-rfc.md（RFC-2）Q6.1 / §4.1 approvalRuleId 引用位
 *   - tasks/phase0/T0.3-entry-permission-mode-approval-matrix.md G6/G7（渲染层提示非服务端闸；
 *     服务端闸升格后异常必须 fail-closed 拦截——本文件 evaluator 即该口径）
 */

import type { AppToolApprovalRule } from "./client";

// ===== Q6.1 定案（approvalRuleId 词汇同一性，冻结文本见 TASK-119 报告） =====

/** 审批规则稳定 id：`ExecutionPolicy.approvalRuleId` 引用位的同一词汇（同一字符串双向可解析） */
export type ApprovalRuleId = string;

/**
 * 三形态一致 schema 的**纯 JSON 数据面**审批规则（dev / install / seed 同一形状）。
 * `AppToolApprovalRule` 去掉 `condition` 函数态后的形状——install/seed 清单与
 * 客户端投影承载的唯一合法形态；evaluator 只消费本形状。
 */
export type AppApprovalRuleJson = Omit<AppToolApprovalRule, "condition">;

// ===== 数据面求值（argsMatch JSON 判定；异常 fail-closed） =====

/** 放行（不拦截）理由 */
export type ApprovalEvalPassReason =
  | "tool-not-matched" // 规则不辖此工具（toolName 不等且非 "*"）
  | "args-field-absent" // 条件字段在本次 args 缺省 → 规则不适用（既有语义：参数缺省不拦）
  | "args-match-miss" // 数据态正则未命中 → 本次调用不属拦截范围
  | "condition-miss"; // condition 函数谓词返回假值 → 本次调用不属拦截范围（dev 形态）

/** 拦截理由（G6 升格执法后映射 ExecutionRejectionCode "approval-required" 的 detail 输入） */
export type ApprovalEvalInterceptReason =
  | "unconditional-rule" // 无任何条件声明 → 全量拦截（规则声明的本义）
  | "args-match-hit" // 数据态正则命中
  | "condition-hit" // condition 函数谓词返回真值（dev 形态；workspace 源码通道）
  | "fail-closed-invalid-pattern" // pattern 编译失败 → fail-closed（G6 反转：升格服务端闸后异常=拦截）
  | "fail-closed-invalid-rule" // 规则形状残缺（缺 toolName / argsMatch 形状非法）→ fail-closed
  | "fail-closed-condition"; // condition 函数求值抛错 → fail-closed（服务端闸口径；渲染面仍 fail-open，G6 两面）

/** 单规则求值结论：拦截与否必带一个 reason（禁止自由文本替代，F4.2 同族纪律） */
export interface ApprovalEvalDecision {
  intercept: boolean;
  reason: ApprovalEvalPassReason | ApprovalEvalInterceptReason;
  /** 人读补充（审计/遥测用；不得替代 reason 枚举） */
  detail?: string;
}

/**
 * 单规则求值（纯函数，可复用）：对一条纯 JSON 规则判定「本次工具调用是否要求人工审批」。
 *
 * 口径（G6 升格预备，T0.3）：
 * - 工具不匹配 / 条件字段缺省 → 放行（规则不适用，非放行声明）；
 * - 无条件声明 → 全量拦截（声明语义）；argsMatch 命中 → 拦截；
 * - **求值异常（非法 pattern / 形状残缺）→ fail-closed 拦截并带 reason**——
 *   与客户端渲染面 `matchesApprovalRule` 的「不拦截」是两个面（G6：审批当前是
 *   渲染层提示，异常不拦截是 UI 提示定位的正确选择；升格服务端闸后异常必须反转
 *   为拦截，本函数即服务端口径的唯一实现）。
 * - flags 仅允许 i / m / s；g / y 剥离（逐次求值不得携带 lastIndex 状态）。
 */
export function evaluateApprovalRule(
  rule: AppApprovalRuleJson,
  toolName: string,
  args: Record<string, unknown> | undefined
): ApprovalEvalDecision {
  if (!rule || typeof rule.toolName !== "string" || rule.toolName.length === 0) {
    return {
      intercept: true,
      reason: "fail-closed-invalid-rule",
      detail: "审批规则形状残缺：toolName 缺失或非字符串",
    };
  }
  if (rule.toolName !== toolName && rule.toolName !== "*") {
    return { intercept: false, reason: "tool-not-matched" };
  }

  if (rule.argsMatch) {
    if (
      typeof rule.argsMatch !== "object" ||
      typeof rule.argsMatch.field !== "string" ||
      rule.argsMatch.field.length === 0
    ) {
      return {
        intercept: true,
        reason: "fail-closed-invalid-rule",
        detail: "argsMatch 形状非法：field 必须是非空字符串",
      };
    }
    // 规则合法性先于适用性判定：pattern 非法时无论如何都不可信 → fail-closed
    const compiled = compileApprovalPattern(rule.argsMatch.pattern, rule.argsMatch.flags);
    if (!compiled.ok) {
      return {
        intercept: true,
        reason: "fail-closed-invalid-pattern",
        detail: compiled.message,
      };
    }
    const raw = args?.[rule.argsMatch.field];
    // 参数缺省 = 规则不适用（与宿主既有 `String(args.command || "")` 语义一致）
    if (raw === undefined || raw === null) {
      return { intercept: false, reason: "args-field-absent" };
    }
    return compiled.pattern.test(String(raw))
      ? { intercept: true, reason: "args-match-hit" }
      : { intercept: false, reason: "args-match-miss" };
  }

  // 无任何条件声明（condition 函数态不进 evaluator——纯 JSON 判定面）
  return { intercept: true, reason: "unconditional-rule" };
}

// ===== pattern 编译（纯规则） =====

export type PatternCompileResult =
  | { ok: true; pattern: RegExp }
  | { ok: false; message: string };

/**
 * 编译 argsMatch.pattern：剥离 g / y（逐次求值不得携带 lastIndex 状态），仅允许
 * i / m / s；编译失败返回结构化原因（调用方按形态处置：安装拒绝 / 投影丢弃 /
 * evaluator fail-closed）。**本函数是三形态一致的唯一 pattern 合法性事实来源。**
 */
export function compileApprovalPattern(
  pattern: unknown,
  flags?: unknown
): PatternCompileResult {
  if (typeof pattern !== "string" || pattern.length === 0) {
    return { ok: false, message: `pattern 必须是非空字符串（实际：${describeValue(pattern)}）` };
  }
  if (flags !== undefined && typeof flags !== "string") {
    return { ok: false, message: `flags 必须是字符串（实际：${describeValue(flags)}）` };
  }
  const sanitized = (flags ?? "").replace(/[gy]/g, "");
  if (!/^[ims]*$/.test(sanitized)) {
    return {
      ok: false,
      message: `flags 仅允许 i / m / s（g / y 自动剥离；实际残余：${sanitized || "(空)"}）`,
    };
  }
  try {
    return { ok: true, pattern: new RegExp(pattern, sanitized) };
  } catch (err: unknown) {
    return {
      ok: false,
      message: `pattern 编译失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ===== 形态审计（dev / install / seed / 投影四面的分类器） =====

/** 问题码（结构化，安装面据此拒绝；禁止自由文本替代） */
export type ApprovalRuleIssueCode =
  | "invalid-shape" // 规则形状残缺（toolName/riskLevel/title 非法）
  | "invalid-args-match" // argsMatch 形状非法或 pattern 编译失败
  | "duplicate-id" // 同一应用内 id 重复（破坏 Q6.1 双向可解析）
  | "unknown-field" // DSL 词汇外字段（warn 级：向前兼容提示，不拒绝安装）
  | "condition-not-serializable"; // 仅 condition 函数态（workspace-only deprecated；install/投影面拒绝）

export interface ApprovalRuleIssue {
  /** 规则在声明数组中的序号 */
  index: number;
  code: ApprovalRuleIssueCode;
  /** reject = 安装/升级面结构化拒绝（F4.3 不降级）；warn = 放行 + 告警 */
  severity: "reject" | "warn";
  /** 人读信息；拒绝类必附升级指引 */
  message: string;
  toolName?: string;
  ruleId?: string;
}

export interface ApprovalRuleAudit {
  /**
   * 纯 JSON 合法规则（**已剥离 condition 函数态**）：install/seed/投影面据此承载；
   * 与 evaluator 输入形状一致（AppApprovalRuleJson）。
   */
  data: AppApprovalRuleJson[];
  /** 携带 condition 函数态的规则（workspace-only deprecated）：dev 运行仍兼容，install/投影面拒绝 */
  conditionForm: Array<{ index: number; rule: AppToolApprovalRule }>;
  /** 全部问题（含 warn 级）；reject 级存在时安装面必须整体拒绝（不部分放行） */
  issues: ApprovalRuleIssue[];
}

const APPROVAL_RULE_KNOWN_FIELDS = new Set([
  "id",
  "toolName",
  "riskLevel",
  "title",
  "condition",
  "argsMatch",
  "defaultRejectFeedback",
]);

const APPROVAL_RISK_LEVELS = new Set(["info", "warning", "danger"]);

const CONDITION_FORM_GUIDANCE =
  "审批规则使用了 condition 函数形态（workspace-only deprecated）。请迁移为 argsMatch 纯 JSON 声明" +
  "（{ field, pattern, flags? }，正则匹配工具参数），否则安装/种子/投影形态无法承载同一判定" +
  "（approval DSL 已收敛纯 JSON，TASK-119 / RFC-2 Q6.1）。";

const ARGSMATCH_GUIDANCE =
  "请将 argsMatch 修正为 { field: 非空字符串, pattern: 可编译正则源, flags?: \"i\"|\"m\"|\"s\" } 后重新构建发布。";

function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "object") return Array.isArray(value) ? "array" : "object";
  return String(value);
}

function validateArgsMatchShape(
  argsMatch: unknown
): { ok: true } | { ok: false; message: string } {
  if (typeof argsMatch !== "object" || argsMatch === null || Array.isArray(argsMatch)) {
    return { ok: false, message: `argsMatch 必须是对象（实际：${describeValue(argsMatch)}）` };
  }
  const shape = argsMatch as Record<string, unknown>;
  if (typeof shape.field !== "string" || shape.field.length === 0) {
    return { ok: false, message: `field 必须是非空字符串（实际：${describeValue(shape.field)}）` };
  }
  const compiled = compileApprovalPattern(shape.pattern, shape.flags);
  if (!compiled.ok) return { ok: false, message: compiled.message };
  return { ok: true };
}

/**
 * 审批规则形态审计（四面共用的分类器，消除三份手写判定的漂移）：
 * - `data`：可进 install/seed/投影面的纯 JSON 规则（含「condition+argsMatch 并存」
 *   规则的 argsMatch 数据面——workspace 态 condition 优先仅是 dev 运行兼容语义）；
 * - `conditionForm`：仅 function 态可表达的规则（dev 保留运行；install/投影面拒绝+指引）；
 * - `issues`：结构化问题（reject 级 = 安装期拒绝不降级 F4.3）。
 *
 * 输入容忍 `unknown[]`（install 静态面 / manifest 携带的不可信数据），逐条分类不抛错。
 */
export function auditApprovalRules(
  rules: readonly unknown[] | undefined | null
): ApprovalRuleAudit {
  const audit: ApprovalRuleAudit = { data: [], conditionForm: [], issues: [] };
  if (!Array.isArray(rules)) return audit;

  const seenIds = new Map<string, number>();
  rules.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      audit.issues.push({
        index,
        code: "invalid-shape",
        severity: "reject",
        message: `审批规则必须是对象（实际：${describeValue(entry)}）`,
      });
      return;
    }
    const rule = entry as AppToolApprovalRule & Record<string, unknown>;

    for (const key of Object.keys(rule)) {
      if (!APPROVAL_RULE_KNOWN_FIELDS.has(key)) {
        audit.issues.push({
          index,
          code: "unknown-field",
          severity: "warn",
          message: `审批规则存在 DSL 词汇外字段「${key}」（已忽略；词汇冻结见 TASK-119）`,
          ...(typeof rule.toolName === "string" ? { toolName: rule.toolName } : {}),
        });
      }
    }

    if (typeof rule.toolName !== "string" || rule.toolName.length === 0) {
      audit.issues.push({
        index,
        code: "invalid-shape",
        severity: "reject",
        message: `toolName 必须是非空字符串（实际：${describeValue(rule.toolName)}）`,
      });
      return;
    }
    if (!APPROVAL_RISK_LEVELS.has(rule.riskLevel as string)) {
      audit.issues.push({
        index,
        code: "invalid-shape",
        severity: "reject",
        message: `riskLevel 必须是 "info" | "warning" | "danger"（实际：${describeValue(rule.riskLevel)}）`,
        toolName: rule.toolName,
        ...(typeof rule.id === "string" ? { ruleId: rule.id } : {}),
      });
      return;
    }
    if (typeof rule.title !== "string" || rule.title.length === 0) {
      audit.issues.push({
        index,
        code: "invalid-shape",
        severity: "reject",
        message: `title 必须是非空字符串（实际：${describeValue(rule.title)}）`,
        toolName: rule.toolName,
        ...(typeof rule.id === "string" ? { ruleId: rule.id } : {}),
      });
      return;
    }
    if (rule.argsMatch !== undefined) {
      const shape = validateArgsMatchShape(rule.argsMatch);
      if (!shape.ok) {
        audit.issues.push({
          index,
          code: "invalid-args-match",
          severity: "reject",
          message: `规则 [${rule.toolName}] argsMatch 非法：${shape.message}。${ARGSMATCH_GUIDANCE}`,
          toolName: rule.toolName,
          ...(typeof rule.id === "string" ? { ruleId: rule.id } : {}),
        });
        return;
      }
    }

    if (typeof rule.id === "string" && rule.id.length > 0) {
      const firstAtIndex = seenIds.get(rule.id);
      if (firstAtIndex !== undefined) {
        audit.issues.push({
          index,
          code: "duplicate-id",
          severity: "reject",
          message: `审批规则 id「${rule.id}」重复（首见于 #${firstAtIndex}）——id 必须在同一应用内唯一（Q6.1 双向可解析前提）`,
          toolName: rule.toolName,
          ruleId: rule.id,
        });
        return;
      }
      seenIds.set(rule.id, index);
    }

    const hasCondition = typeof rule.condition === "function";
    if (hasCondition) {
      audit.conditionForm.push({ index, rule });
      if (!rule.argsMatch) {
        // 仅 condition 函数态：install/投影面无法承载（不可序列化）→ 拒绝 + 升级指引
        audit.issues.push({
          index,
          code: "condition-not-serializable",
          severity: "reject",
          message: `规则 [${rule.toolName}] 仅携带 condition 函数态，不可序列化。${CONDITION_FORM_GUIDANCE}`,
          toolName: rule.toolName,
          ...(typeof rule.id === "string" ? { ruleId: rule.id } : {}),
        });
        return;
      }
      // condition + argsMatch 并存：数据面以 argsMatch 为权威（condition 仅 dev 运行兼容）
    }

    const { condition: _condition, ...dataFace } = rule;
    void _condition;
    audit.data.push(dataFace as AppApprovalRuleJson);
  });

  return audit;
}

// ===== Q6.1 解析原语（policy.approvalRuleId ↔ rules[].id 双向可解析） =====

/**
 * 按 `ExecutionPolicy.approvalRuleId` 解析规则（Q6.1：同一字符串双向可解析）。
 * 命中唯一规则返回之；无命中 / 规则缺 id 返回 undefined（悬空引用的执法处置
 * 归 policy evaluator 卡——TASK-116 之后，本函数只提供解析原语）。
 */
export function findApprovalRuleById(
  rules: readonly (AppToolApprovalRule | AppApprovalRuleJson)[] | undefined,
  approvalRuleId: ApprovalRuleId
): (AppToolApprovalRule | AppApprovalRuleJson) | undefined {
  if (!rules) return undefined;
  return rules.find((rule) => rule.id === approvalRuleId);
}

// ===== 工具面规则匹配（A1 工具审批门的数组级求值入口） =====

/** 工具面匹配结论：undefined = 无辖此调用的规则（规则缺席 = 门面不拦，非放行声明） */
export interface ToolApprovalMatch {
  rule: AppToolApprovalRule | AppApprovalRuleJson;
  decision: ApprovalEvalDecision;
}

/**
 * 数组级工具面匹配（first-match-wins，声明序即优先级；与渲染面 `matchesApprovalRule`
 * 的逐规则 find 同序语义）。与渲染面的**有意两面**（G6，见 evaluateApprovalRule 注释）：
 * - `condition` 函数谓词（workspace dev 形态）服务端可用 → 本函数直接求值，
 *   **异常 fail-closed**（渲染面为 fail-open——UI 提示定位的正确选择，两个面各按其位）；
 * - `condition` 存在但 args 缺省 → 与渲染面同语义：条件不可判定，落到 argsMatch
 *   JSON 面（无 argsMatch 时按 unconditional-rule 拦截）；
 * - 纯 JSON 规则直接复用 evaluateApprovalRule（内建 fail-closed，本文件唯一实现）。
 *
 * 契约注释：本函数是 A1 工具面审批门（llm 层）与未来任何服务端执法卡共用的
 * 求值入口；渲染面继续走宿主 `matchesApprovalRule`，两处不得互相替代。
 */
export function matchApprovalRuleForTool(
  rules: readonly (AppToolApprovalRule | AppApprovalRuleJson)[] | undefined,
  toolName: string,
  args: Record<string, unknown> | undefined
): ToolApprovalMatch | undefined {
  if (!rules) return undefined;
  for (const rule of rules) {
    if (rule.toolName !== toolName && rule.toolName !== "*") continue;

    const condition = (rule as AppToolApprovalRule).condition;
    if (typeof condition === "function" && args) {
      try {
        // 真值语义与渲染面一致（谓词声明为 boolean，运行期宽容 truthy）
        return condition(args)
          ? { rule, decision: { intercept: true, reason: "condition-hit" } }
          : { rule, decision: { intercept: false, reason: "condition-miss" } };
      } catch (err: unknown) {
        return {
          rule,
          decision: {
            intercept: true,
            reason: "fail-closed-condition",
            detail: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    // 纯 JSON 面（或 condition 存在但 args 缺省：条件不可判定 → 数据面裁决）
    return {
      rule,
      decision: evaluateApprovalRule(rule as AppApprovalRuleJson, toolName, args),
    };
  }
  return undefined;
}

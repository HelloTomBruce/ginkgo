/**
 * L0 ExecutionPolicy contract (protocol only — zero runtime dependencies).
 * 纯类型 + 纯规则常量：本文件不得 import 任何运行时实现（宿主 evaluator 在 L4
 * 解析授权并执行判定，O3 决策；本文件只冻结声明词汇与纯数据规则）。
 *
 * 契约权威：
 *   - tasks/phase0/T3.1-execution-policy-rfc.md（RFC-2 / TASK-113，冻结点 F6.1–F6.8）
 *   - tasks/phase0/T0.6-contract-freeze-rfc.md §5 契约四（F4.1–F4.10 已冻结地基）
 * 已定案决策引用：
 *   - DEC-1798179612172-6b8f5e（Q4.1/G10：dev-link 不得覆盖种子应用 id——种子身份不可冒充）
 *
 * server.ts 增量（AppServerContract.actionPolicies / AppActionContext.mode·execution /
 * AppHttpHandler.policy）的落位属实施卡 TASK-117/TASK-118，不在本文件内。
 */

import type { AppPermission } from "./manifest";
import type { TurnMode } from "./turn";

/** ExecutionPolicy 声明代际（F6.6：唯一合法值；词汇演进须改 RFC 并 +1） */
export const EXECUTION_POLICY_VERSION = 1;

/**
 * Explicit trust provenance — assigned by LOAD CHANNEL at registration time,
 * persisted with the registry entry. NEVER inferred from manifest fields
 * (absent permissions ≠ trusted) — F4.5 逐字冻结.
 * Maps 1:1 onto T0.3 §2 four load channels.
 *
 * 种子保护语义（DEC-1798179612172-6b8f5e 定案，F6.8 引用）：platform-seed 的
 * 豁免依据是「种子清单条目 + sha256 安装来源证明」这一可证明身份；dev-link
 * 属独立信任通道，不得覆盖种子目录 id 冒充 platform-seed（dev-link 应用须
 * 换用不同 id 注册）。trust class 由装载通道在注册时赋予，任何 manifest
 * 自声明（如自称 "trusted" 字段）一律无效——防伪造归 TASK-115 守卫执法。
 */
export type ExecutionTrustClass =
  | "platform-seed" // seeds/apps/manifest.json 条目 + sha256 安装来源证明（D2）
  | "dev-workspace" // dev 源码通道，bootstrap 静态导入唯一白名单（D3）
  | "dev-link" // GINKGO_DEV_APPS=1 显式开发者意图（独立通道，不得覆盖种子 id）
  | "third-party"; // npm 安装通道（含旧已安装包）——无豁免，未声明 = 空 grants 全剥（D1）

/** Mode gate: which turn modes may invoke this entry at all（词汇 = TurnMode 二值） */
export type ExecutionModeScope = "plan" | "build";

/**
 * Side-effect class — plan tightening reads this, not name heuristics（G4 反转）.
 * 三值语义（F6.5 判定标准的分类基础）：
 * - "read-only"  无「用户可观测」状态变更（经词汇层验证的 plan-safe 候选）；
 *                内部缓存/遥测计数等非用户可观测簿记不构成违例；
 * - "mutating"   写应用域记录 / 工作区文件 / 平台用户状态；
 * - "external"   进程外可达（任意端点网络出站 / shell / 子进程）——即使语义上
 *                是「读」（如 web_fetch）也归 external；数据源只读查询经契约二
 *                ReadOnlyQueryExecutor（F2.1 单漏斗）等平台验证只读通道时，
 *                计入 read-only 而非 external。
 */
export type ExecutionSideEffect = "read-only" | "mutating" | "external";

/** Resource constraints — server-enforced ceilings（形状骨架冻结；默认值与执行点归 TASK-114，见 RFC-2 Q6.2） */
export interface ExecutionResourceConstraints {
  timeoutMs?: number;
  maxResultBytes?: number;
  maxCallsPerTurn?: number;
}

/**
 * Pure-JSON execution policy for tool / action / http / artifact entries
 * （O3：L0 声明类型与纯规则；L4 宿主解析授权并运行单一 evaluator）。
 *
 * 词汇冻结（F6.6）：六个字段名为完整词汇，新增字段须改 RFC-2。
 * 无效声明安装期拒绝不降级（F4.3）；未知字段 / 非法枚举 / policyVersion 失配
 * 均为 policy-invalid。
 */
export interface ExecutionPolicy {
  /** 声明代际；宿主只接受 EXECUTION_POLICY_VERSION（当前 1） */
  policyVersion: typeof EXECUTION_POLICY_VERSION;
  /** Grants required to run; empty array = no permission requirement（判定：grants ⊇ requiredPermissions） */
  requiredPermissions?: AppPermission[];
  /** Modes this entry may run in; undeclared = mode-gated reject（fail-closed，F4.6） */
  modeScopes?: ExecutionModeScope[];
  /** Side-effect class — plan-safe 资格判定的必要条件之一（F6.4） */
  sideEffect: ExecutionSideEffect;
  /** References an approval rule（词汇同一性归 TASK-119，见 RFC-2 Q6.1；本卡仅冻结引用位） */
  approvalRuleId?: string;
  resources?: ExecutionResourceConstraints;
}

/**
 * Structured rejection — every deny carries exactly one code + detail
 * （F4.2 七值逐字冻结；审计与 UI「Plan 拒绝，切换 Build」引导消费同一枚举；
 * 禁止自由文本 reason 替代）。
 */
export type ExecutionRejectionCode =
  | "policy-denied" // 显式拒绝赢得优先级阶梯（平台/宿主级 deny 名单位，F4.1 第 1 级）
  | "policy-missing" // strict default-deny：未声明条目（第三方含旧包；trust 豁免见 F4.1 第 5 级）
  | "policy-invalid" // 声明未通过校验（安装期拒绝不降级 F4.3；运行期 fail-closed）
  | "mode-not-allowed" // plan 收紧：条目未声明 plan scope 或 plan-safe 资格未通过
  | "permission-not-granted" // requiredPermissions ⊄ grants（grants 权威 = apps-state 显式字段，F6.1）
  | "approval-required" // approvalRuleId 命中且无审批授予（G6/G7 升格预告，执法切换属实施卡）
  | "resource-exceeded"; // 资源约束超限

/** Server-resolved decision, surfaced to Action ctx and audit log（F4.6：应用侧唯一透出口） */
export interface ExecutionDecision {
  allowed: boolean;
  /** allowed=false 时必带七值枚举之一；allowed=true 缺省 */
  reason?: ExecutionRejectionCode;
  /** 人读补充（审计与诊断用；不得替代 reason 枚举） */
  detail?: string;
  /** Server-authoritative grant set used for this decision（来源 = apps-state grantedPermissions，F6.1） */
  grants: string[];
  trustClass: ExecutionTrustClass;
  mode?: TurnMode;
}

// ===== Q4.2 定案（F6.4/F6.5）：plan-safe 派生规则的纯数据词汇 =====

/**
 * 写能力权限词汇（F6.5 词汇层验证的唯一事实）：
 * 「read-only」声明的 requiredPermissions 与本集合相交 = 声明自相矛盾。
 * 执法：非豁免通道 install/升级期 policy-invalid 拒绝（F4.3）；豁免通道
 * （platform-seed/dev-workspace/dev-link）安装期可放行（F4.1 第 5 级豁免
 * missing/invalid 两级），但 plan 档资格判定仍执行本校验——trust 豁免的是
 * 「剥离」，不是「plan 门槛」（F6.8）。
 * app.storage 归入写能力：ctx.storage 是读写持久化通道，保守计入。
 */
export const EXECUTION_WRITE_CAPABLE_PERMISSIONS = [
  "workspace.write",
  "shell.execute",
  "network.outbound",
  "app.storage",
  // A3：MCP 工具面可触达外部系统变更（写类 MCP 源），保守计入写能力
  "mcp.tools",
] as const satisfies readonly AppPermission[];

export type ExecutionWriteCapablePermission = (typeof EXECUTION_WRITE_CAPABLE_PERMISSIONS)[number];

/**
 * 只读能力权限词汇（F6.5）：plan-safe 资格里 read-only 声明可携带的权限子集。
 * datasources.read = 经契约二只读执行器通道（F2.1）的查询授权；mcp.access =
 * 只读目录（listTools 元数据）。
 */
export const EXECUTION_READ_CAPABLE_PERMISSIONS = [
  "datasources.read",
  "workspace.read",
  "mcp.access",
] as const satisfies readonly AppPermission[];

export type ExecutionReadCapablePermission = (typeof EXECUTION_READ_CAPABLE_PERMISSIONS)[number];

/**
 * AppHttpHandler.scope 旧词汇（F4.8：死字段→活字段过渡，保留一个发布周期
 * 类型兼容，deprecated；宿主活化后作为 policy 缺省时的糖映射输入）。
 */
export type LegacyHttpScope = "direct" | "plan" | "execute";

/**
 * Legacy scope → ExecutionPolicy 糖映射（F4.8 逐字冻结的纯数据形式）：
 * - "plan"    → { modeScopes:["plan"], sideEffect:"read-only" }
 * - "execute" → { modeScopes:["build"] }
 * - "direct"  → 无映射：plan 档等同未声明（拒绝，fail-closed 无缝隙，D2）；
 *               build 档按 grants 判定（direct 不构成 Plan 旁路）。
 * policy 存在时糖映射整体失效（policy 优先，F4.8）；两者并存非错误（校验不拒）。
 */
export const LEGACY_HTTP_SCOPE_SUGAR: Readonly<
  Record<Exclude<LegacyHttpScope, "direct">, Partial<ExecutionPolicy>>
> = {
  plan: { modeScopes: ["plan"], sideEffect: "read-only" },
  execute: { modeScopes: ["build"] },
} as const;

/** actionName → ExecutionPolicy 映射（F4.9；词汇镜像 server.toolPermissions——server.ts 增量落位归 TASK-117） */
export type AppActionExecutionPolicies = Record<string, ExecutionPolicy>;

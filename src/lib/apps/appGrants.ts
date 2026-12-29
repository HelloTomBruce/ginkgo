import type { ExecutionTrustClass } from "@ginkgolab/app-sdk";
import {
  GRANTS_FIELD_KEYS,
  loadAppsState,
  mutateAppsState,
} from "./appStateStore";
import type {
  AppGrantsState,
  AppGrantsWriteSource,
  AppRuntimeStateEntry,
} from "./appStateStore";

/**
 * grants 状态模型推导与迁移（RFC-2 §6，TASK-114；权威 = apps-state 显式字段）。
 *
 * 职责边界：
 *   - 本模块只做 grants 字段的**推导、落盘与读取**——trust 判定归 TASK-115
 *     （本模块仅如实记录 `sourceChannel`），evaluator 执法归 TASK-116
 *     （`readAppGrants` 是它未来唯一读取源）；
 *   - 刻意不 import pluginTree/appUpdater/registry——盘上包版本（F5.3 代际真值）
 *     由调用方读取后经 `diskVersion` 传入，避免与更新编排互相成环；
 *   - 原子性：全部写入经 `mutateAppsState` → `writeJsonAtomic`（临时文件 → fsync
 *     → rename），中途失败旧态完好、可重试（迁移幂等）。
 *
 * 契约锚点：
 *   - F6.1 权威面 = `grantedPermissions`；拒绝「grants 缺失回落 manifest」兼容分支；
 *   - F6.2 四情形推导表（增=并集 / 删=∩ 新声明即时 revoke 不继承 union /
 *     移除声明=fullAccess 通配落痕 / 旧状态缺失=audit 引导推导或空集 fail-closed）；
 *   - F6.3 代际配对（grantsVersion 与包版本同次落盘）+ 失配 fail-safe 重推导。
 */

/** evaluator 视角的规范化 grants 读视图（TASK-116 未来消费的唯一形状） */
export interface AppGrantsView {
  /** true = 全权通配（一切权限要求放行；grantedPermissions 语义上为通配） */
  fullAccess: boolean;
  /**
   * 有限授权集（fullAccess=false 时的权威集合；[] = 全剥，D1 fail-closed）。
   * 未物化的迁移窗口内按情形 4 内存引导（audit 优先，无 audit → 空集），
   * **绝不回落 manifest 声明**（F6.1）。
   */
  grantedPermissions: string[];
  grantsVersion?: string;
  sourceChannel?: ExecutionTrustClass;
  grantsSource?: AppGrantsWriteSource;
  grantsUpdatedAt?: string;
}

/** 更新握手前置判定结论（409 触发面；commit 前调用，盘上零变化） */
export type UpdateHandshakeVerdict =
  | { ok: true }
  | {
      ok: false;
      code: "permissions_required" | "full_access_required";
      /** code=permissions_required 时 = 需要用户确认的新增权限 */
      requiredPermissions: string[];
    };

// ========== 纯推导（无 IO，全部可单测） ==========

/**
 * 安装成功（握手已确认，RFC-2 F6.1/F6.3）→ 下一代 grants 字段。
 *
 * 有限声明：grants = 声明 ∪ 本次确认（握手段 5 保证声明 ⊆ 确认；确认中超出
 * 声明的项为用户显式授权，如实入集）。空声明 + fullAccess 确认 → 全权通配落痕
 * （grantedPermissions 缺席 + fullAccess=true）。**声明非空时忽略 fullAccess
 * 标志**（finite 授权优先，防止调用方误传通配确认造成意外扩权）。
 */
export function buildInstallGrants(input: {
  declaredPermissions: readonly string[];
  acknowledgedPermissions?: readonly string[];
  acknowledgedFullAccess?: boolean;
  /** 包版本（F5.3 代际真值；manifest.version 经安装期版本身份校验与盘上一致） */
  packageVersion?: string;
  sourceChannel?: ExecutionTrustClass;
}): AppGrantsState {
  const { declaredPermissions, acknowledgedPermissions, packageVersion, sourceChannel } = input;
  // 全权通配落痕（W3-L1）：声明为空且用户已确认完整访问权
  if (declaredPermissions.length === 0 && input.acknowledgedFullAccess === true) {
    return {
      ...(packageVersion !== undefined ? { grantsVersion: packageVersion } : {}),
      fullAccess: true,
      ...(sourceChannel ? { sourceChannel } : {}),
      grantsSource: "install",
      grantsUpdatedAt: new Date().toISOString(),
    };
  }
  // 有限授权：声明 ∪ 确认（去重；声明序在前保持稳定）
  const union = Array.from(
    new Set([...declaredPermissions, ...(acknowledgedPermissions ?? [])])
  );
  return {
    ...(packageVersion !== undefined ? { grantsVersion: packageVersion } : {}),
    grantedPermissions: union,
    ...(sourceChannel ? { sourceChannel } : {}),
    grantsSource: "install",
    grantsUpdatedAt: new Date().toISOString(),
  };
}

/**
 * 更新握手前置判定（RFC-2 §6.2 四情形的 409 触发面；基线 = grants 权威字段）。
 *
 * 判定序：
 *   1. prior 已全权通配 → 直接放行（通配覆盖一切声明变化，不重复确认）；
 *   2. 情形 3（移除声明：audit 旧声明代理非空且 next=[]）→ full_access_required，
 *      除非显式确认（audit 是「旧声明非空」的既有代理，触发条件与现状零变化）；
 *   3. 情形 1（增：next ⊄ grants ∪ ack）→ permissions_required 列 delta；
 *   4. 其余（含情形 2 收缩）→ 放行（收缩不放权，无需确认）。
 *
 * 前置条件：priorGrants 已物化（更新流程先经 ensureAppGrantsMaterialized）。
 */
export function evaluateUpdateHandshake(input: {
  priorGrants: AppGrantsState;
  /** audit permissions 快照（旧声明代理 + 历史并集；键语义零变化，F6.1） */
  auditPermissions: readonly string[];
  nextPermissions: readonly string[];
  acknowledgedPermissions?: readonly string[];
  acknowledgedFullAccess?: boolean;
}): UpdateHandshakeVerdict {
  const { priorGrants, auditPermissions, nextPermissions } = input;
  // 通配已覆盖一切：任何声明变化（含新增/收缩）无需再确认
  if (priorGrants.fullAccess === true) return { ok: true };
  // 情形 3：有限权限 → 本机完整访问权的升级，必须显式确认
  if (
    auditPermissions.length > 0 &&
    nextPermissions.length === 0 &&
    input.acknowledgedFullAccess !== true
  ) {
    return { ok: false, code: "full_access_required", requiredPermissions: [] };
  }
  // 情形 1：未经基线（grants ∪ 本次确认）覆盖的新增权限 → 409 列 delta
  const baseline = new Set([
    ...(priorGrants.grantedPermissions ?? []),
    ...(input.acknowledgedPermissions ?? []),
  ]);
  const delta = nextPermissions.filter((p) => !baseline.has(p));
  if (delta.length > 0) {
    return { ok: false, code: "permissions_required", requiredPermissions: delta };
  }
  return { ok: true };
}

/**
 * 更新成功（commit 之后，RFC-2 §6.2 推导 + F6.3 代际成对）→ 下一代 grants 字段。
 *
 * 统一编码（覆盖四情形）：
 *   - 情形 3 确认（next=[] + acknowledgedFullAccess）→ fullAccess=true +
 *     grantedPermissions 清空（通配落痕，audit 保留末次有限集供追溯）；
 *   - prior 通配 → 保持通配（显式全权确认不因声明变化回缩——收缩不放权；
 *     本方向 RFC-2 未逐字冻结，见交付报告待裁决项）；
 *   - 有限授权：grants' = (grants ∪ ack) ∩ next —— 增=基线 ∪ 确认（情形 1）、
 *     删=∩ 新声明即时 revoke 不继承 union（情形 2）、收缩+新增混合一并处理
 *     （被移除权限立即失效，被确认新增即时生效）。
 */
export function applyUpdateGrants(input: {
  priorGrants: AppGrantsState;
  nextPermissions: readonly string[];
  acknowledgedPermissions?: readonly string[];
  acknowledgedFullAccess?: boolean;
  /** 目标包版本（grantsVersion 与包代际成对写入，F6.3.1） */
  targetVersion: string;
  sourceChannel?: ExecutionTrustClass;
}): AppGrantsState {
  const { priorGrants, nextPermissions, targetVersion, sourceChannel } = input;
  const stamp = (): Pick<AppGrantsState, "grantsSource" | "grantsUpdatedAt"> => ({
    grantsSource: "update",
    grantsUpdatedAt: new Date().toISOString(),
  });
  // 情形 3：移除声明 + 显式全权确认 → 通配落痕
  if (nextPermissions.length === 0 && input.acknowledgedFullAccess === true) {
    return {
      grantsVersion: targetVersion,
      fullAccess: true,
      ...(sourceChannel ? { sourceChannel } : {}),
      ...stamp(),
    };
  }
  // prior 通配 → 保持通配（grantsVersion 随包代际推进，配对不断链）
  if (priorGrants.fullAccess === true) {
    return {
      grantsVersion: targetVersion,
      fullAccess: true,
      ...(sourceChannel ? { sourceChannel } : {}),
      ...stamp(),
    };
  }
  // 有限授权：(grants ∪ ack) ∩ next——增（并集）与删（即时 revoke）统一编码
  const nextSet = new Set(nextPermissions);
  const granted = Array.from(
    new Set([
      ...(priorGrants.grantedPermissions ?? []),
      ...(input.acknowledgedPermissions ?? []),
    ])
  ).filter((p) => nextSet.has(p));
  return {
    grantsVersion: targetVersion,
    grantedPermissions: granted,
    ...(sourceChannel ? { sourceChannel } : {}),
    ...stamp(),
  };
}

/**
 * 情形 4（RFC-2 §6.2）：grants 字段缺席 / 代际失配时的引导推导。
 * ① audit 留痕存在 → grants = audit.permissions（一次性引导）；
 * ② audit 也缺席 → grants = []（D1 空集 fail-closed；platform-seed/dev 通道
 *    照实记录空集，剥离豁免由 trust 接管——F6.8，归 TASK-115）。
 * **绝不读取 manifest 声明**（F6.1：拒绝「缺失回落 manifest」兼容分支）。
 */
export function deriveBootstrapGrants(input: {
  auditPermissions: readonly string[] | undefined;
  diskVersion?: string;
  sourceChannel?: ExecutionTrustClass;
}): AppGrantsState {
  const { auditPermissions, diskVersion, sourceChannel } = input;
  const derived =
    auditPermissions && auditPermissions.length > 0 ? [...auditPermissions] : [];
  return {
    ...(diskVersion !== undefined ? { grantsVersion: diskVersion } : {}),
    grantedPermissions: derived,
    ...(sourceChannel ? { sourceChannel } : {}),
    grantsSource: "bootstrap-derive",
    grantsUpdatedAt: new Date().toISOString(),
  };
}

/** 条目是否已物化 grants（权威字段或代际至少其一在场） */
export function hasMaterializedGrants(
  entry: AppRuntimeStateEntry | undefined
): boolean {
  const e = entry ?? {};
  return (
    e.grantsVersion !== undefined ||
    e.grantedPermissions !== undefined ||
    e.fullAccess !== undefined
  );
}

// ========== 落盘与读取（经 appStateStore 原子写） ==========

/** 单应用 grants 字段写入（replaceGrants=true 时先清旧代际，杜绝残留） */
async function writeGrants(
  appId: string,
  patch: AppGrantsState,
  options?: { replaceGrants?: boolean }
): Promise<void> {
  await mutateAppsState((state) => {
    const base = state.apps[appId] ?? {};
    const next: AppRuntimeStateEntry = { ...base };
    if (options?.replaceGrants) {
      // 情形 4 推导产出完整新一代 grants：旧代际字段（含失配的 fullAccess/
      // grantedPermissions）整体出局，非 grants 运行态字段（seedVersion/
      // installSource/audit permissions/envCheckSnapshot）原样保留
      for (const key of GRANTS_FIELD_KEYS) {
        delete (next as Record<string, unknown>)[key];
      }
    }
    state.apps[appId] = { ...next, ...patch, grantsUpdatedAt: new Date().toISOString() };
  });
}

/** 读视图规范化（纯函数）：通配 / 有限 / 未物化（情形 4 内存引导）三态 */
export function resolveGrantsView(
  entry: AppRuntimeStateEntry | undefined
): AppGrantsView {
  const e = entry ?? {};
  const meta = {
    grantsVersion: e.grantsVersion,
    sourceChannel: e.sourceChannel,
    grantsSource: e.grantsSource,
    grantsUpdatedAt: e.grantsUpdatedAt,
  };
  if (e.fullAccess === true) {
    return { fullAccess: true, grantedPermissions: [], ...meta };
  }
  if (e.grantedPermissions !== undefined) {
    return { fullAccess: false, grantedPermissions: [...e.grantedPermissions], ...meta };
  }
  // 未物化（迁移窗口）：情形 4 内存引导——audit 优先，无 audit → 空集 fail-closed。
  // 绝不回落 manifest 声明（F6.1）：本函数的输入只有 apps-state 条目。
  const derived = e.permissions?.length ? [...e.permissions] : [];
  return {
    fullAccess: false,
    grantedPermissions: derived,
    ...meta,
    // audit 引导视图标记为 bootstrap-derive（覆盖 meta 中的缺席值）
    ...(derived.length > 0 ? { grantsSource: "bootstrap-derive" as const } : {}),
  };
}

/** evaluator 未来唯一读取源（TASK-116 消费；纯读，零写入副作用） */
export async function readAppGrants(appId: string): Promise<AppGrantsView> {
  const state = await loadAppsState();
  return resolveGrantsView(state.apps[appId]);
}

/** 原始条目读取（需要 raw 形态的消费方，如 resolveMcpToolFace 的 legacy 物化判定） */
export async function readAppGrantsEntry(
  appId: string
): Promise<AppRuntimeStateEntry | undefined> {
  const state = await loadAppsState();
  return state.apps[appId];
}

// ========== 启动期复核与迁移（RFC-2 §6.2 启动期复核 / §6.3 失配 fail-safe） ==========

export interface GrantsReconcileResult {
  /** 是否发生写入（false = 代际配对健康，零写入——迁移幂等的判据） */
  written: boolean;
  /** 触发原因（一次性迁移信号 / 审计） */
  reason?: "grants-absent" | "version-mismatch" | "version-stamped";
}

/**
 * 启动期 grants 复核（幂等；调用方=registerInstalledApps，逐应用装载后调用）。
 *
 *   - grants 缺席（旧版安装的应用首读迁移 / state 文件损坏重建）→ 情形 4
 *     audit 引导推导，一次性物化（`grantsSource:"bootstrap-derive"`）；
 *   - grantsVersion ≠ 盘上版本（commit 后 replaceAppState 前崩溃窗口等）→
 *     F6.3.2 fail-safe：按情形 4 重推导，不静默沿用失配 grants、不回落 manifest；
 *   - 权威字段在场而代际缺失（外部编辑/历史半写）→ 只补章 grantsVersion
 *     （配对修复），不推翻已确认集合；
 *   - 代际配对健康 → 零写入。
 *
 * diskVersion 缺席（盘上 package.json 不可读）时不动 state——下次装配重试。
 */
export async function reconcileAppGrants(input: {
  appId: string;
  /** 盘上 package.json 版本（F5.3 代际真值；由调用方读取传入） */
  diskVersion?: string;
  sourceChannel?: ExecutionTrustClass;
}): Promise<GrantsReconcileResult> {
  const { appId, diskVersion, sourceChannel } = input;
  const state = await loadAppsState();
  const entry = state.apps[appId] ?? {};
  if (!hasMaterializedGrants(entry)) {
    if (diskVersion === undefined) return { written: false };
    await writeGrants(
      appId,
      deriveBootstrapGrants({
        auditPermissions: entry.permissions,
        diskVersion,
        sourceChannel,
      }),
      { replaceGrants: true }
    );
    return { written: true, reason: "grants-absent" };
  }
  if (
    entry.grantsVersion !== undefined &&
    diskVersion !== undefined &&
    entry.grantsVersion !== diskVersion
  ) {
    await writeGrants(
      appId,
      deriveBootstrapGrants({
        auditPermissions: entry.permissions,
        diskVersion,
        sourceChannel,
      }),
      { replaceGrants: true }
    );
    return { written: true, reason: "version-mismatch" };
  }
  if (
    entry.grantsVersion === undefined &&
    diskVersion !== undefined &&
    (entry.grantedPermissions !== undefined || entry.fullAccess !== undefined)
  ) {
    await writeGrants(appId, { grantsVersion: diskVersion });
    return { written: true, reason: "version-stamped" };
  }
  return { written: false };
}

/**
 * 更新握手前的 grants 基线（RFC-2 §6.2：基线从 audit 换为 grants 字段）。
 * 已物化 → 原样返回（零 IO）；缺席 → 情形 4 引导推导 + 一次性落盘
 * （写失败 → 内存基线兜底并留痕，成功路径的 F6.3 代际写入会补章）。
 */
export async function ensureAppGrantsMaterialized(input: {
  appId: string;
  runtimeState: AppRuntimeStateEntry;
  diskVersion?: string;
  sourceChannel?: ExecutionTrustClass;
}): Promise<AppGrantsState> {
  const { appId, runtimeState, diskVersion, sourceChannel } = input;
  if (hasMaterializedGrants(runtimeState)) {
    const {
      grantsVersion,
      grantedPermissions,
      fullAccess,
      sourceChannel: channel,
      grantsSource,
      grantsUpdatedAt,
    } = runtimeState;
    return {
      ...(grantsVersion !== undefined ? { grantsVersion } : {}),
      ...(grantedPermissions !== undefined ? { grantedPermissions } : {}),
      ...(fullAccess !== undefined ? { fullAccess } : {}),
      ...(channel !== undefined ? { sourceChannel: channel } : {}),
      ...(grantsSource !== undefined ? { grantsSource } : {}),
      ...(grantsUpdatedAt !== undefined ? { grantsUpdatedAt } : {}),
    };
  }
  const derived = deriveBootstrapGrants({
    auditPermissions: runtimeState.permissions,
    diskVersion,
    sourceChannel,
  });
  try {
    await writeGrants(appId, derived, { replaceGrants: true });
    console.warn(
      `[grants] 情形 4 引导推导（一次性迁移信号）：应用 [${appId}] 由 audit 留痕物化 grants` +
        `（grantsSource=bootstrap-derive, ${
          derived.grantedPermissions?.length
            ? `${derived.grantedPermissions.length} 项`
            : "空集 fail-closed"
        }）`
    );
  } catch (err: unknown) {
    console.warn(
      `[grants] 引导推导落盘失败（内存基线兜底，代际写入时重试）: 应用 [${appId}]`,
      err instanceof Error ? err.message : String(err)
    );
  }
  return derived;
}

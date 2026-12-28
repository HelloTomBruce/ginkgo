import fs from "node:fs/promises";
import { getAppsStateFile, writeJsonAtomic } from "@/lib/storagePaths";
import type { ExecutionTrustClass } from "@ginkgolab/app-sdk";
import type { AppConfigEntry } from "./registry";
import { loadAppsConfig, saveAppsConfig, withAppsConfigLock } from "./appConfigServer";

/**
 * 应用运行态状态存储（`<root>/data/apps-state.json`，D2 状态/配置分离）。
 *
 * **职责边界**（docs/architecture-debt-remediation-plan.md §3）：
 *   - `config/apps.json` = 纯声明（id/name/package/enabled/seeded）——用户可备份、
 *     可贴 issue、可手改；
 *   - 本文件 = 纯运行态（seedVersion 幂等游标、envCheckSnapshot 审计快照、
 *     installSource/permissions 审计留痕、grants 运行时授权权威面）——机器推进，
 *     随存储根走。grants 字段族（RFC-2 §6.1，TASK-114）是 evaluator 唯一读取源，
 *     与 audit-only `permissions` 双轨并存（F6.1），推导与迁移逻辑见 appGrants.ts。
 *
 * 为什么要分家：seedVersion 随每次种子推进、快照随安装写入——它们住在声明配置里
 * 时，seeds 投影必须靠**黑名单剥离**防止本机状态烘进发布包（黑名单的失败模式是
 * 「忘登记 → 静默泄漏」）。分家后投影改为**白名单**（少带 = 测试红；多带不可能），
 * `scripts/seed-projection.mjs` 的 RUNTIME_ONLY_FIELDS 已随之删除。
 *
 * 兼容读窗口（一个版本）：历史版本把运行态写在 config 条目上。本模块的读取
 * 全部走 `getAppRuntimeState` / `mergeAppStateIntoEntries`——state 优先，
 * config 条目残留字段兜底；bootstrap 启动期的 `migrateRuntimeFieldsToState`
 * 会把残留一次性搬进来并清空 config 侧（幂等）。
 */

/** config 条目上的运行态字段全集（迁移与白名单投影的共同事实来源） */
export const RUNTIME_FIELD_KEYS = [
  "seedVersion",
  "envCheckSnapshot",
  "installSource",
  "permissions",
] as const;

export type AppRuntimeFieldKey = (typeof RUNTIME_FIELD_KEYS)[number];

// ========== grants 状态模型（RFC-2 §6.1 schema 草案，TASK-114 落位） ==========

/**
 * grants 状态字段全集（展示投影的事实来源）。
 *
 * 为什么不并入 `RUNTIME_FIELD_KEYS`：那四个键是 config 条目上的**历史**运行态
 * 字段（D2 分家前的遗留形态，registry.ts 的 AppConfigEntry 镜像承载迁移与
 * 兼容读窗口）——grants 是全新键族，从未写在 config 上，无需 config 侧迁移/
 * 兜底循环；展示投影经本常量在 `mergeAppStateIntoEntries` 单独并入。
 */
export const GRANTS_FIELD_KEYS = [
  "grantsVersion",
  "grantedPermissions",
  "fullAccess",
  "sourceChannel",
  "grantsSource",
  "grantsUpdatedAt",
] as const;

export type AppGrantsFieldKey = (typeof GRANTS_FIELD_KEYS)[number];

/** grants 最后写入来源（审计；RFC-2 §6.1） */
export type AppGrantsWriteSource =
  | "install"
  | "update"
  | "bootstrap-derive"
  | "rollback-restore";

/**
 * RFC-2 §6.1 schema 草案：宿主内部形状（**不进 app-sdk L0**，RFC §1.1）。
 *
 * 权威面语义（F6.1）：`grantedPermissions` 是用户确认的运行时授权集合——
 * evaluator（TASK-116）唯一读取源；`manifest.permissions` 回归纯声明面。
 * audit-only `permissions` 快照保留现状（键名/语义/写点零变化），两轨并存：
 * 「曾经确认过什么」（audit 历史并集）与「当前授权什么」（grants）分离
 * （RFC-2 §6.2 情形 2 审计列）。
 */
export interface AppGrantsState {
  /**
   * grants 代际 = 绑定的包版本（package.json 事实，F5.3）。
   * 与包代际**成对写入**（F6.3.1：同一 `replaceAppState` 调用内落盘，原子）；
   * 启动期发现 grantsVersion ≠ 盘上版本 → 情形 4 重推导 + 一次性迁移信号，
   * 不静默沿用失配 grants（`appGrants.ts` reconcileAppGrants）。
   */
  grantsVersion?: string;
  /**
   * 用户确认的运行时授权集合（权威面；evaluator 唯一读取源，F6.1）。
   * undefined + fullAccess=true = 全权通配（一切权限要求放行）。
   * 第三方通道 grants=[] = 全剥（D1，fail-closed）；platform-seed/dev 通道
   * 照实记录但不参与剥离判定（F6.8——trust 豁免面归 TASK-115，本卡只记录通道）。
   */
  grantedPermissions?: string[];
  /**
   * 「未声明权限 = 本机完整访问权」的显式确认（RFC-2 §6.2 情形 3 / 安装 W3-L1）。
   * 现状该确认零持久化（RFC-2 §2 A5 全仓零痕迹）——本字段首次补上落痕。
   */
  fullAccess?: boolean;
  /** 装载通道留痕（词汇 = L0 ExecutionTrustClass 四值；豁免判定归 TASK-115） */
  sourceChannel?: ExecutionTrustClass;
  /** grants 最后写入来源（审计） */
  grantsSource?: AppGrantsWriteSource;
  /** grants 最后写入时间（审计） */
  grantsUpdatedAt?: string;
}

/** 运行态字段值类型（历史 config 字段 + grants 权威字段族的并集） */
export type AppRuntimeStateEntry = Pick<AppConfigEntry, AppRuntimeFieldKey> &
  AppGrantsState & {
    /** 最后写入时间（审计） */
    updatedAt?: string;
  };

export interface AppsStateFile {
  version: 1;
  apps: Record<string, AppRuntimeStateEntry>;
}

export function getAppsStatePath(): string {
  return getAppsStateFile();
}

function emptyState(): AppsStateFile {
  return { version: 1, apps: {} };
}

function isAppsStateFile(value: unknown): value is AppsStateFile {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AppsStateFile).apps === "object" &&
    (value as AppsStateFile).apps !== null
  );
}

/** 读取状态文件（不存在/损坏 → 空态：运行态可由种子/安装流重建，不做备份协议） */
export async function loadAppsState(): Promise<AppsStateFile> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(getAppsStateFile(), "utf-8"));
    return isAppsStateFile(parsed) ? parsed : emptyState();
  } catch {
    return emptyState();
  }
}

export async function saveAppsState(state: AppsStateFile): Promise<void> {
  await writeJsonAtomic(getAppsStateFile(), state);
}

// ========== 进程内互斥（与 appConfigServer 同款 Promise 链） ==========

let stateLockChain: Promise<unknown> = Promise.resolve();

export async function withAppsStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = stateLockChain.then(fn, fn);
  stateLockChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** 单次读-改-写（带锁） */
export async function mutateAppsState(
  mutate: (state: AppsStateFile) => void | Promise<void>
): Promise<AppsStateFile> {
  return withAppsStateLock(async () => {
    const state = await loadAppsState();
    await mutate(state);
    await saveAppsState(state);
    return state;
  });
}

/** 合并写入单应用运行态（patch 键覆盖、updatedAt 自动盖章） */
export async function upsertAppState(
  appId: string,
  patch: Omit<AppRuntimeStateEntry, "updatedAt">
): Promise<void> {
  await mutateAppsState((state) => {
    const base = state.apps[appId] ?? {};
    state.apps[appId] = { ...base, ...patch, updatedAt: new Date().toISOString() };
  });
}

/** 整体替换单应用运行态（评审 R2：安装/更新写全量审计，杜绝上一版本残留字段） */
export async function replaceAppState(
  appId: string,
  patch: Omit<AppRuntimeStateEntry, "updatedAt">
): Promise<void> {
  await mutateAppsState((state) => {
    state.apps[appId] = { ...patch, updatedAt: new Date().toISOString() };
  });
}

/** 删除单应用运行态（评审 R2：卸载清审计，杜绝同 id 重装继承旧留痕） */
export async function removeAppState(appId: string): Promise<void> {
  await mutateAppsState((state) => {
    delete state.apps[appId];
  });
}

/**
 * 单应用运行态读取（兼容窗口）：state 文件优先；config 条目残留字段兜底——
 * 仅当 configEntry.id === appId（防错配兜底）。bootstrap 迁移完成后 config 侧
 * 已干净，兜底仅覆盖「迁移前首启」与「用户手工还原旧 config」两种窗口场景。
 */
export async function getAppRuntimeState(
  appId: string,
  configEntry?: AppConfigEntry
): Promise<AppRuntimeStateEntry> {
  const state = await loadAppsState();
  const fromState = state.apps[appId] ?? {};
  const merged: AppRuntimeStateEntry = { ...fromState };
  const entry = configEntry?.id === appId ? configEntry : undefined;
  for (const key of RUNTIME_FIELD_KEYS) {
    if (merged[key] === undefined && entry?.[key] !== undefined) {
      (merged as Record<string, unknown>)[key] = entry[key];
    }
  }
  return merged;
}

/**
 * 批量投影：把运行态合并进 config 条目（展示面用——/api/apps 响应、诊断输出）。
 * 返回新数组，不修改入参。合并优先级同 getAppRuntimeState（state 优先）。
 */
export async function mergeAppStateIntoEntries<
  T extends { id: string } & Partial<Pick<AppConfigEntry, AppRuntimeFieldKey>>,
>(entries: readonly T[]): Promise<Array<T & AppRuntimeStateEntry>> {
  const state = await loadAppsState();
  return entries.map((entry) => {
    const fromState = state.apps[entry.id] ?? {};
    const merged = { ...entry } as T & AppRuntimeStateEntry;
    // 历史 config 运行态字段（state 优先，config 条目兜底）
    for (const key of RUNTIME_FIELD_KEYS) {
      if (merged[key] === undefined && fromState[key] !== undefined) {
        (merged as Record<string, unknown>)[key] = fromState[key];
      }
    }
    // grants 权威字段族（只来自 state——config 上从未存在 grants 键）
    const target = merged as Record<string, unknown>;
    const source = fromState as Record<string, unknown>;
    for (const key of GRANTS_FIELD_KEYS) {
      if (target[key] === undefined && source[key] !== undefined) {
        target[key] = source[key];
      }
    }
    return merged;
  });
}

/** 条目是否携带任一运行态字段（迁移判定） */
export function hasRuntimeFields(entry: AppConfigEntry): boolean {
  return RUNTIME_FIELD_KEYS.some((key) => entry[key] !== undefined);
}

export interface RuntimeFieldMigrationReport {
  /** 搬进 state 的应用数 */
  migratedApps: number;
  /** 搬进的字段数 */
  migratedFields: number;
}

/**
 * 启动期一次性迁移（幂等）：config 条目上的运行态字段 → state 文件，
 * 并把 config 清洗为纯声明。规则：
 *   - state 已有的键**不被 config 旧值覆盖**（state 是新事实来源，更新）；
 *   - config 侧字段一律删除（无论是否搬动）；
 *   - 全程持 apps config 锁，与安装/启停写路径互斥。
 *
 * 调用时机：bootstrap 步骤 1 之后（dev/第三方载入之前）。种子预装在 bootstrap
 * **之前**运行（CLI 首启），其写路径自带 clean-as-you-write，不需要等本迁移。
 */
export async function migrateRuntimeFieldsToState(): Promise<RuntimeFieldMigrationReport> {
  return withAppsConfigLock(async () => {
    const config = await loadAppsConfig();
    const targets = config.apps.filter(hasRuntimeFields);
    if (targets.length === 0) {
      return { migratedApps: 0, migratedFields: 0 };
    }

    let migratedFields = 0;
    await mutateAppsState((state) => {
      for (const entry of targets) {
        const base = state.apps[entry.id] ?? {};
        const next: AppRuntimeStateEntry = { ...base };
        for (const key of RUNTIME_FIELD_KEYS) {
          const value = entry[key];
          if (value === undefined) continue;
          if (next[key] === undefined) {
            // 逐键写入（键联合的索引访问会产生交叉类型，走 Record 中转）
            (next as Record<string, unknown>)[key] = value;
            migratedFields += 1;
          }
        }
        next.updatedAt = new Date().toISOString();
        state.apps[entry.id] = next;
      }
    });

    // 清洗 config 侧（迁移语义：运行态字段从声明面消失）
    await saveAppsConfig({
      ...config,
      apps: config.apps.map((entry) => {
        if (!hasRuntimeFields(entry)) return entry;
        const next = { ...entry };
        for (const key of RUNTIME_FIELD_KEYS) {
          delete (next as Record<string, unknown>)[key];
        }
        return next;
      }),
    });

    return { migratedApps: targets.length, migratedFields };
  });
}

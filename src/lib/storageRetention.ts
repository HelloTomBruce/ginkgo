import fs from "node:fs/promises";
import path from "node:path";
import { getWorkspacesRootDir } from "@/lib/storagePaths";

/**
 * 存储保留策略（批次 E，W5d）：按时间/数量清理工作区沙箱（磁盘大头）。
 *
 * 配置：`<存储根>/config/storage.json`（可选，缺省全不清理——行为零变更）：
 *   { "workspaces": { "maxAgeDays": 90, "maxCount": 200 } }
 *
 * 语义：
 * - 只清理**沙箱型**工作区记录与目录（`ws_*` 且非默认工作区）；用户显式挂载的
 *   外部目录（有 path 字段）**永不删除**——那是用户自己的目录；
 * - 默认工作区（ws_default）永不清；
 * - dryRun 只返回计划，不动任何文件（`ginkgo doctor` 与启动日志预览用）。
 */

export interface RetentionConfig {
  workspaces?: { maxAgeDays?: number; maxCount?: number };
}

export interface RetentionPlanItem {
  id: string;
  name: string;
  reason: string;
  /** 将被删除的沙箱目录（无 path 的沙箱型才有） */
  sandboxDir?: string;
}

export interface RetentionPlan {
  items: RetentionPlanItem[];
  /** 记录文件将被删除的数量（沙箱目录随之移除） */
}

const DEFAULTS: RetentionConfig = {};

export async function readRetentionConfig(
  configDir: string
): Promise<RetentionConfig> {
  try {
    const raw = await fs.readFile(path.join(configDir, "storage.json"), "utf-8");
    const parsed = JSON.parse(raw) as RetentionConfig;
    return { ...DEFAULTS, ...parsed };
  } catch {
    return DEFAULTS;
  }
}

/** 纯函数：按配置算出应清理的工作区集合（不碰磁盘） */
export function planRetention(
  records: Array<{ id: string; name: string; path?: string; updatedAt: number }>,
  config: RetentionConfig,
  now: number = Date.now()
): RetentionPlanItem[] {
  const ws = config.workspaces ?? {};
  const items: RetentionPlanItem[] = [];
  const candidates = records.filter(
    (r) => r.id !== "ws_default" && !r.path // 只有沙箱型可清；外部目录永不清
  );

  if (typeof ws.maxAgeDays === "number" && ws.maxAgeDays > 0) {
    const cutoff = now - ws.maxAgeDays * 24 * 60 * 60 * 1000;
    for (const r of candidates) {
      if (r.updatedAt < cutoff) {
        items.push({
          id: r.id,
          name: r.name,
          reason: `超过 ${ws.maxAgeDays} 天未更新`,
          sandboxDir: `workspaces/sandbox/${r.id}`,
        });
      }
    }
  }

  if (typeof ws.maxCount === "number" && ws.maxCount > 0) {
    const exceed = candidates
      .filter((r) => !items.some((i) => i.id === r.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(Math.max(0, ws.maxCount - (candidates.length - items.length)));
    // 数量语义：保留最近 maxCount 个候选，更旧的进入清理
    const kept = candidates
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(0, ws.maxCount));
    for (const r of candidates) {
      if (!kept.some((k) => k.id === r.id) && !items.some((i) => i.id === r.id)) {
        items.push({
          id: r.id,
          name: r.name,
          reason: `超出数量上限 ${ws.maxCount}`,
          sandboxDir: `workspaces/sandbox/${r.id}`,
        });
      }
    }
    void exceed;
  }

  return items;
}

/**
 * 执行清理（dryRun=true 只返回计划）。返回删除的条目数。
 * 目录删除失败不阻断（记 warn，下次再试）。
 */
export async function applyRetention(options: {
  configDir: string;
  workspacesRootDir?: string;
  dryRun?: boolean;
  /** 记录来源注入（默认 workspaceStore.list） */
  listRecords?: () => Promise<
    Array<{ id: string; name: string; path?: string; updatedAt: number }>
  >;
  removeRecord?: (id: string) => Promise<boolean>;
}): Promise<RetentionPlan> {
  const config = await readRetentionConfig(options.configDir);
  const listRecords =
    options.listRecords ??
    (async () => {
      const { workspaceStore } = await import("./workspaceStore");
      return workspaceStore.list();
    });
  const removeRecord =
    options.removeRecord ??
    (async (id: string) => {
      const { workspaceStore } = await import("./workspaceStore");
      return workspaceStore.remove(id);
    });

  const records = await listRecords();
  const plan: RetentionPlan = { items: planRetention(records, config) };
  if (options.dryRun) return plan;

  const root = options.workspacesRootDir ?? getWorkspacesRootDir();
  for (const item of plan.items) {
    if (item.sandboxDir) {
      await fs
        .rm(path.join(root, path.basename(item.sandboxDir)), {
          recursive: true,
          force: true,
        })
        .catch((err) => {
          console.warn(
            `[retention] 沙箱目录删除失败（下次重试）：${item.id} — ${String(err)}`
          );
        });
    }
    await removeRecord(item.id).catch(() => {});
  }
  return plan;
}

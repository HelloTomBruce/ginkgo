import fs from "node:fs/promises";
import path from "node:path";
import { getWorkspacesRootDir } from "@/lib/storagePaths";

/**
 * 存储保留策略（批次 E，W5d；批次内评审修订）。
 *
 * **清理对象 = 会话沙箱目录**（`data/workspaces/<appId>/<sessionId>/`，按目录
 * mtime 判龄），**不是工作区记录**——初版错误地把清理目标当成"工作区记录 +
 * 捏造的 sandbox/<id> 目录"：真实布局是沙箱按**会话**落盘（resolver:
 * `<root>/<appId>/<safeSessionId>`），工作区记录只是廉价元数据；删记录孤儿化
 * 会话引用、捏造路径让磁盘清理静默空转（评审 Critical 实测）。
 *
 * 配置：`<存储根>/config/storage.json`（可选，缺省全不清理——行为零变更）：
 *   { "workspaces": { "maxAgeDays": 90, "maxCount": 200 } }
 *   - maxAgeDays：目录 mtime 早于 N 天 → 清理；
 *   - maxCount：按 mtime 保留最近 N 个沙箱目录，其余清理。
 *
 * 语义红线：默认工作区/外部挂载目录不适用（它们不在 <appId>/<sessionId> 布局下，
 * 挂载目录是用户自己的）；清理不可恢复，**默认 dryRun**。
 */

export interface RetentionConfig {
  workspaces?: { maxAgeDays?: number; maxCount?: number };
}

export interface SandboxDirEntry {
  /** 相对 workspaces 根的路径（<appId>/<sessionId>） */
  rel: string;
  /** 绝对路径 */
  abs: string;
  mtimeMs: number;
}

export interface RetentionPlanItem {
  rel: string;
  reason: string;
}

export interface RetentionPlan {
  items: RetentionPlanItem[];
  scanned: number;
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

/** 枚举会话沙箱目录（<root>/<appId>/<sessionId>，两层） */
export async function listSandboxDirs(
  root: string
): Promise<SandboxDirEntry[]> {
  const entries: SandboxDirEntry[] = [];
  let apps: string[] = [];
  try {
    apps = await fs.readdir(root);
  } catch {
    return entries;
  }
  for (const appId of apps) {
    const appDir = path.join(root, appId);
    let sessions: string[] = [];
    try {
      sessions = await fs.readdir(appDir);
    } catch {
      continue;
    }
    for (const sessionId of sessions) {
      const abs = path.join(appDir, sessionId);
      try {
        const stat = await fs.stat(abs);
        if (!stat.isDirectory()) continue;
        entries.push({
          rel: path.join(appId, sessionId),
          abs,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        continue;
      }
    }
  }
  return entries;
}

/** 纯函数：按配置算出应清理的沙箱目录（不碰磁盘） */
export function planSandboxRetention(
  entries: SandboxDirEntry[],
  config: RetentionConfig,
  now: number = Date.now()
): RetentionPlan {
  const ws = config.workspaces ?? {};
  const flagged = new Map<string, RetentionPlanItem>();

  if (typeof ws.maxAgeDays === "number" && ws.maxAgeDays > 0) {
    const cutoff = now - ws.maxAgeDays * 24 * 60 * 60 * 1000;
    for (const e of entries) {
      if (e.mtimeMs < cutoff) {
        flagged.set(e.rel, {
          rel: e.rel,
          reason: `超过 ${ws.maxAgeDays} 天未更新`,
        });
      }
    }
  }

  if (typeof ws.maxCount === "number" && ws.maxCount > 0) {
    const kept = entries
      .slice()
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, ws.maxCount)
      .map((e) => e.rel);
    for (const e of entries) {
      if (!kept.includes(e.rel) && !flagged.has(e.rel)) {
        flagged.set(e.rel, {
          rel: e.rel,
          reason: `超出数量上限 ${ws.maxCount}`,
        });
      }
    }
  }

  return { items: [...flagged.values()], scanned: entries.length };
}

/** 执行清理（默认 dryRun=true）。返回计划。 */
export async function applySandboxRetention(options: {
  workspacesRootDir?: string;
  configDir: string;
  dryRun?: boolean;
}): Promise<RetentionPlan> {
  const root = options.workspacesRootDir ?? getWorkspacesRootDir();
  const config = await readRetentionConfig(options.configDir);
  const entries = await listSandboxDirs(root);
  const plan = planSandboxRetention(entries, config);
  if (options.dryRun !== false) return plan;

  for (const item of plan.items) {
    await fs
      .rm(path.join(root, item.rel), { recursive: true, force: true })
      .catch((err) => {
        console.warn(
          `[retention] 沙箱目录删除失败（下次重试）：${item.rel} — ${String(err)}`
        );
      });
  }
  return plan;
}

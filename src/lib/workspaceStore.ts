import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import { sortPinnedFirst } from "@/lib/pinnedOrder";
import { getWorkspaceStorageFile, writeJsonAtomic } from "@/lib/storagePaths";

export interface WorkspaceRecord {
  id: string;
  appId: string;
  name: string;
  /** 本地绝对物理路径；若未提供则为默认隔离沙箱 */
  path?: string;
  /** 置顶时间戳（存在表示置顶，按置顶时间倒序排在前面） */
  pinnedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export const WORKSPACE_STORAGE_PATH = getWorkspaceStorageFile();

export const DEFAULT_WORKSPACE_ID = "ws_default";

function generateWorkspaceId(): string {
  return `ws_${crypto.randomBytes(4).toString("hex")}`;
}

/**
 * 规范化工作区路径（存储与去重比较统一入口）：
 * macOS osascript 的 POSIX path 自带尾部 "/"（系统选择器入口），手输入口经
 * normalize 后没有——同一物理目录的两个入口若不归一，会重复建工作区。
 * 根目录（"/"、Windows 盘根）原样保留，不剥成空串。
 */
function normalizeWorkspacePath(p: string): string {
  const normalized = path.normalize(p.trim());
  const root = path.parse(normalized).root;
  if (normalized.length > root.length && normalized.endsWith(path.sep)) {
    return normalized.slice(0, -path.sep.length);
  }
  return normalized;
}

export class WorkspaceStore {
  private filePath: string;
  private cache: WorkspaceRecord[] | null = null;

  constructor(filePath = WORKSPACE_STORAGE_PATH) {
    this.filePath = filePath;
  }

  private async load(): Promise<WorkspaceRecord[]> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        this.cache = list;
        return list;
      }
    } catch {
      // 文件不存在或损坏，初始化
    }

    // 默认工作区初始化
    const defaultWs: WorkspaceRecord = {
      id: DEFAULT_WORKSPACE_ID,
      appId: DEFAULT_APP_ID,
      name: "默认工作区",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.cache = [defaultWs];
    await this.persist();
    return this.cache;
  }

  private async persist(): Promise<void> {
    if (!this.cache) return;
    // 原子写：崩溃不留半截 JSON（与 sessionStore 约定一致）
    await writeJsonAtomic(this.filePath, this.cache);
  }

  async list(appId?: string): Promise<WorkspaceRecord[]> {
    const all = await this.load();
    const filtered = appId
      ? all.filter((w) => w.appId === appId || w.id === DEFAULT_WORKSPACE_ID)
      : all;
    return sortPinnedFirst(filtered);
  }

  async get(id: string): Promise<WorkspaceRecord | null> {
    const all = await this.load();
    return all.find((w) => w.id === id) ?? null;
  }

  async create(data: {
    name: string;
    path?: string;
    appId: string;
  }): Promise<WorkspaceRecord> {
    const all = await this.load();
    // 路径归一后去重，且去重范围必须限定同一 appId：
    // 工作区列表是按应用过滤下发的（GET /api/workspaces?appId=...），若跨应用
    // 复用旧记录，新会话绑定的 workspaceId 不在当前应用的列表里，侧栏兜底
    // 逻辑会把会话归入默认工作区（用户可见症状：挂载成功但新会话「跑到」
    // 默认工作区，且新工作区分组不出现）。
    const normalizedPath = data.path ? normalizeWorkspacePath(data.path) : undefined;
    if (normalizedPath) {
      const existing = all.find(
        (w) =>
          w.path !== undefined &&
          w.appId === data.appId &&
          normalizeWorkspacePath(w.path) === normalizedPath
      );
      if (existing) return existing;
    }

    const newRecord: WorkspaceRecord = {
      id: generateWorkspaceId(),
      name: data.name,
      path: normalizedPath,
      appId: data.appId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    all.push(newRecord);
    await this.persist();
    return newRecord;
  }

  async setPinned(id: string, pinned: boolean): Promise<WorkspaceRecord | null> {
    const all = await this.load();
    const target = all.find((w) => w.id === id);
    if (!target) return null;
    if (pinned) {
      target.pinnedAt = Date.now();
    } else {
      delete target.pinnedAt;
    }
    await this.persist();
    return { ...target };
  }

  async remove(id: string): Promise<boolean> {
    if (id === DEFAULT_WORKSPACE_ID) return false; // 默认工作区不可删除
    const all = await this.load();
    const idx = all.findIndex((w) => w.id === id);
    if (idx === -1) return false;
    all.splice(idx, 1);
    await this.persist();
    return true;
  }
}

export const workspaceStore = new WorkspaceStore();

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import { sortPinnedFirst } from "@/lib/pinnedOrder";
import { createJsonCollectionStore } from "@/lib/jsonCollectionStore";
import { getWorkspacesRootDir, getWorkspaceStorageFile } from "@/lib/storagePaths";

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

/**
 * @deprecated 旧版单文件路径（v1 格式）。新布局为 `data/workspaces/items/<id>.json`；
 * 首次加载时自动迁移并把旧文件改名 `.bak-v1`（只更名、不删除）。
 */
export const WORKSPACE_STORAGE_PATH = getWorkspaceStorageFile();

export const DEFAULT_WORKSPACE_ID = "ws_default";

/** 当前条目格式版本（工作区记录 v2：从单文件迁移为每项一文件） */
const WORKSPACE_SCHEMA_VERSION = 2;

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

/**
 * 工作区存储（批次 E，W5c）：从"单文件全量重写"迁移为**每项一文件**
 * （JsonCollectionStore，原子写 + 坏文件跳过 + 格式版本）。
 *
 * 为什么：单文件在并发创建时会互相覆盖（后写赢，丢工作区）；且任意一次修改
 * 都要重写整个文件。会话存储早已是每项一文件——本类对齐同一纪律。
 *
 * 迁移（幂等，懒执行）：旧 `_workspaces.json` 存在且新布局为空 → 逐条写入新布局 →
 * 旧文件改名 `.bak-v1`（只更名、不删除）。默认工作区沿用既有 id 语义。
 */
export class WorkspaceStore {
  private readonly itemsDir = path.join(getWorkspacesRootDir(), "items");
  private readonly legacyFile = getWorkspaceStorageFile();
  private readonly store = createJsonCollectionStore<WorkspaceRecord & { [key: string]: unknown }>({
    dir: this.itemsDir,
    currentVersion: WORKSPACE_SCHEMA_VERSION,
    idKey: "id",
    validate: (r) =>
      typeof r.id === "string" &&
      r.id.startsWith("ws_") &&
      typeof r.appId === "string",
  });
  private cache: WorkspaceRecord[] | null = null;
  private migrated = false;
  /** 并发 load 单飞：多实例各自从盘读会互相覆盖 cache（数组分裂 → 条目丢失） */
  private loadPromise: Promise<WorkspaceRecord[]> | null = null;

  /** 旧单文件 → 每项一文件（幂等；旧文件改名 .bak-v1，只更名不删除） */
  private async migrateLegacyIfNeeded(): Promise<void> {
    if (this.migrated) return;
    this.migrated = true;
    try {
      const raw = await fs.readFile(this.legacyFile, "utf-8");
      const list = JSON.parse(raw) as WorkspaceRecord[];
      if (!Array.isArray(list) || list.length === 0) return;
      const existing = await this.store.list();
      if (existing.length > 0) return; // 新布局已有数据：以新布局为准
      for (const record of list) {
        if (!record?.id) continue;
        await this.persistItem(record as WorkspaceRecord & { [key: string]: unknown });
      }
      await fs.rename(this.legacyFile, `${this.legacyFile}.bak-v1`);
      console.log(
        `[workspaces] 已从单文件迁移 ${list.length} 条到每项一文件（旧文件改名 .bak-v1）`
      );
    } catch {
      // 旧文件不存在 / 损坏：无事可做（损坏文件按"无旧数据"处理，与旧版行为一致）
    }
  }

  private load(): Promise<WorkspaceRecord[]> {
    // 缓存命中直接返回；未命中走单飞——并发 create 的多个 load 若各自从盘
    // 读并赋值 this.cache，后完成者的数组会覆盖先完成者 persistItem push
    // 进去的条目（并发 create 首次加载实测丢条目，CI 门禁连挂两跑）
    if (this.cache) return Promise.resolve(this.cache);
    if (!this.loadPromise) {
      this.loadPromise = this.loadOnce().finally(() => {
        this.loadPromise = null;
      });
    }
    return this.loadPromise;
  }

  private async loadOnce(): Promise<WorkspaceRecord[]> {
    await this.migrateLegacyIfNeeded();
    let items = await this.store.list();
    if (items.length === 0) {
      // 默认工作区初始化（沿用既有语义：领域中立，绑定注册表缺省应用）
      const defaultWs: WorkspaceRecord = {
        id: DEFAULT_WORKSPACE_ID,
        appId: DEFAULT_APP_ID,
        name: "默认工作区",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const widened = defaultWs as WorkspaceRecord & { [key: string]: unknown };
      await this.persistItem(widened);
      items = [widened];
    }
    this.cache = items;
    return this.cache;
  }

  private async persistItem(record: WorkspaceRecord & { [key: string]: unknown }): Promise<void> {
    await this.store.put(record);
    const all = this.cache;
    if (all) {
      const idx = all.findIndex((w) => w.id === record.id);
      if (idx >= 0) all[idx] = record;
      else all.push(record);
    }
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
    appId: string;
    name: string;
    path?: string;
  }): Promise<WorkspaceRecord> {
    const all = await this.load();
    // 同 appId + 同物理路径 → 复用既有工作区（重复挂载同一目录不重复建）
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

    await this.persistItem(newRecord as WorkspaceRecord & { [key: string]: unknown });
    return newRecord;
  }

  async setPinned(id: string, pinned: boolean): Promise<WorkspaceRecord | null> {
    const all = await this.load();
    const target = all.find((w) => w.id === id);
    if (!target) return null;
    const next: WorkspaceRecord = pinned
      ? { ...target, pinnedAt: Date.now() }
      : (() => {
          const rest = { ...target };
          delete (rest as { pinnedAt?: number }).pinnedAt;
          return rest;
        })();
    await this.persistItem(next as WorkspaceRecord & { [key: string]: unknown });
    return { ...next };
  }

  async remove(id: string): Promise<boolean> {
    if (id === DEFAULT_WORKSPACE_ID) return false; // 默认工作区不可删除
    const all = await this.load();
    const exists = all.some((w) => w.id === id);
    if (!exists) return false;
    await this.store.remove(id);
    if (this.cache) {
      this.cache = this.cache.filter((w) => w.id !== id);
    }
    return true;
  }
}

export const workspaceStore = new WorkspaceStore();

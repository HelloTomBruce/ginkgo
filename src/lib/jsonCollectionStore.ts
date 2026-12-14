import crypto from "node:crypto";
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";

/**
 * 通用 JSON 集合存储（**每项一文件** + 原子写 + 可选迁移链）。
 *
 * 为什么存在（批次 E，W5c）：仓库里曾有三种持久化形态并存——sessions（每项一文件，
 * 纪律最好）、workspaces（单文件全量重写，无锁丢更新）、dashboards（又一套）。
 * 本抽象把"每项一文件 + 原子写 + 坏文件跳过并告警 + 格式版本迁移"固化为一处实现，
 * 新旧存储统一走它。
 *
 * 契约：
 * - 布局：`<dir>/<fileFor(id)>`；`isItemFile` 判定数据文件（跳过 `_meta.json` 等）；
 * - 写入：临时文件（同目录）→ rename（原子，崩溃不留半截）；
 * - 读取：坏 JSON / 迁移抛错的文件**跳过并告警**（点名文件），不炸整个集合；
 * - 版本：每项顶层写 `schemaVersion`；读到的旧版本逐级跑 `migrations`，
 *   **迁移只在内存生效**（惰性落盘：下次自然保存时带上新版本），避免首启全量重写。
 */

export const SCHEMA_VERSION_KEY = "schemaVersion";

export interface JsonCollectionStore<T extends { [key: string]: unknown }> {
  readonly dir: string;
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  /** 原子写入单条（带 schemaVersion） */
  put(item: T): Promise<void>;
  remove(id: string): Promise<boolean>;
  fileFor(id: string): string;
}

export interface JsonCollectionOptions<T extends { [key: string]: unknown }> {
  dir: string;
  currentVersion: number;
  /** 判定目录里的数据文件（默认 `${id}.json`；排除 `_` 前缀与 `.tmp`） */
  isItemFile?: (name: string) => boolean;
  /** 从文件名反推 id（默认去 .json 后缀） */
  idFromFileName?: (name: string) => string;
  /** 条目的 id 字段名（默认 "id"） */
  idKey?: keyof T & string;
  /**
   * 迁移链：键 = 来源版本，值 = 升级函数。读到 v(n) 时逐级执行到 currentVersion。
   * 无版本字段的旧数据按版本 0 处理（migrations[0] 若存在则先跑）。
   */
  migrations?: Record<number, (data: unknown) => unknown>;
  /** 条目形状校验；返回 false 的文件跳过并告警（默认恒真） */
  validate?: (item: T) => boolean;
}

function defaultIsItemFile(name: string): boolean {
  return name.endsWith(".json") && !name.startsWith("_") && !name.includes(".tmp");
}

export function createJsonCollectionStore<T extends { [key: string]: unknown }>(
  options: JsonCollectionOptions<T>
): JsonCollectionStore<T> {
  const {
    dir,
    currentVersion,
    isItemFile = defaultIsItemFile,
    idFromFileName = (name) => name.replace(/\.json$/, ""),
    idKey = "id" as keyof T & string,
    migrations = {},
    validate,
  } = options;

  const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

  function fileFor(id: string): string {
    // id 进文件名：拒绝空 id 与路径字符（/../ 绝对路径等）——通用 API 的调用方
    // id 可能来自持久化内容，不能信任（防御性校验）
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      throw new Error(`json-collection: 条目 id 非法（需匹配 ${ID_PATTERN}）: "${id}"`);
    }
    return path.join(dir, `${id}.json`);
  }

  /** 读单文件：JSON 解析 → 迁移链 → 校验；任何失败返回 null（调用方按缺失处理） */
  function parseItem(raw: string, file: string): T | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      console.warn(
        `[json-collection] 坏文件已跳过：${file}（${err instanceof Error ? err.message : String(err)}）`
      );
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    const fromVersion =
      typeof obj[SCHEMA_VERSION_KEY] === "number"
        ? (obj[SCHEMA_VERSION_KEY] as number)
        : 0;
    let data: unknown = parsed;
    let version = fromVersion;
    try {
      while (version < currentVersion) {
        const step = migrations[version];
        if (!step) {
          // 无注册迁移：原地视为当前版本（未知旧格式不做盲改）
          break;
        }
        data = step(data);
        version += 1;
      }
    } catch (err) {
      console.warn(
        `[json-collection] 迁移失败已跳过：${file}（${err instanceof Error ? err.message : String(err)}）`
      );
      return null;
    }
    const item = data as T;
    if (validate && !validate(item)) {
      console.warn(`[json-collection] 条目未通过校验已跳过：${file}`);
      return null;
    }
    return item;
  }

  return {
    dir,
    fileFor,

    async list(): Promise<T[]> {
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch {
        return []; // 目录尚未创建 = 空集合
      }
      const items: T[] = [];
      for (const name of names) {
        if (!isItemFile(name)) continue;
        const file = path.join(dir, name);
        let raw: string;
        try {
          raw = await fs.readFile(file, "utf-8");
        } catch {
          continue;
        }
        const item = parseItem(raw, file);
        if (!item) continue;
        // id 缺失时从文件名反推补齐（保证 put/remove 可用）
        const id = item[idKey] ?? idFromFileName(name);
        items.push({ ...item, [idKey]: id });
      }
      return items;
    },

    async get(id: string): Promise<T | null> {
      let raw: string;
      try {
        raw = await fs.readFile(fileFor(id), "utf-8");
      } catch {
        return null;
      }
      return parseItem(raw, fileFor(id));
    },

    async put(item: T): Promise<void> {
      const id = item[idKey];
      if (typeof id !== "string" || !id) {
        throw new Error(`json-collection: 条目缺少合法 ${String(idKey)}`);
      }
      await fs.mkdir(dir, { recursive: true });
      const target = fileFor(id);
      // 并发写同一 id 的场景：tmp 名含随机段（pid+时间戳在同一毫秒会撞名，
      // rename ENOENT——2026-12 并发 create 用例实测）
      const tmp = path.join(
        dir,
        `.${id}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`
      );
      const payload = { ...item, [SCHEMA_VERSION_KEY]: currentVersion };
      await fs.writeFile(tmp, JSON.stringify(payload, null, 2) + "\n", "utf-8");
      await fs.rename(tmp, target);
      // 防御：确认数据文件命名判定包含它（自定义 isItemFile 的调用方自查）
      if (!isItemFile(path.basename(target)) && !fssync.existsSync(target)) {
        throw new Error(`json-collection: 写入失败 ${target}`);
      }
    },

    async remove(id: string): Promise<boolean> {
      try {
        await fs.rm(fileFor(id), { force: false });
        return true;
      } catch {
        return false;
      }
    },
  };
}

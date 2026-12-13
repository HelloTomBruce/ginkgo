import fs from "node:fs";
import path from "node:path";
import { createSecretStore } from "@ginkgolab/app-sdk/secrets";

/**
 * 数据源配置模型：专注于结构化数据（数据库连接与分析文件）
 * 彻底纯化，网络/外设 MCP 协议统一由 @ginkgolab/harness-core 承接。
 */

export interface DbSourceConfig {
  id: string;
  name: string;
  kind: "db";
  dbType: "postgres" | "mysql" | "sqlite" | "clickhouse";
  /**
   * sqlite 为文件路径（可带 sqlite: 前缀），其余为 URL 形式连接串。
   *
   * **内存中恒为明文**：从磁盘载入时由 `secretRef` 指向的秘密文件补齐，写盘时再拆出去。
   * 内部代码（连接、缓存键、脱敏展示）因此零改动。
   */
  connectionString: string;
  /**
   * 落盘引用：`datasources/<id>`，指向 `<root>/secrets/datasources/<id>.json`（0600）。
   * 配置文件本身不存连接串——配置会被备份/贴进 issue，连接串带口令。
   */
  secretRef?: string;
  enabled: boolean;
}

/**
 * 文件数据源（CSV/Excel）：无连接串等额外字段；
 * 文件内容与 DuckDB 库落盘在应用注入的 filesDir 下，配置层只持有元信息。
 */
export interface FileSourceConfig {
  id: string;
  name: string;
  kind: "file";
  enabled: boolean;
}

export type DynamicSourceConfig = DbSourceConfig | FileSourceConfig;

export interface DatasourcesConfig {
  sources: DynamicSourceConfig[];
}

export type DbSourceType = DbSourceConfig["dbType"];

const DB_TYPES: readonly DbSourceType[] = [
  "postgres",
  "mysql",
  "sqlite",
  "clickhouse",
] as const;

export function isDbType(v: unknown): v is DbSourceType {
  return typeof v === "string" && (DB_TYPES as readonly string[]).includes(v);
}

/**
 * 从 JSON 读取配置：文件缺失返回空配置（{ sources: [] }）；格式非法抛错。
 */
export interface ConfigFileOptions {
  /** 秘密目录；提供时按 `secretRef` 解析连接串（不提供则只认内联连接串） */
  secretsDir?: string;
}

export function loadConfigFile(
  target: string,
  opts: ConfigFileOptions = {}
): DatasourcesConfig {
  let content = "";
  try {
    content = fs.readFileSync(target, "utf-8");
  } catch (err: unknown) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      err.code === "ENOENT"
    ) {
      return { sources: [] };
    }
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`配置文件非法 JSON: ${target}`);
  }
  return parseDatasourcesConfig(parsed, target, opts);
}

function parseDatasourcesConfig(
  raw: unknown,
  target: string,
  opts: ConfigFileOptions = {}
): DatasourcesConfig {
  if (!raw || typeof raw !== "object" || !("sources" in raw)) {
    throw new Error(`配置文件格式非法（必须包含 sources 数组）: ${target}`);
  }
  const sourcesRaw = (raw as { sources: unknown }).sources;
  if (!Array.isArray(sourcesRaw)) {
    throw new Error(`配置文件 sources 必须是数组: ${target}`);
  }
  const sources: DynamicSourceConfig[] = [];
  const seenIds = new Set<string>();
  for (const item of sourcesRaw) {
    const parsed = parseDynamicSource(item, opts.secretsDir);
    if (!parsed) continue;
    if (seenIds.has(parsed.id)) {
      throw new Error(`配置文件含重复 source id "${parsed.id}": ${target}`);
    }
    seenIds.add(parsed.id);
    sources.push(parsed);
  }
  return { sources };
}

function parseDynamicSource(
  raw: unknown,
  secretsDir?: string
): DynamicSourceConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : "";
  const name = typeof o.name === "string" ? o.name : "";
  if (!id || !name) return null;
  const enabled = o.enabled === undefined ? true : Boolean(o.enabled);

  if (o.kind === "db" && isDbType(o.dbType)) {
    // 新格式：配置文件只有引用，连接串在 secrets/（0600）
    const secretRef = typeof o.secretRef === "string" ? o.secretRef : undefined;
    const inline =
      typeof o.connectionString === "string" && o.connectionString
        ? o.connectionString
        : undefined;
    let connectionString = inline;
    if (!connectionString && secretRef && secretsDir) {
      try {
        connectionString = readDatasourceSecret(secretsDir, id) ?? undefined;
      } catch (err) {
        // 单条秘密损坏 ≠ 整个配置不可用：跳过该条并大声点名（与 sessionStore
        // "坏 JSON 跳过"哲学一致）。注意：该条目随后任意一次写盘会从配置里消失
        // （内存里没有它），秘密文件保留为孤儿——告警里给出恢复路径。
        console.warn(
          `[datasources] 数据源 "${id}" 的秘密文件损坏，已跳过该条目：` +
            `${err instanceof Error ? err.message : String(err)}。` +
            `修复 ${secretRef} 指向的文件（0600 JSON）或删除该数据源后重建。`
        );
        return null;
      }
    }
    if (!connectionString) return null; // 引用存在但秘密缺失：跳过并留待迁移/用户重建
    return {
      id,
      name,
      kind: "db",
      dbType: o.dbType,
      connectionString,
      ...(secretRef ? { secretRef } : {}),
      enabled,
    };
  }
  if (o.kind === "file") {
    return { id, name, kind: "file", enabled };
  }
  return null;
}

/**
 * 原子写配置：tmp + rename（同步 fs 调用单进程内天然串行）。
 *
 * 提供 `secretsDir` 时，db 源的 `connectionString` **不落配置文件**——写进
 * `secrets/datasources/<id>.json`（0600），配置里只留 `secretRef`。
 */
export function writeConfigFile(
  config: DatasourcesConfig,
  target: string,
  opts: ConfigFileOptions = {}
): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });

  let payload: unknown = config;
  if (opts.secretsDir) {
    const secretsDir = opts.secretsDir;
    const sources = config.sources.map((source) => {
      if (source.kind !== "db") return source;
      const secretRef = source.secretRef ?? `${SECRET_GROUP}/${source.id}`;
      writeDatasourceSecret(secretsDir, source.id, source.connectionString);
      // 落盘副本里去掉口令字段（用 delete 而非解构，避免 no-unused-vars 告警噪音）
      const rest: Record<string, unknown> = { ...source };
      delete rest.connectionString;
      return { ...rest, secretRef };
    });
    payload = { ...config, sources };
  }

  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, CONFIG_FILE_MODE);
  } catch {
    // Windows：尽力而为
  }
}

/**
 * 一次性迁移：把配置里的内联连接串搬进 secrets/（幂等，返回迁移条数）。
 *
 * 实现是**原始 JSON 变换**，刻意不经过 `loadConfigFile`：解析会把"secretRef 指向
 * 的条目"展开成内存配置，再写回时凡解析失败（秘密缺失/损坏）的条目会被静默丢弃
 * ——混态配置（一部分已迁移 + 一部分内联）会丢数据（2026-12 评审 Critical 实测：
 * a(ref)+b(内联) 迁移后只剩 b）。原始变换只动它理解的字段：`secretRef` 条目原样
 * 保留，秘密写不进去的内联条目原样保留（失败安全）。
 *
 * 在启动期（instrumentation）调用；失败不阻断启动（返回 0 并留旧格式），下次写盘
 * 仍会拆分。
 */
export function migrateInlineSecrets(
  target: string,
  secretsDir: string
): number {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(target, "utf-8"));
  } catch {
    return 0; // 文件不存在 / 非法 JSON：无事可做（非法 JSON 会在正常载入时暴露）
  }
  if (!raw || typeof raw !== "object") return 0;
  const doc = raw as { sources?: unknown };
  if (!Array.isArray(doc.sources)) return 0;

  let moved = 0;
  const sources = doc.sources.map((item) => {
    if (!item || typeof item !== "object") return item;
    const entry = item as Record<string, unknown>;
    if (entry.kind !== "db") return item;
    if (typeof entry.secretRef === "string") return item; // 已迁移：原样保留
    if (typeof entry.connectionString !== "string" || !entry.connectionString) return item;
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!id) return item;
    try {
      writeDatasourceSecret(secretsDir, id, entry.connectionString);
    } catch (err) {
      // 写不进去（目录只读等）：保留内联格式，下次启动再试
      console.warn(
        `[datasources] 迁移数据源 "${id}" 的连接串失败，暂保留内联格式：` +
          `${err instanceof Error ? err.message : String(err)}`
      );
      return item;
    }
    const rest: Record<string, unknown> = { ...entry };
    delete rest.connectionString;
    moved += 1;
    return { ...rest, secretRef: `${SECRET_GROUP}/${id}` };
  });
  if (moved === 0) return 0;
  try {
    writeRawJsonAtomic(target, { ...raw, sources });
    return moved;
  } catch {
    return 0;
  }
}

/** 数据源 id 词汇（与 chart-spec SOURCE_ID_RE 同一规则——导出供包内 distinct 等
 *  入参校验复用，避免跨层反向引用图表包） */
export const SOURCE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const CONN_PATTERN = /^[\w+.-]+:\/\//;

export type ValidateResult =
  | { ok: true; config: DynamicSourceConfig }
  | { ok: false; errors: string[] };

/** 校验并规范化数据源配置（只支持 db | file） */
export function validateSourceConfig(input: unknown): ValidateResult {
  const errors: string[] = [];
  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["配置必须是对象"] };
  }
  const o = input as Record<string, unknown>;

  const id = typeof o.id === "string" ? o.id : "";
  if (!SOURCE_ID_PATTERN.test(id)) {
    errors.push(`id 非法（需匹配 ^[a-z][a-z0-9-]{0,31}$）: "${id}"`);
  }

  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name) errors.push("name 不能为空");

  const enabled = o.enabled === undefined ? true : Boolean(o.enabled);

  if (o.kind === "db") {
    const dbType = isDbType(o.dbType) ? o.dbType : undefined;
    const connectionString =
      typeof o.connectionString === "string" ? o.connectionString.trim() : "";
    if (!dbType) {
      errors.push("dbType 仅支持 postgres | mysql | sqlite | clickhouse");
    }
    if (dbType === "sqlite") {
      const p = connectionString.replace(/^sqlite:/, "");
      if (!p || /\s/.test(p)) {
        errors.push("sqlite connectionString 非法（需为数据库文件路径，可带 sqlite: 前缀）");
      } else if (p === ":memory:" || p.startsWith("file::memory:")) {
        errors.push("sqlite 不支持内存库（:memory:），请提供持久化的数据库文件路径");
      }
    } else if (!CONN_PATTERN.test(connectionString)) {
      errors.push("connectionString 连接串非法（需 URL 形式且不能为空）");
    }
    if (dbType && errors.length === 0) {
      return {
        ok: true,
        config: { id, name, kind: "db", dbType, connectionString, enabled },
      };
    }
  } else if (o.kind === "file") {
    if (errors.length === 0) {
      return { ok: true, config: { id, name, kind: "file", enabled } };
    }
  } else {
    errors.push("kind 仅支持 db | file");
  }

  return { ok: false, errors };
}

// ===== 秘密存储（磁盘契约的唯一实现在 @ginkgolab/app-sdk，此处只做数据源语义）=====

export const SECRET_GROUP = "datasources";
const SENSITIVE_QUERY_KEYS =
  /^(?:pass(?:word)?|pwd|secret|token|access_?key|api_?key|auth)$/i;

/** 配置文件权限：0.3.0 起配置里不再有口令，但保持与秘密一致的紧权限 */
export const CONFIG_FILE_MODE = 0o600;

function secretStore(secretsDir: string) {
  return createSecretStore(secretsDir);
}

/**
 * 连接串是否携带脱敏占位符（**按 URL 成员判定**，不是子串包含）：
 * password 位或敏感 query 参数恰好等于 `***` 才算——口令里"恰好含有三个星号"
 * 的合法 DSN（如 `a***a`）不会被误判（2026-12 评审：子串判定会静默吞掉用户的修改）。
 * sqlite 路径不是 URL，恒为 false。
 */
export function isMaskedSecret(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.password === MASKED_PLACEHOLDER) return true;
  for (const [key, param] of url.searchParams) {
    if (SENSITIVE_QUERY_KEYS.test(key) && param === MASKED_PLACEHOLDER) return true;
  }
  return false;
}

/**
 * 用 previous 的真实口令回填 next 中的 `***` 占位（其余成员——主机/端口/库/参数——
 * 以 next 为准）。只处理 URL 形 DSN；previous 解析失败或非 URL 时抛错。
 */
export function mergeMaskedSecret(previous: string, next: string): string {
  let prev: URL;
  let url: URL;
  try {
    prev = new URL(previous);
    url = new URL(next);
  } catch {
    throw new Error(
      "连接串含脱敏占位符但无法与既有连接串合并（不是合法 URL）——请填写完整连接串"
    );
  }
  if (url.password === MASKED_PLACEHOLDER) url.password = prev.password;
  for (const [key, param] of [...url.searchParams]) {
    if (SENSITIVE_QUERY_KEYS.test(key) && param === MASKED_PLACEHOLDER) {
      const real = prev.searchParams.get(key);
      if (real !== null) url.searchParams.set(key, real);
    }
  }
  return url.toString();
}

/** `<secretsDir>/datasources/<encodedId>.json` 绝对路径（id 可逆编码，见 app-sdk） */
export function datasourceSecretPath(secretsDir: string, id: string): string {
  return secretStore(secretsDir).filePath(SECRET_GROUP, id);
}

/** 读连接串秘密；缺失返回 null；JSON 损坏抛错（由调用方按条目容错） */
export function readDatasourceSecret(secretsDir: string, id: string): string | null {
  const stored = secretStore(secretsDir).readSync<{ connectionString?: unknown }>(
    SECRET_GROUP,
    id
  );
  return typeof stored?.connectionString === "string" ? stored.connectionString : null;
}

/** 原子写连接串秘密（0600，由 store 保证） */
export function writeDatasourceSecret(
  secretsDir: string,
  id: string,
  connectionString: string
): void {
  secretStore(secretsDir).writeSync(SECRET_GROUP, id, { connectionString });
}

/** 删连接串秘密（不存在不报错） */
export function removeDatasourceSecret(secretsDir: string, id: string): void {
  secretStore(secretsDir).removeSync(SECRET_GROUP, id);
}

/** 原子写任意 JSON（tmp + rename + 0600）——迁移等"原始文档"改写用 */
function writeRawJsonAtomic(target: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, CONFIG_FILE_MODE);
  } catch {
    // Windows：尽力而为
  }
}

/** 新增或覆盖动态源（同 id 覆盖）；纯函数，返回新配置对象 */
export function upsertSource(
  config: DatasourcesConfig,
  source: DynamicSourceConfig
): DatasourcesConfig {
  const sources = [...config.sources];
  const idx = sources.findIndex((s) => s.id === source.id);
  if (idx >= 0) sources[idx] = source;
  else sources.push(source);
  return { sources };
}

/** 删除动态源；纯函数，返回新配置对象（不存在时内容不变） */
export function deleteSource(
  config: DatasourcesConfig,
  id: string
): DatasourcesConfig {
  return { sources: config.sources.filter((s) => s.id !== id) };
}

export const MASKED_PLACEHOLDER = "***";

/**
 * 脱敏连接串：隐藏 userinfo 密码与 password 类 query 参数。
 */
export function maskConnectionString(conn: string): string {
  try {
    const u = new URL(conn);
    if (u.password) u.password = "***";
    u.searchParams.forEach((_, key) => {
      if (SENSITIVE_QUERY_KEYS.test(key)) u.searchParams.set(key, "***");
    });
    return u.toString();
  } catch {
    return MASKED_PLACEHOLDER;
  }
}

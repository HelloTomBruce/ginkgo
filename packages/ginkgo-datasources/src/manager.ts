import fs from "node:fs";
import path from "node:path";
import { DIALECTS, type DbDialectClient } from "./connectors/db/dialect";
import { duckdbDialect } from "./connectors/db/duckdbDialect";
import { createDbToolsConnection, type DbToolsConnection } from "./connectors/db/dbTools";
import {
  createDialectQueryExecutor,
  dialectForDbType,
} from "./connectors/db/dialectExecutor";
import { QueryCacheManager } from "./gateway/queryCache";
import {
  createReadOnlyQueryExecutor,
  type QueryExecutionReport,
  type ReadOnlyQueryExecutor,
} from "./gateway/executor";
import { defaultPolicyFor, type QueryPurpose } from "./gateway/policy";
import { QueryGateway } from "./gateway/queryGateway";
import type { ExplainOptions } from "./gateway/types";
import {
  readManifest,
  duckDbPath,
  ingestSourceFiles,
  removeSourceFiles,
  type FileSourceManifest,
  type FileSourceUpload,
} from "./connectors/file/fileStore";
import { parseToolResult } from "./parseToolResult";
import {
  collectSchemaCard,
  SchemaProfileCancelled,
  type SchemaCard,
  type SchemaProbe,
} from "./schema/card";
import { createSchemaCardLifecycle } from "./schema/cardLifecycle";
import type { RefreshJobRunContext, RefreshJobState } from "./schema/refreshJob";

// TASK-128：job 状态协议类型经 manager 面透出（根入口 `export * from "./manager"`
// 承载；refreshJob 模块本身保持包内私有，不新增 package.json 子出口）。
export type { RefreshJobState, RefreshJobRunContext } from "./schema/refreshJob";
import {
  loadConfigFile,
  writeConfigFile,
  validateSourceConfig,
  upsertSource,
  deleteSource,
  maskConnectionString,
  isMaskedSecret,
  mergeMaskedSecret,
  migrateInlineSecrets,
  removeDatasourceSecret,
  type DbSourceType,
  type DynamicSourceConfig,
  type DatasourcesConfig,
  type ValidateResult,
} from "./config";

export interface DataSourceDescriptor {
  id: string;
  name: string;
  kind: "db" | "file";
  tools: string[];
  enabled: boolean;
  dbType?: DbSourceType;
  maskedConnectionString?: string;
}

export interface HealthResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface ActiveSourceSummary {
  id: string;
  name: string;
  kind: DataSourceDescriptor["kind"] | "mcp";
  dbType?: DbSourceType;
  tools: string[];
}

export type McpConnection = DbToolsConnection;

/**
 * 工具调用上下文透传位（F2.9 预留）：AI 适配器把模型调用上下文的取消信号
 * （abortSignal 等）经此进入 executor 取消链；无信号时省略即可。
 */
export interface DatasourceToolCallContext {
  signal?: AbortSignal;
}

export interface DatasourceToolBinding {
  name: string;
  originalName: string;
  description?: string;
  inputSchema?: unknown;
  /**
   * 模式能力声明：是否产生副作用。数据源工具默认只读（SQL 经统一执行器
   * 只读约束），未来接入可写源时必须显式标 true。
   */
  mutating?: boolean;
  call(args: Record<string, unknown>, ctx?: DatasourceToolCallContext): Promise<unknown>;
}

/** 向后兼容别名 */
export type McpToolBinding = DatasourceToolBinding;

export interface DatasourceManager {
  readConfig(): DatasourcesConfig;
  writeConfig(c: DatasourcesConfig): void;
  validate(s: DynamicSourceConfig): ValidateResult;
  upsert(s: DynamicSourceConfig): DatasourcesConfig;
  delete(id: string): DatasourcesConfig;
  get(id: string): DynamicSourceConfig | undefined;
  list(): DataSourceDescriptor[];
  connect(s: DynamicSourceConfig): Promise<DbToolsConnection>;
  tools(s: DynamicSourceConfig): Promise<DatasourceToolBinding[]>;
  close(id: string): Promise<void>;
  health(s: DynamicSourceConfig): Promise<HealthResult>;
  resolveActive(ids: string[] | undefined): ActiveSourceSummary[];
  ingestFiles(
    id: string,
    uploads: FileSourceUpload[]
  ): Promise<FileSourceManifest>;
  filesManifest(id: string): Promise<FileSourceManifest | null>;
  removeFiles(id: string): Promise<void>;
  getSchemaCard(id: string): Promise<{ card: SchemaCard; stale: boolean } | null>;
  refreshSchemaCard(id: string): Promise<void>;
  /** TASK-128：当前/最近一次 schema-card refresh job 快照（内存态；新进程无 job → null） */
  getSchemaCardJob(id: string): RefreshJobState | null;
  /** TASK-128：取消该源进行中的 refresh job（AbortSignal 打断在飞 statement + 停后续队列；jobId 指定时定点取消） */
  cancelSchemaCardJob(id: string, jobId?: string): boolean;
  getDialectClient?(id: string): { client: DbDialectClient; dbType: string } | undefined;
  getQueryCache?(): QueryCacheManager<unknown>;
  /**
   * F2.1/F2.2：五链统一 SQL 执行入口——按 purpose 声明走 ReadOnlyQueryExecutor
   * （全平台唯一真实 SQL 执行路径）。purpose 枚举冻结（RFC §3.2 五值）；
   * 策略取 purpose 默认表（RFC §3.7），**不接受调用方策略键**（F2.5：模型面
   * 白名单仅 {sql, params}，策略只能来自装配/配置代码）。
   * 内部固定源调用（card 探针/distinct/sample/gateway/agent 绑定）与未来
   * compose/insightRoutes 类消费方一律经此面（F1.6 同源原则）。
   */
  executeWithPurpose(
    sourceId: string,
    purpose: QueryPurpose,
    req: { sql: string; params?: unknown[]; signal?: AbortSignal }
  ): Promise<QueryExecutionReport>;
  gateway?: QueryGateway;
}

const DB_SOURCE_TOOLS = ["execute_sql", "list_tables", "describe_table"];

const SCHEMA_MISS_RE =
  /column .{0,64}(does not exist|not found)|unknown column|no such column|unknown identifier|binder error|there is no column|doesn't exist/i;

interface ConnCacheEntry {
  key: string;
  connection: DbToolsConnection;
  bindings?: DatasourceToolBinding[];
  dialectClient?: {
    client: DbDialectClient;
    dbType: string;
  };
}

function configKey(source: DynamicSourceConfig): string {
  if (source.kind === "db")
    return JSON.stringify(["db", source.dbType, source.connectionString]);
  return JSON.stringify(["file", source.id]);
}

export interface CreateDatasourceManagerOptions {
  configPath: string;
  /**
   * 秘密目录（`<root>/secrets`）。提供时：连接串与配置分离落盘（0600），
   * 载入时按 `secretRef` 回填。宿主与安装态应用都必须传同一个目录，
   * 否则两边会看到不同的数据源。
   */
  secretsDir?: string;
  filesDir?: string;
  schemaCardsDir?: string;
  maxCacheEntries?: number;
  defaultCacheTtlMs?: number;
  explainOptions?: ExplainOptions;
}

export function describeDynamicSource(
  s: DynamicSourceConfig
): DataSourceDescriptor {
  if (s.kind === "db") {
    return {
      id: s.id,
      name: s.name,
      kind: "db",
      tools: DB_SOURCE_TOOLS,
      enabled: s.enabled,
      dbType: s.dbType,
      maskedConnectionString: maskConnectionString(s.connectionString),
    };
  }
  return {
    id: s.id,
    name: s.name,
    kind: "file",
    tools: DB_SOURCE_TOOLS,
    enabled: s.enabled,
  };
}

export function createDatasourceManager(
  opts: CreateDatasourceManagerOptions
): DatasourceManager {
  const { configPath, secretsDir } = opts;
  const filesDir =
    opts.filesDir ?? path.join(path.dirname(configPath), "..", "data", "files");
  const schemaCardsDir =
    opts.schemaCardsDir ??
    path.join(path.dirname(configPath), "..", "data", "schema-cards");

  // 一次性迁移：把历史内联连接串搬进 secrets/（幂等；失败不阻断，下次写盘仍会拆分）
  if (secretsDir) {
    try {
      const migrated = migrateInlineSecrets(configPath, secretsDir);
      if (migrated > 0) {
        console.log(
          `[datasources] 已把 ${migrated} 条连接串迁入 secrets/（配置文件不再保存口令）`
        );
      }
    } catch {
      // 迁移失败：保留旧格式继续工作
    }
  }

  let configCache: DatasourcesConfig | null = null;
  let lastMtimeMs = 0;
  const connCache = new Map<string, ConnCacheEntry>();

  const queryCache = new QueryCacheManager<unknown>({
    maxEntries: opts.maxCacheEntries ?? 500,
    defaultTtlMs: opts.defaultCacheTtlMs ?? 15 * 60 * 1000,
  });

  /**
   * F2.1：每个 source 一个 ReadOnlyQueryExecutor（编排层）+ 方言执行器闭包。
   * 缓存实例全 manager 唯一（F2.4 不变量）；方言执行器按 source 绑定，
   * 每次执行惰性解析 dialect + client（连接重连/换配置后自然取新客户端）。
   */
  const executors = new Map<string, ReadOnlyQueryExecutor>();

  /** 编排层遥测单点发射（RFC §3.3 #11）的唯一出口；汇聚后端接入前落结构化日志 */
  const executorTelemetry = {
    warn: (code: string, detail: string): void => {
      console.warn(`[executor:${code}] ${detail}`);
    },
    event: (type: string, detail: unknown): void => {
      console.log(`[executor:${type}] ${JSON.stringify(detail)}`);
    },
  };

  /**
   * F2.5/C2：模型 args 策略键剥离名单——这些键出现在绑定 call args 里时
   * 剥离并忽略（外层应用传入不再生效），仅遥测留痕。
   */
  const STRIPPED_MODEL_POLICY_KEYS = [
    "skipCache",
    "bypassExplain",
    "cacheTtlMs",
  ] as const;

  const ingestChains = new Map<string, Promise<unknown>>();

  const callJson = async (
    connection: McpConnection,
    tool: string,
    args: Record<string, unknown>
  ): Promise<unknown> => {
    const res = await connection.callTool(tool, args);
    return parseToolResult(res, `schema-card ${tool}`);
  };

  const buildCardForSourceInner = async (
    source: DynamicSourceConfig,
    ctx?: RefreshJobRunContext
  ): Promise<SchemaCard> => {
    const connection =
      source.kind === "db"
        ? (await connectDbSource(source)).connection
        : (await connectFileSource(source, filesDir)).connection;

    try {
      const probe: SchemaProbe = {
        listTables: async () => {
          const raw = (await callJson(connection, "list_tables", {})) as unknown;
          if (Array.isArray(raw)) {
            return raw.map((item) =>
              typeof item === "string" ? { table: item } : (item as { table: string })
            );
          }
          return [];
        },
        describeTable: async (table) => {
          const raw = (await callJson(connection, "describe_table", {
            table_name: table,
          })) as unknown;
          if (Array.isArray(raw)) {
            return raw.map((item) => {
              const rec = item as Record<string, unknown>;
              return {
                column: String(rec.column ?? rec.name ?? ""),
                type: String(rec.type ?? ""),
              };
            });
          }
          return [];
        },
        query: async (sql) => {
          // F2.1：card 探针收进统一漏斗（RFC 链 3）——purpose=schema-profile
          // 默认 policy：explain=estimate-only（不再裸奔无预算）、cache off
          // （probe 天然无需查询缓存）、行控不适用聚合（Q2.1 关联）。
          // TASK-128：refresh job 取消信号透传 executor（在飞 statement 取消）；
          // canceled 报告转译为 SchemaProfileCancelled（采集器按取消语义标注 coverage）。
          const report = await ensureExecutor(source.id).execute(
            { sourceId: source.id, sql, signal: ctx?.signal },
            defaultPolicyFor("schema-profile")
          );
          if (report.canceled) {
            throw new SchemaProfileCancelled("画像查询已被取消");
          }
          return report.rows;
        },
      };

      const quoteIdent =
        source.kind === "db" && source.dbType === "mysql"
          ? (name: string) => `\`${name.replace(/`/g, "``")}\``
          : (name: string) => `"${name.replace(/"/g, '""')}"`;

      return await collectSchemaCard({
        sourceId: source.id,
        probe,
        quoteIdent,
        signal: ctx?.signal,
        onProgress: ctx?.onProgress,
        shouldStop: ctx?.shouldStop,
      });
    } finally {
      await connection.close().catch(() => {});
    }
  };

  /**
   * card 构建与灌库共用同一 per-source 串行链（TASK-109 迁移期实测修复）。
   * 根因：native duckdb_open 按 path 缓存数据库实例——若 card 构建持有的
   * 同路径 DuckDB 实例存活跨过 ingestFiles 的「关连接 → staging 整体替换」
   * 窗口，此后任何 connect()（tools 装配 / ensureExecutor resolve / 重建直连）
   * 都会经实例缓存绑回旧 inode 库（读到旧数据 / EXPLAIN 报旧表缺失）。
   * 串行化后：在飞构建先完成并释放实例，替换窗口内同路径零存活引用，
   * 重开必绑新库；替换后调度的重建则自然打开新文件。
   */
  const buildCardForSource = (
    source: DynamicSourceConfig,
    ctx?: RefreshJobRunContext
  ): Promise<SchemaCard> => {
    const prev = ingestChains.get(source.id) ?? Promise.resolve();
    const task = prev.catch(() => {}).then(() => buildCardForSourceInner(source, ctx));
    ingestChains.set(source.id, task);
    return task;
  };

  const cardLifecycle = createSchemaCardLifecycle({
    cardsDir: schemaCardsDir,
    buildCard: buildCardForSource,
  });

  const readConfig = (): DatasourcesConfig => {
    try {
      const stat = fs.statSync(configPath);
      if (configCache === null || stat.mtimeMs !== lastMtimeMs) {
        configCache = loadConfigFile(configPath, { secretsDir });
        lastMtimeMs = stat.mtimeMs;
      }
    } catch {
      if (configCache === null) {
        configCache = loadConfigFile(configPath, { secretsDir });
      }
    }
    return configCache ?? { sources: [] };
  };

  const writeConfig = (c: DatasourcesConfig): void => {
    writeConfigFile(c, configPath, { secretsDir });
    configCache = c;
    try {
      lastMtimeMs = fs.statSync(configPath).mtimeMs;
    } catch {
      lastMtimeMs = Date.now();
    }
  };

  function get(id: string): DynamicSourceConfig | undefined {
    return readConfig().sources.find((s) => s.id === id);
  }

  function list(): DataSourceDescriptor[] {
    return readConfig().sources.map((s) => {
      if (s.kind === "db") {
        return {
          id: s.id,
          name: s.name,
          kind: "db",
          tools: DB_SOURCE_TOOLS,
          enabled: s.enabled,
          dbType: s.dbType,
          maskedConnectionString: maskConnectionString(s.connectionString),
        };
      }
      return {
        id: s.id,
        name: s.name,
        kind: "file",
        tools: DB_SOURCE_TOOLS,
        enabled: s.enabled,
      };
    });
  }

  async function connectDbSource(
    source: Extract<DynamicSourceConfig, { kind: "db" }>
  ): Promise<{ connection: McpConnection; dialectClient: { client: DbDialectClient; dbType: string } }> {
    const dialect = DIALECTS[source.dbType];
    if (!dialect) {
      throw new Error(`[Datasources] 不支持的数据库方言: ${source.dbType}`);
    }
    const client = await dialect.connect(source.connectionString);
    const connection = createDbToolsConnection(dialect, client, source.name);
    return { connection, dialectClient: { client, dbType: dialect.dbType } };
  }

  async function connectFileSource(
    source: Extract<DynamicSourceConfig, { kind: "file" }>,
    baseDir: string
  ): Promise<{ connection: McpConnection; dialectClient: { client: DbDialectClient; dbType: string } }> {
    const manifest = await readManifest(baseDir, source.id);
    if (!manifest || manifest.files.length === 0) {
      throw new Error("尚未上传文件");
    }
    const dbFile = duckDbPath(baseDir, source.id);
    const client = await duckdbDialect.connect(dbFile);
    const connection = createDbToolsConnection(duckdbDialect, client, source.name);
    return { connection, dialectClient: { client, dbType: duckdbDialect.dbType } };
  }

  async function connect(s: DynamicSourceConfig): Promise<McpConnection> {
    const key = configKey(s);
    const existing = connCache.get(s.id);
    if (existing && existing.key === key) {
      return existing.connection;
    }
    if (existing) {
      await close(s.id);
    }

    if (s.kind === "db") {
      const { connection, dialectClient } = await connectDbSource(s);
      connCache.set(s.id, { key, connection, dialectClient });
      return connection;
    }

    const { connection, dialectClient } = await connectFileSource(s, filesDir);
    connCache.set(s.id, { key, connection, dialectClient });
    return connection;
  }

  /**
   * F2.1：取（惰性创建）某 source 的统一执行器。
   * 方言执行器 resolve 闭包按 source 绑定：先保证连接建立（幂等），再从
   * connCache 取方言客户端——重连/换连接串后自然取到新客户端。
   */
  function ensureExecutor(sourceId: string): ReadOnlyQueryExecutor {
    const existing = executors.get(sourceId);
    if (existing) return existing;
    const dialectExecutor = createDialectQueryExecutor(async () => {
      const conf = get(sourceId);
      if (!conf) throw new Error(`数据源不存在: ${sourceId}`);
      await connect(conf);
      const dc = connCache.get(sourceId)?.dialectClient;
      if (!dc) throw new Error(`数据源 [${sourceId}] 无可用方言连接`);
      // dbType 派生与编排层（executor.ts）同源：db 源取配置 dbType，file 源=duckdb
      const dbType = conf.kind === "db" ? String(conf.dbType ?? "") : "duckdb";
      const dialect = dialectForDbType(dbType);
      if (!dialect) {
        throw new Error(`[Datasources] 不支持的数据库方言: ${dbType}`);
      }
      return { dialect, client: dc.client };
    });
    const executor = createReadOnlyQueryExecutor({
      manager: managerInstance,
      cache: queryCache,
      dialect: dialectExecutor,
      explainDefaults: opts.explainOptions,
      telemetry: executorTelemetry,
    });
    executors.set(sourceId, executor);
    return executor;
  }

  async function tools(s: DynamicSourceConfig): Promise<DatasourceToolBinding[]> {
    const key = configKey(s);
    const cached = connCache.get(s.id);
    if (cached && cached.key === key && cached.bindings) {
      return cached.bindings;
    }

    const conn = await connect(s);
    const rawTools = await conn.listTools();

    const bindings: DatasourceToolBinding[] = rawTools.map((t) => ({
      name: `${s.id}_${t.name}`,
      originalName: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      call: async (args: Record<string, unknown>, ctx?: DatasourceToolCallContext) => {
        const isSqlExecution =
          (t.name === "execute_sql" || t.name === "read_query") &&
          typeof args.sql === "string";

        if (isSqlExecution) {
          // F2.5/C2：策略键剥离——模型 args 白名单仅 {sql, params}；
          // 外层应用经 args 传入 skipCache/bypassExplain/cacheTtlMs 不再生效
          // （遥测留痕；executor 亦不从 req 读任何策略键）。
          const stripped = STRIPPED_MODEL_POLICY_KEYS.filter((k) => k in args);
          if (stripped.length > 0) {
            executorTelemetry.event("manager.model-policy-keys-stripped", {
              sourceId: s.id,
              tool: t.name,
              keys: stripped,
            });
          }

          // F2.1 链 1（agent tool）：绑定直达统一执行器（purpose=agent-query 默认），
          // signal 为调用上下文透传位（F2.9 预留，AI 适配器接线）。
          // 注：args 不整体透传——执行链上不存在「管线后 raw callTool」段。
          try {
            const report = await ensureExecutor(s.id).execute(
              {
                sourceId: s.id,
                sql: args.sql as string,
                params: Array.isArray(args.params)
                  ? (args.params as unknown[])
                  : undefined,
                signal: ctx?.signal,
              },
              defaultPolicyFor("agent-query")
            );
            if (report.canceled) {
              return { rows: [], rowCount: 0, canceled: true };
            }
            // 返回形状与既有 dbTools 协议载荷一致：{ rows, rowCount }
            return { rows: report.rows, rowCount: report.rowCount };
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (SCHEMA_MISS_RE.test(message)) {
              cardLifecycle.invalidate(s);
            }
            throw err;
          }
        }

        const res = await conn.callTool(t.name, args);
        try {
          return parseToolResult(res, `tool ${t.name}`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (SCHEMA_MISS_RE.test(message)) {
            cardLifecycle.invalidate(s);
          }
          throw err;
        }
      },
    }));

    const entry = connCache.get(s.id);
    if (entry) {
      entry.bindings = bindings;
    }

    return bindings;
  }

  async function close(id: string): Promise<void> {
    const entry = connCache.get(id);
    if (!entry) return;
    connCache.delete(id);
    try {
      await entry.connection.close();
    } catch {
      // 忽略关闭失败
    }
  }

  async function health(s: DynamicSourceConfig): Promise<HealthResult> {
    const start = Date.now();
    try {
      if (s.kind === "file") {
        const manifest = await filesManifest(s.id);
        const ok = Boolean(manifest && manifest.files.length > 0);
        return {
          ok,
          latencyMs: Date.now() - start,
          error: ok ? undefined : "尚未上传文件",
        };
      }

      const conn = await connect(s);
      await conn.callTool("list_tables", {});
      return {
        ok: true,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function resolveActive(ids: string[] | undefined): ActiveSourceSummary[] {
    const all = readConfig().sources.filter((s) => s.enabled);
    const enabled = new Map<string, ActiveSourceSummary>();
    for (const s of all) {
      enabled.set(s.id, {
        id: s.id,
        name: s.name,
        kind: s.kind,
        dbType: s.kind === "db" ? s.dbType : undefined,
        tools: DB_SOURCE_TOOLS,
      });
    }
    if (ids === undefined) return [...enabled.values()];
    return ids.flatMap((id) => {
      const hit = enabled.get(id);
      if (hit) return [hit];
      console.warn(`[datasources] 忽略未知或未启用的数据源 id: ${id}`);
      return [];
    });
  }

  async function ingestFiles(
    id: string,
    uploads: FileSourceUpload[]
  ): Promise<FileSourceManifest> {
    queryCache.invalidate(id);
    const source = readConfig().sources.find((s) => s.id === id);
    if (!source) throw new Error(`数据源不存在: ${id}`);
    if (source.kind !== "file") {
      throw new Error(`数据源 ${id} 不是文件类型（kind=${source.kind}）`);
    }

    const prev = ingestChains.get(id) ?? Promise.resolve();
    const task = prev.catch(() => {}).then(async () => {
      await close(id);
      const manifest = await ingestSourceFiles(filesDir, id, uploads);
      cardLifecycle.invalidate(source);
      return manifest;
    });

    ingestChains.set(id, task);
    try {
      return (await task) as FileSourceManifest;
    } finally {
      if (ingestChains.get(id) === task) ingestChains.delete(id);
    }
  }

  async function filesManifest(id: string): Promise<FileSourceManifest | null> {
    return readManifest(filesDir, id);
  }

  async function removeFiles(id: string): Promise<void> {
    await close(id);
    await removeSourceFiles(filesDir, id);
  }

  const managerInstance: DatasourceManager = {
    readConfig,
    writeConfig,
    validate: validateSourceConfig,
    upsert: (s) => {
      const current = readConfig();
      // 界面拿到的连接串是脱敏展示（`postgresql://user:***@host/db`）。提交回来时，
      // 口令位/敏感参数位是 `***` 的成员用**既有连接串的真值**回填，其余成员（主机/
      // 端口/库名/参数）以本次提交为准——这样"只改名字"不会把口令覆盖成字面量
      // "***"，"换主机保留口令"也能正确生效。判定按 URL 成员精确匹配 `***`，不是
      // 子串包含（口令里合法地含三个星号的 DSN 不会被误伤，2026-12 评审 Required）。
      const resolved =
        s.kind === "db" && isMaskedSecret(s.connectionString)
          ? (() => {
              const previous = current.sources.find(
                (item): item is Extract<DynamicSourceConfig, { kind: "db" }> =>
                  item.id === s.id && item.kind === "db"
              );
              if (!previous) {
                throw new Error(
                  `数据源 ${s.id} 的连接串含脱敏占位符（***），无法作为新配置保存：请填写完整连接串`
                );
              }
              return {
                ...s,
                connectionString: mergeMaskedSecret(
                  previous.connectionString,
                  s.connectionString
                ),
              };
            })()
          : s;
      const next = upsertSource(current, resolved);
      writeConfig(next);
      // TASK-128：源配置变更 → 排队/执行中的 refresh job 作废（协作停）。
      // 只作废 job；卡片失效策略不变（维持既有 F2.7 面：仅查询缓存在此失效）。
      cardLifecycle.onSourceChanged(s.id);
      // F2.7 失效时机单 owner：配置写面必须失效对应 sourceId 缓存——同 id 改
      // 连接串后旧缓存结果不得命中（delete/ingestFiles 同语义；此前 upsert
      // 缺失本步，属失效时机缺口，Phase 2 必修项）。
      queryCache.invalidate(s.id);
      return next;
    },
    delete: (id) => {
      queryCache.invalidate(id);
      executors.delete(id);
      close(id).catch(() => {});
      const next = deleteSource(readConfig(), id);
      writeConfig(next);
      if (secretsDir) removeDatasourceSecret(secretsDir, id);
      cardLifecycle.drop(id);
      return next;
    },
    get,
    list,
    connect,
    tools,
    close,
    health,
    resolveActive,
    ingestFiles,
    filesManifest,
    removeFiles,
    getSchemaCard: (id) => cardLifecycle.get(id),
    refreshSchemaCard: (id) => {
      const source = readConfig().sources.find((s) => s.id === id);
      if (!source) return Promise.reject(new Error(`数据源不存在: ${id}`));
      return cardLifecycle.refresh(source);
    },
    getSchemaCardJob: (id) => cardLifecycle.getJob(id),
    cancelSchemaCardJob: (id, jobId) => cardLifecycle.cancelJob(id, jobId),
    getDialectClient: (id) => connCache.get(id)?.dialectClient,
    getQueryCache: () => queryCache,
    executeWithPurpose: async (sourceId, purpose, req) => {
      const conf = get(sourceId);
      if (conf) {
        // 预连接保证 EXPLAIN 预检可用（幂等：connCache 命中即返回；
        // 连接失败原样抛出，由编排层/调用方按各自语义处置）
        await connect(conf);
      }
      return ensureExecutor(sourceId).execute(
        {
          sourceId,
          sql: req.sql,
          params: req.params,
          signal: req.signal,
        },
        defaultPolicyFor(purpose)
      );
    },
  };

  managerInstance.gateway = new QueryGateway(
    managerInstance,
    { explainOptions: opts.explainOptions },
    queryCache
  );

  return managerInstance;
}

export function mergeToolSets(
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  sourceId: string
): void {
  for (const [name, t] of Object.entries(incoming)) {
    if (name in target) {
      console.warn(`[datasources] 工具名冲突，跳过 ${name}（来自 ${sourceId}）`);
      continue;
    }
    target[name] = t;
  }
}


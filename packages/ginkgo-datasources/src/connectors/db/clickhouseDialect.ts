import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type {
  DbDialect,
  DbDialectClient,
  DbQueryResult,
  DialectReadOnlyOptions,
} from "./dialect";

/**
 * ClickHouse 方言：@clickhouse/client（HTTP 协议）。
 *
 * 连接串：`http(s)://[user[:password]@]host:8123[/database]`（userinfo 或
 * query 里的 user/password 均可）。
 *
 * 只读保障：所有查询统一附加 settings.readonly=1（服务端拒绝写语句）。
 * 词法守卫已移出本层（F2.3 exactly-once：编排层恰好一次词法断言 +
 * 方言执行器归一/包裹，见 TASK-109 迁移）。
 *
 * 超时/取消（登记表 §3.6）：request_timeout（连接参数）+ driver 取消
 * mechanism=http-abort——abort signal 经 client.query 的 abort_signal
 * 透传（userCancelPath=true）；连接处置 reuse（HTTP 请求级 abort，
 * 连接可复用）。
 */

interface ParsedClickhouseUrl {
  url: string;
  username: string;
  password: string;
  database?: string;
}

/** 连接串解析：userinfo 凭证 + 路径首段为库名（非 http(s) 抛友好错误） */
export function parseClickhouseUrl(connectionString: string): ParsedClickhouseUrl {
  let u: URL;
  try {
    u = new URL(connectionString);
  } catch {
    throw new Error("ClickHouse 连接串必须是 http(s):// URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("ClickHouse 连接串必须是 http(s):// URL");
  }
  const username = u.username || (u.searchParams.get("user") ?? "default");
  const password = u.password || (u.searchParams.get("password") ?? "");
  const database =
    u.searchParams.get("database") ??
    (u.pathname && u.pathname !== "/"
      ? decodeURIComponent(u.pathname.replace(/^\/|\/$/g, ""))
      : undefined);
  // 重建干净的 base url（去 userinfo/path/query，只留 origin）
  return { url: u.origin, username, password, database };
}

/** CH 参数绑定只支持命名值：表名走白名单断言 + 引用插值 */
function assertSafeChIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) {
    throw new Error(`非法表名标识符: ${JSON.stringify(name)}`);
  }
  return name;
}

interface ChJsonShape<T> {
  data: T[];
  rows: number;
}
type ChJson<T> = ChJsonShape<T> & Record<string, unknown>;

/** client → 底层 HTTP client，供 readOnlyQuery abort_signal 透传（不暴露到接口上） */
const rawChClients = new WeakMap<DbDialectClient, ClickHouseClient>();

/** 统一 JSON 格式 + readonly=1 + 命名参数 + 可选 abort signal 的查询执行 */
async function runChQuery(
  raw: ClickHouseClient,
  sql: string,
  params?: unknown[],
  signal?: AbortSignal
): Promise<DbQueryResult> {
  // 方言内部查询统一走 {pN: Type} 命名参数（CH 不支持匿名 ?）
  const named: Record<string, unknown> = {};
  (params ?? []).forEach((v, i) => {
    named[`p${i}`] = v;
  });
  const rs = await raw.query({
    query: sql,
    format: "JSON",
    ...(Object.keys(named).length > 0 ? { query_params: named } : {}),
    // CH 引擎级只读：请求附带 readonly=1，服务端拒绝一切写语句
    clickhouse_settings: { readonly: "1" },
    // http-abort（登记表 mechanism）：编排层 signal 直达 HTTP 请求层
    ...(signal ? { abort_signal: signal } : {}),
  });
  const json = await rs.json<ChJson<Record<string, unknown>>>();
  return { rows: json.data, rowCount: json.rows ?? json.data.length };
}

/** 真实 Client → 方言客户端封装 */
function wrapChClient(client: ClickHouseClient): DbDialectClient {
  return {
    query: async (sql: string, params?: unknown[]): Promise<DbQueryResult> =>
      runChQuery(client, sql, params),
    close: async () => {
      await client.close().catch(() => {});
    },
  };
}

export const clickhouseDialect: DbDialect = {
  dbType: "clickhouse",

  async connect(connectionString: string): Promise<DbDialectClient> {
    // parseClickhouseUrl 已完成协议校验（http/https）与凭证/库名解析
    const parsed = parseClickhouseUrl(connectionString);
    const client = createClient({
      url: parsed.url,
      username: parsed.username,
      password: parsed.password,
      ...(parsed.database ? { database: parsed.database } : {}),
      request_timeout: 10_000,
    });
    const wrapped = wrapChClient(client);
    rawChClients.set(wrapped, client);
    // fail-fast：连接串错误（协议/主机/端口/凭证）在此暴露而非首次查询
    await wrapped.query("SELECT 1 AS one");
    return wrapped;
  },

  async listTables(client) {
    // SHOW TABLES 走当前库，无需库名注入
    const res = await client.query("SHOW TABLES");
    return res.rows.map((r) => ({ table: String(r.name) }));
  },

  async describeTable(client, table) {
    const safe = assertSafeChIdentifier(table);
    const res = await client.query(`DESCRIBE TABLE "${safe}"`);
    return res.rows.map((r) => ({
      column: String(r.name),
      type: String(r.type),
    }));
  },

  async readOnlyQuery(client, sql, params?, opts?: DialectReadOnlyOptions) {
    // readonly=1 已在查询封装内（服务端硬约束）；SQL 已由编排层断言/方言执行器包裹
    const raw = rawChClients.get(client);
    if (!raw) return client.query(sql, params);
    return runChQuery(raw, sql, params, opts?.signal);
  },

  async ping(client) {
    await client.query("SELECT 1 AS one");
  },
};

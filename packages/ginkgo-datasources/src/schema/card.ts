/**
 * Schema Card 结构卡：数据源的「表结构知识快照」。
 *
 * 表结构在两次配置变更之间是稳定知识——卡一次生成、反复注入 prompt，
 * 免去 LLM 每轮 list_tables/describe_table 的往返与 token 开销。
 *
 * 分层：buildSchemaCard / renderCardForPrompt 为纯函数（零 IO）；
 * collectSchemaCard 为采集器（经 SchemaProbe 抽象取数，测试可注入假探针）。
 */

import { createHash } from "node:crypto";

/** 统计口径（逐字段，O7 统计语义先行）：exact/sampled/metadata；缺省 = legacy 未标注 */
export type StatMethod = "exact" | "sampled" | "metadata" | null;

export interface SchemaCardColumn {
  name: string;
  type: string;
  /** 低基数列（≤ LOW_CARDINALITY_THRESHOLD）才有：distinct 计数 */
  cardinality?: number;
  /** 低基数列才有：出现频次最高的取值（≤ TOP_VALUES_MAX 个） */
  topValues?: string[];
  /** 数值/日期列才有：值域 */
  min?: string;
  max?: string;
  /**
   * 统计口径（字段级，O7 统计语义先行）：本列 cardinality/topValues/min/max
   * 的采集通道——exact=全量精确聚合 / sampled=有界采样（近似）/
   * metadata=目录级（仅列名与类型）/ null|缺省=旧卡 legacy 口径。
   */
  method?: StatMethod;
}

/** 画像档位（三档，D4/O7）：远端默认 metadata，本地默认 bounded-sample，deep 须显式触发 */
export type SchemaProfileDepth = "metadata" | "bounded-sample" | "deep";
/** 卡内落盘的画像模式（与 depth 同词汇；旧卡缺省 = legacy） */
export type SchemaProfileMode = SchemaProfileDepth;

/**
 * 单表画像结果状态（per-table coverage）。
 * cancelled（TASK-128）：job 取消/作废时未执行的表——已完成表保留原状态。
 */
export type TableProfileStatus = "profiled" | "sampled" | "skipped" | "failed" | "cancelled";

export interface TableProfileCoverage {
  table: string;
  status: TableProfileStatus;
  /** skipped/failed/cancelled 原因（预算降级 / 超阈值 / 采集异常 / 任务取消） */
  reason?: string;
}

/** 画像逐表进度（job.progress 载荷；doneTables=已处理表数含 skipped/cancelled） */
export interface SchemaProfileProgress {
  doneTables: number;
  totalTables: number;
}
export type SchemaProgressCallback = (p: SchemaProfileProgress) => void;

/** 本卡画像采用的扫描侧预算（O7 元数据：预算可观测，数值属 Q2.6 可调） */
export interface SchemaCardLimits {
  /** 画像表数上限 */
  maxTables: number;
  /** 单表剖析列数上限 */
  maxColumns: number;
  /** 有界采样档每表采样行数 */
  maxSampleRows: number;
  /** 单卡画像查询总数上限 */
  maxQueriesPerCard: number;
  /** deep 档单表精确聚合的行数预算（超限降级 skipped） */
  maxTableRowsForExactCount: number;
  /** 画像 wall-clock 预算（毫秒） */
  wallClockBudgetMs: number;
}

export interface SchemaCardTable {
  name: string;
  rowCount?: number;
  columns: SchemaCardColumn[];
  /** 行数口径：deep 档/小表哨兵计数=exact；其余缺省（legacy 卡不标） */
  rowCountMethod?: StatMethod;
}

export interface SchemaCardToolSummary {
  name: string;
  description?: string;
}

export interface SchemaCard {
  sourceId: string;
  generatedAt: number;
  /** db-like：真实表结构；tools-only / mcp：非表源仅记工具摘要（不主动探查数据） */
  kind: "db-like" | "tools-only" | "mcp";
  tables: SchemaCardTable[];
  /** L1 全量表名目录（超出 CARD_MAX_TABLES 或供大库全库目录索引） */
  allTables?: string[];
  toolSummaries?: SchemaCardToolSummary[];
  /** 内容因预算被截断（表/列/取值任一维度） */
  truncated: boolean;
  /**
   * 卡结构版本（schemaVersion）：v1=无此字段的旧卡（legacy 口径渲染），
   * 当前 = SCHEMA_CARD_SCHEMA_VERSION。store 读取兼容旧卡、拒绝更新版本。
   */
  schemaVersion?: number;
  /** 画像档位（O7 元数据）；缺省 = legacy 旧卡 */
  profileMode?: SchemaProfileMode;
  /** 有界采样档实际采到的样本行总数（其余档缺省） */
  sampledRows?: number;
  /** 本次画像采用的扫描侧预算（可观测，数值 Q2.6 可调） */
  limits?: SchemaCardLimits;
  /** 表目录内容指纹（sha256 前 16 hex；用于源结构变更比对） */
  sourceFingerprint?: string;
  /** 运行期标注：标脏重建中（lifecycle get 时注入，不落盘为真值） */
  stale?: boolean;
  /** per-table 画像覆盖（profiled/sampled/skipped/failed + 原因） */
  profileCoverage?: TableProfileCoverage[];
}

// ---- 预算常量（快照测试守护，防回归） ----
export const LOW_CARDINALITY_THRESHOLD = 50;
export const TOP_VALUES_MAX = 10;
export const CARD_MAX_TABLES = 50;
export const PROFILE_MAX_COLUMNS = 20;
/** 每表 topValues 细化查询上限（控制采集查询数） */
export const TOP_VALUE_QUERIES_PER_TABLE = 10;
/** 单卡渲染进 prompt 的字节预算（每源 ≤2KB） */
export const CARD_RENDER_BUDGET_BYTES = 2048;
/** 单卡落盘上限 64KB */
export const CARD_STORE_MAX_BYTES = 64 * 1024;

// ---- 画像分档预算（O7/D4；数值属 RFC Q2.6「形状不变、数值可调」） ----
/** 卡结构当前版本（v1 = 无 schemaVersion 字段的旧卡） */
export const SCHEMA_CARD_SCHEMA_VERSION = 2;
/** 有界采样档每表默认采样行数 */
export const PROFILE_SAMPLE_ROWS_DEFAULT = 1000;
/** 有界采样档行数哨兵上限：≤ 该值的表给精确 rowCount，超出则 rowCount 缺省 */
export const PROFILE_BOUNDED_ROW_PROBE_ROWS = 1000;
/**
 * deep 档单表精确聚合的行数预算：行数哨兵实测超过即降级该表为 skipped
 * （不硬跑全表聚合；数值对齐 explainGuard 默认扫描预算 1,000,000）。
 */
export const PROFILE_DEEP_MAX_TABLE_ROWS = 1_000_000;
/** 单卡画像查询总数上限（含哨兵/聚合/细化；防大目录查询洪水） */
export const PROFILE_MAX_QUERIES_PER_CARD = 300;
/** 单卡画像 wall-clock 预算（毫秒）；超时后剩余表降级 skipped（目录保全） */
export const PROFILE_WALL_CLOCK_BUDGET_MS = 30_000;

const NUMERIC_OR_DATE_RE =
  /int|numeric|decimal|double|float|real|number|date|time|hugeint|bigint|smallint|tinyint/i;

/** 数值/日期列才记 min/max（文本列的 lexicographic 极值无分析价值） */
function isNumericOrDate(type: string): boolean {
  return NUMERIC_OR_DATE_RE.test(type);
}

/** JSON 安全化：BigInt → string（duckdb/pg 大数），Date → ISO，其余原样 */
export function normalizeCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** 采集期单表原始数据（采集器产出，构建器消费） */
export interface RawTableProfile {
  name: string;
  rowCount?: number;
  columns: { column: string; type: string }[];
  /** column 名 → distinct 计数（仅被剖析的列） */
  cardinalities?: Record<string, number>;
  /** column 名 → 值域（仅数值/日期列） */
  ranges?: Record<string, { min: string; max: string }>;
  /** column 名 → 高频取值（仅低基数列，已截断至 TOP_VALUES_MAX） */
  topValues?: Record<string, string[]>;
  /** 本表统计口径：exact/sampled/metadata（缺省 = legacy 未标注） */
  method?: StatMethod;
  /** 行数口径（rowCount 存在时应有值） */
  rowCountMethod?: StatMethod;
  /** 本表实际采到的样本行数（仅 bounded-sample 档） */
  sampledRows?: number;
}

/**
 * 纯函数构建：采集产物 → 结构卡（含预算截断）。
 * 截断顺序：表数 > CARD_MAX_TABLES → 列数 > PROFILE_MAX_COLUMNS → 落盘字节 > 64KB。
 * 画像分档元数据（profileMode/sampledRows/limits/sourceFingerprint/coverage）
 * 由采集器（collectSchemaCard）解析后经 input 注入；本函数只负责装配与盖章。
 */
export function buildSchemaCard(input: {
  sourceId: string;
  profiles: RawTableProfile[];
  allTables?: string[];
  generatedAt?: number;
  /** 画像档位（缺省 = legacy 旧口径，不标 profileMode） */
  profileMode?: SchemaProfileMode;
  /** 有界采样档样本行总数 */
  sampledRows?: number;
  /** 扫描侧预算元数据 */
  limits?: SchemaCardLimits;
  /** 表目录内容指纹 */
  sourceFingerprint?: string;
  /** per-table 覆盖记录 */
  profileCoverage?: TableProfileCoverage[];
  /** 卡结构版本（缺省盖当前版本；测试可注入 1 模拟旧卡） */
  schemaVersion?: number;
}): SchemaCard {
  let truncated = false;
  const tables: SchemaCardTable[] = [];

  for (const profile of input.profiles.slice(0, CARD_MAX_TABLES)) {
    const columns: SchemaCardColumn[] = profile.columns
      .slice(0, PROFILE_MAX_COLUMNS)
      .map((col) => {
        const out: SchemaCardColumn = { name: col.column, type: col.type };
        const card = profile.cardinalities?.[col.column];
        if (
          card !== undefined &&
          card <= LOW_CARDINALITY_THRESHOLD
        ) {
          out.cardinality = card;
          const tops = profile.topValues?.[col.column];
          if (tops && tops.length > 0) {
            out.topValues = tops.slice(0, TOP_VALUES_MAX);
          }
        }
        const range = profile.ranges?.[col.column];
        if (range && isNumericOrDate(col.type)) {
          out.min = range.min;
          out.max = range.max;
        }
        // 口径随统计项一起下沉（无统计的列也标 metadata 档口径）
        if (profile.method !== undefined) out.method = profile.method;
        return out;
      });
    if (profile.columns.length > PROFILE_MAX_COLUMNS) truncated = true;

    tables.push({
      name: profile.name,
      ...(profile.rowCount !== undefined ? { rowCount: profile.rowCount } : {}),
      ...(profile.rowCountMethod !== undefined
        ? { rowCountMethod: profile.rowCountMethod }
        : {}),
      columns,
    });
  }
  if (input.profiles.length > CARD_MAX_TABLES) truncated = true;

  let card: SchemaCard = {
    sourceId: input.sourceId,
    generatedAt: input.generatedAt ?? Date.now(),
    kind: "db-like",
    tables,
    // 目录保全（O7）：全表目录任何档位都产出，不因画像分档丢失
    ...(input.allTables && input.allTables.length > 0 ? { allTables: input.allTables } : {}),
    truncated,
    schemaVersion: input.schemaVersion ?? SCHEMA_CARD_SCHEMA_VERSION,
    ...(input.profileMode !== undefined ? { profileMode: input.profileMode } : {}),
    ...(input.sampledRows !== undefined ? { sampledRows: input.sampledRows } : {}),
    ...(input.limits !== undefined ? { limits: input.limits } : {}),
    ...(input.sourceFingerprint !== undefined ? { sourceFingerprint: input.sourceFingerprint } : {}),
    ...(input.profileCoverage !== undefined ? { profileCoverage: input.profileCoverage } : {}),
  };

  // 落盘字节预算：超限则逐表去 topValues → 截尾表 → 裁列，直至达标。
  // 每一步都严格缩小体积，保证终止（单表裁到 1 列仍超限则放弃收敛，
  // 由 store 层 64KB 防线抛错暴露——不在这里死循环硬压）。
  while (JSON.stringify(card).length > CARD_STORE_MAX_BYTES && card.tables.length > 0) {
    truncated = true;
    const withTops = card.tables.some((t) => t.columns.some((c) => c.topValues));
    if (withTops) {
      card = {
        ...card,
        truncated,
        tables: card.tables.map((t) => ({
          ...t,
          columns: t.columns.map((c) => {
            const { topValues, ...rest } = c;
            void topValues;
            return rest;
          }),
        })),
      };
    } else if (card.tables.length > 1) {
      card = {
        ...card,
        truncated,
        tables: card.tables.slice(0, Math.max(1, Math.floor(card.tables.length / 2))),
      };
    } else {
      const only = card.tables[0];
      if (only.columns.length <= 1) break;
      card = {
        ...card,
        truncated,
        tables: [
          { ...only, columns: only.columns.slice(0, Math.max(1, Math.floor(only.columns.length / 2))) },
        ],
      };
    }
  }
  return { ...card, truncated };
}

/** 纯工具型源结构卡：仅工具摘要，不探查数据 */
export function buildToolsOnlyCard(input: {
  sourceId: string;
  tools: SchemaCardToolSummary[];
  generatedAt?: number;
  kind?: "tools-only" | "mcp";
}): SchemaCard {
  return {
    sourceId: input.sourceId,
    generatedAt: input.generatedAt ?? Date.now(),
    kind: input.kind ?? "mcp",
    tables: [],
    toolSummaries: input.tools.slice(0, 30).map((t) => ({
      name: t.name,
      ...(t.description ? { description: t.description.slice(0, 120) } : {}),
    })),
    truncated: input.tools.length > 30,
    schemaVersion: SCHEMA_CARD_SCHEMA_VERSION,
  };
}

/** 向后兼容别名 */
export const buildMcpToolCard = buildToolsOnlyCard;

export interface RenderCardOptions {
  budgetBytes?: number;
  queryHint?: string;
}

/** 常见数仓/业务实体中英文语义映射词典（双向赋能召回） */
const BUSINESS_SYNONYM_MAP: Record<string, string[]> = {
  order: ["订单", "交易", "工单", "成单"],
  user: ["用户", "客户", "账号", "买家", "会员", "人群"],
  customer: ["客户", "用户", "买家", "客群"],
  member: ["会员", "vip", "用户"],
  payment: ["支付", "付款", "结算", "收款"],
  pay: ["支付", "付款", "结算"],
  product: ["商品", "产品", "物料", "品类", "货品", "sku", "spu"],
  item: ["商品", "条目", "明细", "项"],
  refund: ["退款", "售后", "退货"],
  lead: ["线索", "获客", "潜客", "商机"],
  channel: ["渠道", "来源", "推广", "投放"],
  amount: ["金额", "总额", "交易额", "钱", "数额"],
  price: ["价格", "单价", "客单价", "售价"],
  cost: ["成本", "费用", "支出", "开销", "cac"],
  revenue: ["营收", "收入", "营业额", "gmv"],
  log: ["日志", "记录", "轨迹", "埋点"],
  event: ["事件", "行为", "动作"],
  issue: ["缺陷", "问题", "bug", "任务", "故障"],
  commit: ["提交", "代码", "变更"],
};

/**
 * 依据用户提问相关度对表画像进行评分：
 * 提问中命中的表排前；支持中英文同义词召回（如“订单”精准命中 orders 表）；
 * 无提问提示时得分为 0（回退行数降序）。
 */
export function scoreTableRelevance(
  table: SchemaCardTable,
  queryHint?: string
): number {
  if (!queryHint || typeof queryHint !== "string") return 0;
  const q = queryHint.toLowerCase().trim();
  if (!q) return 0;

  let score = 0;
  const tblName = table.name.toLowerCase();

  // 表名完全命中或子串包含
  if (q.includes(tblName)) score += 30;
  else if (tblName.includes(q)) score += 15;

  // 单词分词匹配
  const tokens = q
    .split(/[\s,._/\\:;!?'"()#@%^&*+-]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

  for (const token of tokens) {
    if (tblName.includes(token)) score += 10;
  }

  // 中英同义词语义关联加分
  for (const [enKey, cnList] of Object.entries(BUSINESS_SYNONYM_MAP)) {
    const tableMatchesEn = tblName.includes(enKey);
    const queryMatchesCn = cnList.some((cn) => q.includes(cn));
    if (tableMatchesEn && queryMatchesCn) {
      score += 25; // 中文提问命中英文表名（如：提问含“订单”，表名为 orders）
    }

    const tableMatchesCn = cnList.some((cn) => tblName.includes(cn));
    const queryMatchesEn = q.includes(enKey);
    if (tableMatchesCn && queryMatchesEn) {
      score += 25; // 英文提问命中带中文表名
    }
  }

  // 字段名命中
  for (const col of table.columns) {
    const colName = col.name.toLowerCase();
    if (q.includes(colName)) score += 5;
    for (const token of tokens) {
      if (colName === token) score += 3;
      else if (colName.includes(token)) score += 1;
    }
    // 字段同义词
    for (const [enKey, cnList] of Object.entries(BUSINESS_SYNONYM_MAP)) {
      if (colName.includes(enKey) && cnList.some((cn) => q.includes(cn))) {
        score += 8;
      }
    }
  }

  return score;
}

/**
 * 结构卡 → prompt markdown 附录（预算 CARD_RENDER_BUDGET_BYTES）。
 * 支持提问上下文相关度优先重排，行数多的表次优保留；超预算截断并标注。
 */
export function renderCardForPrompt(
  card: SchemaCard,
  budgetOrOptions: number | RenderCardOptions = CARD_RENDER_BUDGET_BYTES
): string {
  const opts: RenderCardOptions =
    typeof budgetOrOptions === "number"
      ? { budgetBytes: budgetOrOptions }
      : budgetOrOptions ?? {};
  const budgetBytes = opts.budgetBytes ?? CARD_RENDER_BUDGET_BYTES;
  const queryHint = opts.queryHint;

  const generatedAt = new Date(card.generatedAt).toISOString().slice(0, 16).replace("T", " ");
  const lines: string[] = [];
  const isToolsCard = card.kind === "tools-only" || card.kind === "mcp";
  const header = isToolsCard
    ? `### 数据源 ${card.sourceId} 工具卡（生成于 ${generatedAt}）`
    : `### 数据源 ${card.sourceId} 结构卡（生成于 ${generatedAt}）`;
  lines.push(header);

  if (isToolsCard) {
    for (const t of card.toolSummaries ?? []) {
      lines.push(`- ${t.name}${t.description ? `：${t.description}` : ""}`);
    }
  } else {
    // 排序策略：相关度优先，相关度相同时行数多的优先
    const sorted = [...card.tables].sort((a, b) => {
      const scoreA = scoreTableRelevance(a, queryHint);
      const scoreB = scoreTableRelevance(b, queryHint);
      if (scoreA !== scoreB) return scoreB - scoreA;
      return (b.rowCount ?? 0) - (a.rowCount ?? 0);
    });

    const renderedTableNames = new Set<string>();
    for (const table of sorted) {
      renderedTableNames.add(table.name);
      const cols = table.columns
        .map((c) => {
          let s = `${c.name} ${c.type}`;
          if (c.cardinality !== undefined) {
            s += `(${c.cardinality} 值`;
            if (c.topValues && c.topValues.length > 0) {
              s += `: ${c.topValues.slice(0, 5).join("/")}${c.topValues.length > 5 ? "/…" : ""}`;
            }
            s += ")";
          }
          if (c.min !== undefined && c.max !== undefined) {
            s += `[${c.min} ~ ${c.max}]`;
          }
          return s;
        })
        .join("，");
      const rows =
        table.rowCount !== undefined ? `约 ${table.rowCount.toLocaleString()} 行` : "";
      lines.push(`- ${table.name}${rows ? `（${rows}）` : ""}：${cols}`);
    }

    // L1 目录补充：若有未展开画像的其余可用表，附带紧凑清单（便于 LLM 知悉全库可用表）
    if (card.allTables && card.allTables.length > 0) {
      const remaining = card.allTables.filter((t) => !renderedTableNames.has(t));
      if (remaining.length > 0) {
        lines.push(`- 其余可用数据表清单（共 ${remaining.length} 张）：${remaining.join("、")}`);
      }
    }

    // 统计口径注记（O7 统计语义先行）：样本推断不得进 prompt 当全量事实
    if (card.profileMode === "bounded-sample") {
      lines.push("（注：以上基数/高频值/值域为有界采样统计——样本非全量，仅供语义参考）");
    } else if (card.profileMode === "metadata") {
      lines.push("（注：目录级画像，未含行数与统计信息）");
    }
  }
  if (card.truncated) lines.push("（内容已按预算截断）");

  // 预算截断：超预算时逐行裁掉尾部内容行（保留头部与截断标注），
  // 每轮严格减少一行，保证终止。
  const TRUNCATION_NOTE = "（内容已按预算截断）";
  const fits = (ls: string[]) =>
    Buffer.byteLength(ls.join("\n"), "utf-8") <= budgetBytes;
  if (fits(lines)) return lines.join("\n");

  const headLine = lines[0];
  const body = lines.slice(1).filter((l) => !l.includes("已按预算截断"));
  while (body.length > 0) {
    body.pop();
    const candidate = [headLine, ...body, TRUNCATION_NOTE];
    if (fits(candidate)) return candidate.join("\n");
  }
  // 极端：仅头部就超预算（异常长的 sourceId），返回头部由调用侧日志暴露
  return headLine;
}

// ---- 采集器（IO 边界；探针抽象使测试零数据库） ----

export interface SchemaProbe {
  listTables(): Promise<{ table: string }[]>;
  describeTable(table: string): Promise<{ column: string; type: string }[]>;
  query(sql: string): Promise<Record<string, unknown>[]>;
}

export interface CollectOptions {
  /** 标识符引用（postgres/duckdb 双引号，mysql 反引号） */
  quoteIdent: (name: string) => string;
  /** 单表剖析列数上限（默认 PROFILE_MAX_COLUMNS） */
  maxColumns?: number;
  /**
   * 画像档位（O7/D4 三档）：metadata=目录+列型零聚合 / bounded-sample=有界采样 /
   * deep=精确全量聚合（含行数哨兵预算）。缺省 = legacy 形态（全量聚合、无哨兵、
   * 无口径标注）——低层原语对既有直接调用方保持旧语义；分档语义集中在
   * collectSchemaCard 编排层。
   */
  depth?: SchemaProfileDepth;
  /** bounded-sample 档采样参数（缺省 LIMIT N 通用形态；duckdb 可选 TABLESAMPLE） */
  sample?: { rows?: number; mode?: "tablesample" | "limit" };
  /** bounded 档行数哨兵上限（默认 PROFILE_BOUNDED_ROW_PROBE_ROWS） */
  rowProbeRows?: number;
  /** deep 档单表精确聚合行数预算（默认 PROFILE_DEEP_MAX_TABLE_ROWS；超限抛 TableProfileSkipped） */
  maxTableRows?: number;
}

/** 预算降级信号（行数哨兵实测超预算）：collectSchemaCard 捕获后记 coverage skipped */
export class TableProfileSkipped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TableProfileSkipped";
  }
}

/**
 * 取消信号（TASK-128）：AbortSignal 传导 executor 后，manager 探针把
 * canceled 报告转译为此错误——collectSchemaCard 捕获后该表记 coverage
 * cancelled，并停止后续表（后续表由循环顶的 abort 检查逐表标注）。
 */
export class SchemaProfileCancelled extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaProfileCancelled";
  }
}

/**
 * 行数哨兵（deep/bounded 档的执行前预算门禁）：
 * `SELECT COUNT(*) FROM (SELECT 1 FROM t LIMIT bound+1)`。
 * LIMIT 无 ORDER BY 在各方言均早停——取回行数上限即扫描上限（最坏代价
 * bound+1 行）；≤bound 时返回值即精确表行数，>bound 只证明「超预算」。
 * 结果不可解析时返回 overBudget=false（fail-open：门禁失效不阻断采集）。
 *
 * 落地口径说明（O7）：任务原文「前置 EXPLAIN estimated-rows 阈值」在冻结边界
 * 下（sqlGuard 仅放行 SELECT/WITH，manager 探针不透出 executor 的
 * explainReport.estimatedRows）以有界行数哨兵等价实现——同样是执行前预算
 * 门禁，且预算内返回值为精确行数而非估算值。见任务报告「待裁决项」。
 */
async function probeTableRowCount(
  probe: SchemaProbe,
  q: (name: string) => string,
  table: string,
  bound: number
): Promise<{ rows: number | null; overBudget: boolean }> {
  const rows = await probe.query(
    `SELECT COUNT(*) AS "n" FROM (SELECT 1 FROM ${q(table)} LIMIT ${
      bound + 1
    }) AS ${q("__rowprobe")}`
  );
  const raw = rows[0]?.n;
  if (raw === undefined || raw === null) return { rows: null, overBudget: false };
  const n = Number(normalizeCellValue(raw));
  if (!Number.isFinite(n)) return { rows: null, overBudget: false };
  return { rows: n, overBudget: n > bound };
}

/** 有界采样子句：duckdb TABLESAMPLE / 其余方言 LIMIT（无 ORDER BY 早停语义） */
function sampleClause(mode: "tablesample" | "limit", rows: number): string {
  return mode === "tablesample" ? `USING SAMPLE ${rows} ROWS` : `LIMIT ${rows}`;
}

interface ColumnAggregate {
  /** 采样档为样本行数；deep/legacy 为表行数（别名沿用 "rowCount"） */
  rowCount: unknown;
  cardinalities: Record<string, number>;
  ranges: Record<string, { min: string; max: string }>;
}

/** 第一遍聚合：rowCount + 各列 distinct + 数值/日期值域（可选采样包裹） */
async function runColumnAggregate(
  probe: SchemaProbe,
  q: (name: string) => string,
  table: string,
  columns: { column: string; type: string }[],
  sample?: { rows: number; mode: "tablesample" | "limit" }
): Promise<ColumnAggregate> {
  const selects: string[] = [`COUNT(*) AS "rowCount"`];
  columns.forEach((col, i) => {
    selects.push(`COUNT(DISTINCT ${q(col.column)}) AS "card_${i}"`);
    if (isNumericOrDate(col.type)) {
      selects.push(`MIN(${q(col.column)}) AS "min_${i}"`);
      selects.push(`MAX(${q(col.column)}) AS "max_${i}"`);
    }
  });
  const source = sample
    ? `(SELECT ${columns.map((c) => q(c.column)).join(", ")} FROM ${q(table)} ${sampleClause(sample.mode, sample.rows)}) AS ${q("__sample")}`
    : q(table);
  const aggregateRows = await probe.query(
    `SELECT ${selects.join(", ")} FROM ${source}`
  );
  const agg = aggregateRows[0] ?? {};

  const cardinalities: Record<string, number> = {};
  const ranges: Record<string, { min: string; max: string }> = {};
  columns.forEach((col, i) => {
    const cardRaw = agg[`card_${i}`];
    if (cardRaw !== undefined && cardRaw !== null) {
      cardinalities[col.column] = Number(normalizeCellValue(cardRaw));
    }
    const minRaw = agg[`min_${i}`];
    const maxRaw = agg[`max_${i}`];
    if (minRaw !== undefined && minRaw !== null) {
      ranges[col.column] = {
        min: normalizeCellValue(minRaw),
        max: normalizeCellValue(maxRaw),
      };
    }
  });
  return { rowCount: agg.rowCount, cardinalities, ranges };
}

/** 第二遍：低基数列 topValues（频次降序，封顶；可选采样包裹） */
async function collectTopValues(
  probe: SchemaProbe,
  q: (name: string) => string,
  table: string,
  columns: { column: string; type: string }[],
  cardinalities: Record<string, number>,
  sample?: { rows: number; mode: "tablesample" | "limit" }
): Promise<Record<string, string[]>> {
  const topValues: Record<string, string[]> = {};
  const lowCardCols = columns.filter(
    (col) =>
      cardinalities[col.column] !== undefined &&
      cardinalities[col.column] > 0 &&
      cardinalities[col.column] <= LOW_CARDINALITY_THRESHOLD
  );
  for (const col of lowCardCols.slice(0, TOP_VALUE_QUERIES_PER_TABLE)) {
    try {
      const source = sample
        ? `(SELECT ${q(col.column)} FROM ${q(table)} ${sampleClause(sample.mode, sample.rows)}) AS ${q("__sample")}`
        : q(table);
      const rows = await probe.query(
        `SELECT ${q(col.column)} AS "v", COUNT(*) AS "c" FROM ${source} GROUP BY ${q(col.column)} ORDER BY "c" DESC LIMIT ${TOP_VALUES_MAX}`
      );
      topValues[col.column] = rows.map((r) => normalizeCellValue(r.v));
    } catch {
      // 单列细化失败不阻断其余列
    }
  }
  return topValues;
}

/**
 * 采集单表画像（分档）：
 * - metadata：目录 + 列型即终态，零聚合查询（远端默认档的成本底线）；
 * - bounded-sample：行数哨兵（≤上限给精确 rowCount）+ 采样聚合推断
 *   cardinality/topValues/ranges（method="sampled"，样本行数回传）；
 * - deep（显式触发）：行数哨兵预算门禁——实测超预算抛 TableProfileSkipped
 *   （该表降级 skipped，不硬跑全表聚合），预算内全量聚合（method="exact"）；
 * - 缺省（未传 depth）：legacy 形态，行为与口径标注与历史版本逐字一致。
 * 单表失败不拖垮整卡（由调用方 try/catch 后跳过）。
 */
export async function collectTableProfile(
  probe: SchemaProbe,
  table: string,
  opts: CollectOptions
): Promise<RawTableProfile> {
  const q = opts.quoteIdent;
  const maxColumns = opts.maxColumns ?? PROFILE_MAX_COLUMNS;
  const depth = opts.depth;
  const columns = (await probe.describeTable(table)).slice(0, maxColumns);
  if (columns.length === 0) {
    return depth === "metadata"
      ? { name: table, columns: [], method: "metadata" }
      : { name: table, columns: [] };
  }

  // metadata 档：零聚合
  if (depth === "metadata") {
    return { name: table, columns, method: "metadata" };
  }

  // bounded-sample 档：哨兵给小表精确行数 + 采样聚合（近似口径）
  if (depth === "bounded-sample") {
    const sampleRows = opts.sample?.rows ?? PROFILE_SAMPLE_ROWS_DEFAULT;
    const sampleMode = opts.sample?.mode ?? "limit";
    const sentinel = await probeTableRowCount(
      probe,
      q,
      table,
      opts.rowProbeRows ?? PROFILE_BOUNDED_ROW_PROBE_ROWS
    );
    const rowCount =
      sentinel.rows !== null && !sentinel.overBudget ? sentinel.rows : undefined;

    const agg = await runColumnAggregate(probe, q, table, columns, {
      rows: sampleRows,
      mode: sampleMode,
    });
    const topValues = await collectTopValues(
      probe,
      q,
      table,
      columns,
      agg.cardinalities,
      { rows: sampleRows, mode: sampleMode }
    );
    return {
      name: table,
      ...(rowCount !== undefined
        ? { rowCount, rowCountMethod: "exact" as const }
        : {}),
      columns,
      cardinalities: agg.cardinalities,
      ranges: agg.ranges,
      topValues,
      method: "sampled",
      sampledRows: agg.rowCount !== undefined && agg.rowCount !== null
        ? Number(normalizeCellValue(agg.rowCount))
        : undefined,
    };
  }

  // deep 档：行数哨兵预算门禁，超限降级（不硬跑全表聚合）
  if (depth === "deep") {
    const sentinel = await probeTableRowCount(
      probe,
      q,
      table,
      opts.maxTableRows ?? PROFILE_DEEP_MAX_TABLE_ROWS
    );
    if (sentinel.overBudget) {
      throw new TableProfileSkipped(
        `行数超预算（哨兵实测 > ${opts.maxTableRows ?? PROFILE_DEEP_MAX_TABLE_ROWS}），已降级跳过精确聚合`
      );
    }
  }

  // deep / legacy：全量聚合 + 低基数 topValues
  const agg = await runColumnAggregate(probe, q, table, columns);
  const topValues = await collectTopValues(probe, q, table, columns, agg.cardinalities);
  const isDeep = depth === "deep";
  return {
    name: table,
    rowCount:
      agg.rowCount !== undefined && agg.rowCount !== null
        ? Number(normalizeCellValue(agg.rowCount))
        : undefined,
    columns,
    cardinalities: agg.cardinalities,
    ranges: agg.ranges,
    topValues,
    ...(isDeep ? { method: "exact" as const, rowCountMethod: "exact" as const } : {}),
  };
}

// ---- 画像档位通道（manager 冻结边界下的最小穿线） ----
//
// profileDepth 从 HTTP 到采集器的路径：
//   http: primeProfileDepth(id, depth)           → 显式档（pendingExplicit）
//   lifecycle.refresh: 取走显式档 + 写生效档      → effective = explicit ?? 默认档
//   lifecycle.scheduleBuild（自动重建）: 只写默认档 → 显式档不被自动构建抢占
//   collectSchemaCard: takeEffectiveProfileDepth → 一次性消费生效档
//
// 关键时序性质：显式档只被「手动 refresh」路径消费——即使 refresh 排在一条
// 已入队的自动重建之后（配置变更撞上显式刷新），自动重建用的是默认档，
// 显式档完整保留给随后的手动重建，不丢失、不被误用。

const pendingExplicitDepths = new Map<string, SchemaProfileDepth>();
const effectiveDepths = new Map<string, SchemaProfileDepth>();

/** 注入显式档（HTTP profileDepth 参数唯一入口；由 lifecycle.refresh 消费） */
export function primeProfileDepth(sourceId: string, depth: SchemaProfileDepth): void {
  pendingExplicitDepths.set(sourceId, depth);
}

/** lifecycle.refresh 专用：取走显式档（一次性；自动重建路径不得调用） */
export function takeExplicitProfileDepth(sourceId: string): SchemaProfileDepth | undefined {
  const d = pendingExplicitDepths.get(sourceId);
  pendingExplicitDepths.delete(sourceId);
  return d;
}

/** lifecycle 构建启动前写入生效档（自动重建=默认档；refresh=显式档 ?? 默认档） */
export function setEffectiveProfileDepth(sourceId: string, depth: SchemaProfileDepth): void {
  effectiveDepths.set(sourceId, depth);
}

/** 采集器构建开始消费生效档（一次性，防跨刷新泄漏） */
export function takeEffectiveProfileDepth(sourceId: string): SchemaProfileDepth | undefined {
  const d = effectiveDepths.get(sourceId);
  effectiveDepths.delete(sourceId);
  return d;
}

/** 只读查看显式档（测试/诊断；不消费） */
export function peekPrimedProfileDepth(sourceId: string): SchemaProfileDepth | undefined {
  return pendingExplicitDepths.get(sourceId);
}

/** 只读查看生效档（测试/诊断；不消费） */
export function peekEffectiveProfileDepth(sourceId: string): SchemaProfileDepth | undefined {
  return effectiveDepths.get(sourceId);
}

/** 清空档位通道（测试隔离用） */
export function clearProfileDepthChannels(sourceId?: string): void {
  if (sourceId !== undefined) {
    pendingExplicitDepths.delete(sourceId);
    effectiveDepths.delete(sourceId);
  } else {
    pendingExplicitDepths.clear();
    effectiveDepths.clear();
  }
}

/** HTTP 入参归一：合法档位原样返回，非法返回 null（调用方 400） */
export function normalizeProfileDepth(v: unknown): SchemaProfileDepth | null {
  return v === "metadata" || v === "bounded-sample" || v === "deep" ? v : null;
}

/**
 * D4 远端/本地判定：按 datasource kind 与连接配置判定——
 * - file 源（本地 DuckDB 文件库）：本地；
 * - dbType=duckdb / dbType=sqlite（嵌入式库，连接串=本地文件路径）：本地；
 * - 其余（postgres/mysql/clickhouse 等网络服务）：远端。
 */
export function isLocalProfileSource(source: {
  kind: string;
  dbType?: unknown;
}): boolean {
  if (source.kind === "file") return true;
  if (source.kind !== "db") return false;
  const t = String(source.dbType ?? "");
  return t === "duckdb" || t === "sqlite";
}

/**
 * 档位判定（D4）：显式档优先（deep 须显式）；远端默认 metadata（零聚合），
 * 本地（file/DuckDB）默认 bounded-sample（保留积极画像）。
 */
export function resolveProfileDepthForSource(
  source: { kind: string; dbType?: unknown },
  explicit?: SchemaProfileDepth | null
): SchemaProfileDepth {
  if (explicit) return explicit;
  // D4（用户已确认决策）：远端数据库默认**有界采样**（bounded-sample），
  // 本地源同为 bounded-sample——默认档统一有界，metadata 档保留为显式选项。
  // 修正记录：任务卡初版按「远端默认 metadata」实现，lead 裁决以 D4 决策字面为准
  // （DEC-1798185450706 待裁决项 2）。
  return "bounded-sample";
}

/** 表目录内容指纹：sha256 前 16 hex（已描述列型的表带列清单参与哈希） */
function computeSourceFingerprint(
  allTables: string[],
  profiles: RawTableProfile[]
): string {
  const byName = new Map(profiles.map((p) => [p.name, p]));
  const lines = [...allTables]
    .sort()
    .map((name) => {
      const p = byName.get(name);
      if (!p) return name;
      return `${name}(${p.columns.map((c) => `${c.column}:${c.type}`).join(",")})`;
    });
  return createHash("sha256").update(lines.join("\n"), "utf-8").digest("hex").slice(0, 16);
}

export interface CollectSchemaCardOptions {
  sourceId: string;
  probe: SchemaProbe;
  quoteIdent: (name: string) => string;
  /**
   * 显式档位：优先于 primed 通道；两者皆缺省回退 "deep"（发布面 API 兼容——
   * 生产路径由 cardLifecycle 在每次构建前注入按源判定的档位，不会走到回退）。
   */
  profileDepth?: SchemaProfileDepth;
  /** bounded 档采样策略与行数（缺省 LIMIT + PROFILE_SAMPLE_ROWS_DEFAULT） */
  sample?: { rows?: number; mode?: "tablesample" | "limit" };
  generatedAt?: number;
  /** 预算注入（测试/嵌入场景；缺省模块常量，元数据随卡落盘） */
  maxQueriesPerCard?: number;
  wallClockBudgetMs?: number;
  rowProbeRows?: number;
  maxTableRows?: number;
  /**
   * 取消信号（TASK-128）：中止后剩余表标 coverage cancelled（已完成表保留）；
   * 在飞 statement 的取消由探针层把 canceled 报告转译为 SchemaProfileCancelled。
   */
  signal?: AbortSignal;
  /** 逐表进度回传（job.progress 载荷；目录清单确定后先报 (0, total)） */
  onProgress?: SchemaProgressCallback;
  /** 协作停检查（source-changed 作废：表边界生效，不打断在飞 statement） */
  shouldStop?: () => boolean;
}

/**
 * 采集整库画像（分档编排）：
 * - 档位解析：显式参数 > primed 通道 > "deep" 兼容回退；
 * - 目录保全（O7）：allTables 全表目录任何档位都产出；
 * - 预算（D4：简单计数，不建通用任务平台）：查询总数 + wall-clock 两个
 *   简单上限，超限后剩余表降级 skipped（原因入 coverage），已产出部分保留；
 * - coverage：每表 profiled/sampled/skipped/failed + 原因，单表失败不拖垮整卡；
 * - 取消/作废（TASK-128）：signal 中止（用户取消，在飞 statement 已被探针层
 *   打断）或 shouldStop（源变更协作停，表边界生效）→ 剩余表逐张标 coverage
 *   cancelled，已完成表保留；onProgress 逐表回传进度（totalTables=本次调度
 *   画像的表数，≤ CARD_MAX_TABLES）。
 */
export async function collectSchemaCard(
  input: CollectSchemaCardOptions
): Promise<SchemaCard> {
  const depth =
    input.profileDepth ??
    takeEffectiveProfileDepth(input.sourceId) ??
    takeExplicitProfileDepth(input.sourceId) ??
    "deep";
  const maxQueriesPerCard = input.maxQueriesPerCard ?? PROFILE_MAX_QUERIES_PER_CARD;
  const wallClockBudgetMs = input.wallClockBudgetMs ?? PROFILE_WALL_CLOCK_BUDGET_MS;
  const deadline = Date.now() + wallClockBudgetMs;

  let queryCount = 0;
  const countedProbe: SchemaProbe = {
    listTables: () => input.probe.listTables(),
    describeTable: (t) => input.probe.describeTable(t),
    query: async (sql) => {
      queryCount += 1;
      return input.probe.query(sql);
    },
  };

  const tables = await input.probe.listTables();
  const allTables = tables.map((t) => t.table);
  const scheduled = tables.slice(0, CARD_MAX_TABLES);
  const totalTables = scheduled.length;
  const reportProgress = (): void => {
    input.onProgress?.({ doneTables: coverage.length, totalTables });
  };
  const stopRequested = (): boolean =>
    input.signal?.aborted === true || input.shouldStop?.() === true;
  const cancelReason = (): string =>
    input.signal?.aborted === true ? "任务已取消" : "源已变更，刷新作废";
  input.onProgress?.({ doneTables: 0, totalTables });
  const profiles: RawTableProfile[] = [];
  const coverage: TableProfileCoverage[] = [];

  for (const t of scheduled) {
    if (stopRequested()) {
      // 取消/作废：本表未执行，标 cancelled；已完成表保留原 coverage
      coverage.push({ table: t.table, status: "cancelled", reason: cancelReason() });
      reportProgress();
      continue;
    }
    if (Date.now() > deadline) {
      coverage.push({ table: t.table, status: "skipped", reason: "wall-clock 预算用尽" });
      reportProgress();
      continue;
    }
    if (queryCount >= maxQueriesPerCard) {
      coverage.push({ table: t.table, status: "skipped", reason: "查询数预算用尽" });
      reportProgress();
      continue;
    }
    try {
      const profile = await collectTableProfile(countedProbe, t.table, {
        quoteIdent: input.quoteIdent,
        depth,
        sample: input.sample,
        rowProbeRows: input.rowProbeRows,
        maxTableRows: input.maxTableRows,
      });
      profiles.push(profile);
      coverage.push({
        table: t.table,
        status:
          depth === "metadata"
            ? "skipped" // 设计性跳过：仅目录与列型，零聚合（分档默认，非失败）
            : depth === "bounded-sample"
              ? "sampled"
              : "profiled",
        ...(depth === "metadata" ? { reason: "metadata 档（仅目录与列型，零聚合）" } : {}),
      });
    } catch (err) {
      if (err instanceof TableProfileSkipped) {
        // 预算降级：预期内的分档行为，不告警，原因入 coverage
        coverage.push({ table: t.table, status: "skipped", reason: err.message });
      } else if (err instanceof SchemaProfileCancelled || input.signal?.aborted) {
        // 在飞 statement 被取消：该表标 cancelled，后续表由循环顶检查逐表标注
        coverage.push({ table: t.table, status: "cancelled", reason: cancelReason() });
      } else {
        console.warn(
          `[schema-card] 剖析表 ${t.table} 失败（跳过）:`,
          err instanceof Error ? err.message : err
        );
        coverage.push({
          table: t.table,
          status: "failed",
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    reportProgress();
  }

  const sampledRowsTotal = profiles.reduce((sum, p) => sum + (p.sampledRows ?? 0), 0);
  return buildSchemaCard({
    sourceId: input.sourceId,
    profiles,
    allTables: allTables.length > 0 ? allTables : undefined,
    generatedAt: input.generatedAt,
    profileMode: depth,
    ...(depth === "bounded-sample" && sampledRowsTotal > 0
      ? { sampledRows: sampledRowsTotal }
      : {}),
    limits: {
      maxTables: CARD_MAX_TABLES,
      maxColumns: PROFILE_MAX_COLUMNS,
      maxSampleRows: input.sample?.rows ?? PROFILE_SAMPLE_ROWS_DEFAULT,
      maxQueriesPerCard,
      maxTableRowsForExactCount: input.maxTableRows ?? PROFILE_DEEP_MAX_TABLE_ROWS,
      wallClockBudgetMs,
    },
    sourceFingerprint: computeSourceFingerprint(allTables, profiles),
    profileCoverage: coverage,
  });
}

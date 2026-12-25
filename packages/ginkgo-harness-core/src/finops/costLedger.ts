import fs from "node:fs";
import path from "node:path";
import { importRedisConstructor, type RedisLike } from "../stream/redisTaskStore";

/**
 * 成本台账与配额（WS-11）：
 * token 计量从「遥测事件流里的数字」升级为「可持久化、可查询、可准入拦截的账」。
 *
 * - 写入点：handler onFinish（task_finish 处），口径 = SDK 累计值（与遥测一致）
 * - 准入点：QuotaPolicy 存在且租户滚动窗累计超限 → 429（与单任务预算正交）
 * - 多副本部署必须注入 RedisCostLedger：进程内实现等于每实例一份额度，语义错误
 *
 * 台账失败绝不阻塞主链路：record 由调用方 fire-and-forget + catch。
 */

export interface UsageRecord {
  runId: string;
  /** WS-10 租户命名空间；未注入 authenticate 时为 "anon" */
  tenantId: string;
  sessionId?: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** Prompt Caching 命中读取 token 数（可选） */
  cachedPromptTokens?: number;
  /** 思考/推理 token 数（可选） */
  reasoningTokens?: number;
  /** 单价表命中时计算；缺单价则 undefined（只记量不记钱） */
  costUsd?: number;
  finishedAt: number;
}

export interface CostLedger {
  record(entry: UsageRecord): Promise<void>;
  /** 窗口期累计（配额判定用）；windowMs 滚动窗，截止 now */
  sumUsage(tenantId: string, windowMs: number): Promise<{ tokens: number; costUsd: number }>;
}

/** 配额策略（可选注入；缺省不启用，行为与现状一致） */
export interface QuotaPolicy {
  /** 每租户滚动窗 token 上限（prompt+completion 总和）；累计 >= 上限时新任务 429 */
  tenantTokenLimit?: number;
  /** 滚动窗宽度；缺省 24h */
  windowMs?: number;
}

export const DEFAULT_QUOTA_WINDOW_MS = 86_400_000;

// ========== 计价表（用户维护，零硬编码；热加载沿用 mtime 检查模式） ==========

/** 模型单价：USD / 1M tokens（支持标准/缓存/推理分档计价） */
export interface ModelPricing {
  input: number;
  output: number;
  /** Prompt Cache 命中读取单价（USD / 1M tokens）；缺省按 input * 0.5 计算 */
  cacheRead?: number;
  /** 思考/推理 token 单价（USD / 1M tokens）；缺省按 output 计算 */
  reasoning?: number;
}

const DEFAULT_LEDGER_MAX_RECORDS = 10_000;

/**
 * finops 存储根解析优先级：HARNESS_FINOPS_STORAGE_PATH（envLoader 已声明的
 * finops.storagePath 正名，语义为台账 ndjson 文件路径；取其所在目录作为
 * finops 资源根）＞ 旧名 LLM_COST_STORE_PATH（@deprecated 兼容兜底，旧部署
 * 的成本台账 env；「所在目录兼作计价表根」的文档承诺对旧配置同样成立）＞
 * cwd 兜底——长驻进程可能在任意目录启动，依赖 cwd 的隐式约定不可靠；
 * 部署环境应显式设置正名 env 指向持久化位置。
 */
function resolveFinopsStorageDir(): string {
  const storagePath =
    process.env.HARNESS_FINOPS_STORAGE_PATH?.trim() ||
    process.env.LLM_COST_STORE_PATH?.trim();
  if (storagePath) return path.dirname(path.resolve(storagePath));
  // cwd 兜底：与历史行为一致（仓库内开发 ./data、./config）
  return process.cwd();
}

/**
 * 计价表缺省路径：finops 资源根下的 config/model-pricing.json。
 * 惰性求值（构造时实时读 env）——模块加载时机早于测试/部署脚本的 env
 * 设置，模块级常量会把首次求值结果钉死，导致 env 后设无效。
 */
function defaultPricingPath(): string {
  return path.join(resolveFinopsStorageDir(), "config", "model-pricing.json");
}

/**
 * config/model-pricing.json：`{ "gpt-4o": { "input": 2.5, "output": 10, "cacheRead": 1.25 }, ... }`。
 * 模型名前缀匹配（最长前缀优先，同 context.ts 窗口表语义）；文件缺失/未命中
 * = 只记量不记钱，不阻塞任何主链路。
 * 支持传入文件路径或直接传入内存价格映射表。
 */
export class ModelPricingTable {
  readonly #configPath?: string;
  #staticTable?: Record<string, ModelPricing>;
  #cache: Record<string, ModelPricing> | null = null;
  #mtimeMs = -1;

  constructor(configOrPath: string | Record<string, ModelPricing> = defaultPricingPath()) {
    if (typeof configOrPath === "string") {
      this.#configPath = configOrPath;
    } else {
      this.#staticTable = { ...configOrPath };
    }
  }

  /** 文件 mtime 变化时重载（改 config 无需重启进程）；读失败静默清空缓存 */
  reloadIfChanged(): void {
    if (this.#staticTable) return;
    if (!this.#configPath) return;
    try {
      const stat = fs.statSync(this.#configPath);
      if (stat.mtimeMs === this.#mtimeMs) return;
      this.#mtimeMs = stat.mtimeMs;
      const parsed: unknown = JSON.parse(fs.readFileSync(this.#configPath, "utf-8"));
      if (!parsed || typeof parsed !== "object") {
        this.#cache = null;
        return;
      }
      const entries: Record<string, ModelPricing> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (
          value &&
          typeof value === "object" &&
          typeof (value as ModelPricing).input === "number" &&
          typeof (value as ModelPricing).output === "number"
        ) {
          entries[key] = value as ModelPricing;
        }
      }
      this.#cache = entries;
    } catch {
      this.#cache = null;
      this.#mtimeMs = -1;
    }
  }

  /** 最长前缀匹配；未命中返回 undefined */
  priceFor(model: string): ModelPricing | undefined {
    if (this.#staticTable) {
      const lower = model.toLowerCase();
      let best: string | undefined;
      for (const key of Object.keys(this.#staticTable)) {
        if (
          lower.startsWith(key.toLowerCase()) &&
          (best === undefined || key.length > best.length)
        ) {
          best = key;
        }
      }
      return best === undefined ? undefined : this.#staticTable[best];
    }

    this.reloadIfChanged();
    const table = this.#cache;
    if (!table) return undefined;
    const lower = model.toLowerCase();
    let best: string | undefined;
    for (const key of Object.keys(table)) {
      if (
        lower.startsWith(key.toLowerCase()) &&
        (best === undefined || key.length > best.length)
      ) {
        best = key;
      }
    }
    return best === undefined ? undefined : table[best];
  }
}

/** USD 计价：6 位小数（微美元级），避免浮点累加误差进账本，支持 Prompt Cache 与 Reasoning 分档 */
export function computeCostUsd(
  pricing: ModelPricing,
  promptTokens: number,
  completionTokens: number,
  options?: {
    cachedPromptTokens?: number;
    reasoningTokens?: number;
  }
): number {
  const cachedTokens = Math.min(promptTokens, Math.max(0, options?.cachedPromptTokens ?? 0));
  const regularPromptTokens = Math.max(0, promptTokens - cachedTokens);
  const cacheRate = pricing.cacheRead ?? pricing.input * 0.5;

  const reasoningTokens = Math.min(completionTokens, Math.max(0, options?.reasoningTokens ?? 0));
  const regularOutputTokens = Math.max(0, completionTokens - reasoningTokens);
  const reasoningRate = pricing.reasoning ?? pricing.output;

  const usd =
    (regularPromptTokens / 1e6) * pricing.input +
    (cachedTokens / 1e6) * cacheRate +
    (regularOutputTokens / 1e6) * pricing.output +
    (reasoningTokens / 1e6) * reasoningRate;

  return Number(usd.toFixed(6));
}

/**
 * 滚动修剪的配额护栏：maxRecords 修剪会把「仍在滚动窗内」的旧记录从内存里丢掉，
 * 若准入判定只看留存记录，窗内记录数超上限时会低估用量 → 配额漏放（该 429 没拦）。
 * 这里按租户聚合被修剪记录的用量；sumUsage 时若聚合的最新 finishedAt 仍 >= 窗口
 * 起点（since），整笔保守计入——无法按窗口边界精确拆分聚合，方向上宁可多记
 * （429 早一拍）也不可漏放。每个租户至多一条聚合，内存有界。
 */
class EvictedQuotaGuard {
  readonly #byTenant = new Map<
    string,
    { tokens: number; costUsd: number; oldestFinishedAt: number; newestFinishedAt: number }
  >();

  add(records: readonly UsageRecord[]): void {
    for (const r of records) {
      const agg = this.#byTenant.get(r.tenantId);
      const tokens = r.promptTokens + r.completionTokens;
      const costUsd = r.costUsd ?? 0;
      if (!agg) {
        this.#byTenant.set(r.tenantId, {
          tokens,
          costUsd,
          oldestFinishedAt: r.finishedAt,
          newestFinishedAt: r.finishedAt,
        });
      } else {
        agg.tokens += tokens;
        agg.costUsd += costUsd;
        agg.oldestFinishedAt = Math.min(agg.oldestFinishedAt, r.finishedAt);
        agg.newestFinishedAt = Math.max(agg.newestFinishedAt, r.finishedAt);
      }
    }
  }

  /** 可能仍在窗口内的被修剪聚合；newestFinishedAt < since 说明整笔已彻底出窗 */
  take(tenantId: string, since: number): { tokens: number; costUsd: number } | undefined {
    const agg = this.#byTenant.get(tenantId);
    if (!agg || agg.newestFinishedAt < since) return undefined;
    return { tokens: agg.tokens, costUsd: agg.costUsd };
  }
}

// ========== InMemory（缺省；进程内额度语义，仅单进程部署） ==========

export interface InMemoryCostLedgerOptions {
  /**
   * 内存台账滚动窗口上限（只保留最近 N 条）；缺省 10000。
   * 长驻进程若不设上限，#records 随调用次数无界增长直至 OOM；
   * 被修剪记录的用量由 EvictedQuotaGuard 聚合保留，准入判定（sumUsage）
   * 对「可能仍在窗口内」的被修剪记录保守计入，不因修剪低估用量。
   */
  maxRecords?: number;
}

export class InMemoryCostLedger implements CostLedger {
  readonly #records: UsageRecord[] = [];
  readonly #maxRecords: number;
  readonly #evicted = new EvictedQuotaGuard();

  constructor(opts: InMemoryCostLedgerOptions = {}) {
    this.#maxRecords = Math.max(1, opts.maxRecords ?? DEFAULT_LEDGER_MAX_RECORDS);
  }

  async record(entry: UsageRecord): Promise<void> {
    this.#records.push({ ...entry });
    // 滚动修剪：只保留最近 maxRecords 条；被修剪记录进配额护栏聚合
    if (this.#records.length > this.#maxRecords) {
      this.#evicted.add(this.#records.splice(0, this.#records.length - this.#maxRecords));
    }
  }

  async sumUsage(tenantId: string, windowMs: number): Promise<{ tokens: number; costUsd: number }> {
    const since = Date.now() - windowMs;
    let tokens = 0;
    let costUsd = 0;
    for (const r of this.#records) {
      if (r.tenantId !== tenantId || r.finishedAt < since) continue;
      tokens += r.promptTokens + r.completionTokens;
      costUsd += r.costUsd ?? 0;
    }
    // 被修剪但可能仍在窗口内的记录：保守计入，防窗内记录超上限时配额漏放
    const evicted = this.#evicted.take(tenantId, since);
    if (evicted) {
      tokens += evicted.tokens;
      costUsd += evicted.costUsd;
    }
    return { tokens, costUsd: Number(costUsd.toFixed(6)) };
  }
}

// ========== Ndjson（单机持久：append-only 文件，启动回放建索引） ==========

export interface NdjsonCostLedgerOptions {
  /** 账本文件路径；缺省 HARNESS_FINOPS_STORAGE_PATH（env 正名），再缺省旧名 LLM_COST_STORE_PATH（@deprecated 兼容），最后缺省 `${cwd}/data/cost-ledger.ndjson`（cwd 兜底，部署应显式配置） */
  filePath?: string;
  /**
   * 内存索引滚动窗口上限（回放与运行期都只保留最近 N 条）；缺省 10000。
   * 文件本身 append-only 不裁剪——内存侧防长驻进程无界增长；
   * 被修剪记录的用量由 EvictedQuotaGuard 聚合保留，准入判定不因修剪低估；
   * 需要全量历史的场景应接 RedisCostLedger 或自行分析文件。
   */
  maxRecords?: number;
}

export class NdjsonCostLedger implements CostLedger {
  readonly #filePath: string;
  readonly #maxRecords: number;
  readonly #evicted = new EvictedQuotaGuard();
  #records: UsageRecord[] | null = null;
  // 写队列：record 的落盘经 promise 链 FIFO 串行——并发 record 时各 appendFile
  // 独立进事件循环，完成顺序不保证调用顺序，文件行序错乱会破坏回放与审计。
  #writeQueue: Promise<void> = Promise.resolve();
  // mkdirSync 已建标志：首次成功后不再重复 mkdir（高频 record 的系统调用开销）
  #dirEnsured = false;
  // 连续落盘失败去重：首次失败 warn 一次，恢复成功后重置（防持续故障刷屏）
  #lastWriteFailed = false;

  constructor(opts: NdjsonCostLedgerOptions = {}) {
    const envPath =
      process.env.HARNESS_FINOPS_STORAGE_PATH?.trim() ||
      process.env.LLM_COST_STORE_PATH?.trim();
    this.#filePath =
      opts.filePath ||
      envPath ||
      // cwd 最后兜底：历史行为（仓库内开发 ./data）；部署应显式设置 env
      path.join(process.cwd(), "data", "cost-ledger.ndjson");
    this.#maxRecords = Math.max(1, opts.maxRecords ?? DEFAULT_LEDGER_MAX_RECORDS);
  }

  /** 滚动修剪：只保留最近 maxRecords 条；被修剪记录进配额护栏聚合 */
  #trim(): void {
    if (this.#records && this.#records.length > this.#maxRecords) {
      this.#evicted.add(this.#records.splice(0, this.#records.length - this.#maxRecords));
    }
  }

  /** 首次使用懒加载回放（重启后重建索引）；坏行跳过不阻塞；读入后按 maxRecords 修剪 */
  #ensureLoaded(): UsageRecord[] {
    if (this.#records) return this.#records;
    const records: UsageRecord[] = [];
    try {
      const raw = fs.readFileSync(this.#filePath, "utf-8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as UsageRecord;
          if (
            parsed &&
            typeof parsed.runId === "string" &&
            typeof parsed.tenantId === "string" &&
            typeof parsed.finishedAt === "number"
          ) {
            records.push(parsed);
          }
        } catch {
          // 半写/损坏行跳过：账本只丢脏数据不丢服务
        }
      }
    } catch {
      // 文件不存在：空账本起步
    }
    this.#records = records;
    this.#trim();
    return records;
  }

  async record(entry: UsageRecord): Promise<void> {
    const records = this.#ensureLoaded();
    records.push({ ...entry });
    this.#trim();
    if (!this.#dirEnsured) {
      try {
        fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });
        this.#dirEnsured = true;
      } catch {
        // 目录创建失败：由首次落盘失败路径统一告警，不阻塞内存侧记账
      }
    }
    // 异步追加但 FIFO 串行（模块头已声明台账失败绝不阻塞主链路）：
    // 各 appendFile 独立 fire-and-forget 时完成顺序与调用顺序不一致，
    // 文件行序错乱破坏回放与审计；promise 链按调用顺序落盘且不阻塞事件
    // 循环。返回本笔写完成（await 可等待；调用方仍可 fire-and-forget）。
    const tail = this.#writeQueue.then(() => this.#writeToDisk(entry));
    // #writeToDisk 吸收全部错误 → 链保持 resolved；兜底吸收防 unhandled
    this.#writeQueue = tail.catch(() => {});
    return tail;
  }

  /**
   * 队列排空通道：等待所有已入队落盘写完成（FIFO 写序的终点）。
   * 测试断言文件内容、优雅停机前确保持久化都应先 await flush()。
   */
  flush(): Promise<void> {
    return this.#writeQueue;
  }

  /** 单次落盘：失败至少 warn 一次（含路径与错误摘要）；连续失败去重，恢复后重置 */
  async #writeToDisk(entry: UsageRecord): Promise<void> {
    try {
      await fs.promises.appendFile(
        this.#filePath,
        `${JSON.stringify(entry)}\n`,
        "utf-8"
      );
      this.#lastWriteFailed = false;
    } catch (err) {
      if (!this.#lastWriteFailed) {
        this.#lastWriteFailed = true;
        console.warn(
          `[finops] 成本台账落盘失败（${this.#filePath}）：${
            err instanceof Error ? err.message : String(err)
          }；连续失败期间不再重复告警`
        );
      }
    }
  }

  async sumUsage(tenantId: string, windowMs: number): Promise<{ tokens: number; costUsd: number }> {
    const since = Date.now() - windowMs;
    let tokens = 0;
    let costUsd = 0;
    for (const r of this.#ensureLoaded()) {
      if (r.tenantId !== tenantId || r.finishedAt < since) continue;
      tokens += r.promptTokens + r.completionTokens;
      costUsd += r.costUsd ?? 0;
    }
    // 被修剪但可能仍在窗口内的记录：保守计入，防窗内记录超上限时配额漏放
    const evicted = this.#evicted.take(tenantId, since);
    if (evicted) {
      tokens += evicted.tokens;
      costUsd += evicted.costUsd;
    }
    return { tokens, costUsd: Number(costUsd.toFixed(6)) };
  }
}

// ========== Redis（多副本必须：zset 滚动窗，与 WS-8 共用 keyPrefix 风格） ==========

export interface RedisCostLedgerOptions {
  /** redis:// 连接串；与 client 二选一（client 优先，供测试注入 mock） */
  url?: string;
  /** 命令连接；注入时不再动态 import ioredis */
  client?: RedisLike;
}

const LEDGER_KEY = (tenantId: string) => `harness:ledger:${tenantId}`;

export class RedisCostLedger implements CostLedger {
  #client?: RedisLike;
  readonly ready: Promise<void>;

  constructor(opts: RedisCostLedgerOptions = {}) {
    this.ready = this.init(opts);
  }

  private async init(opts: RedisCostLedgerOptions): Promise<void> {
    if (opts.client) {
      this.#client = opts.client;
      return;
    }
    if (!opts.url) {
      throw new Error("RedisCostLedger 需要 url 或注入 client");
    }
    const createClient = await importRedisConstructor();
    this.#client = new createClient(opts.url);
  }

  private async client(): Promise<RedisLike> {
    await this.ready;
    return this.#client!;
  }

  async record(entry: UsageRecord): Promise<void> {
    const c = await this.client();
    // member = 完整记录 JSON：runId 在 member 内保证唯一语义，重复 record 同 run
    // 仅更新 score（幂等），不产生双份
    await c.zadd(LEDGER_KEY(entry.tenantId), entry.finishedAt, JSON.stringify(entry));
  }

  async sumUsage(tenantId: string, windowMs: number): Promise<{ tokens: number; costUsd: number }> {
    const c = await this.client();
    // min/max 用字符串形态：ioredis-mock 的 reply transformer 对裸数字会崩，
    // 字符串在真实 ioredis 与 mock 上行为一致。
    const since = String(Date.now() - windowMs);
    const members = await c.zrangebyscore(LEDGER_KEY(tenantId), since, "+inf");
    let tokens = 0;
    let costUsd = 0;
    for (const member of members) {
      try {
        const r = JSON.parse(member) as UsageRecord;
        tokens += r.promptTokens + r.completionTokens;
        costUsd += r.costUsd ?? 0;
      } catch {
        // 坏成员跳过
      }
    }
    return { tokens, costUsd: Number(costUsd.toFixed(6)) };
  }
}

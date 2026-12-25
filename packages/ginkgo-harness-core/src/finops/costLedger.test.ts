import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import RedisMock from "ioredis-mock";
import {
  computeCostUsd,
  InMemoryCostLedger,
  ModelPricingTable,
  NdjsonCostLedger,
  RedisCostLedger,
  type CostLedger,
  type UsageRecord,
} from "./costLedger";

const WINDOW_MS = 24 * 60 * 60 * 1000;

function record(partial: Partial<UsageRecord> & { runId: string }): UsageRecord {
  return {
    tenantId: "tenant-a",
    model: "test-model",
    promptTokens: 100,
    completionTokens: 10,
    finishedAt: Date.now(),
    ...partial,
  };
}

const implementations = [
  {
    name: "InMemoryCostLedger",
    create: async () => ({
      ledger: new InMemoryCostLedger() as CostLedger,
      cleanup: async () => {},
    }),
  },
  {
    name: "NdjsonCostLedger",
    create: async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-"));
      const ledger = new NdjsonCostLedger({
        filePath: path.join(dir, "cost.ndjson"),
      });
      return {
        ledger: ledger as CostLedger,
        cleanup: async () => fs.rm(dir, { recursive: true, force: true }),
        dir,
      };
    },
  },
  {
    name: "RedisCostLedger",
    create: async () => {
      const client = new RedisMock();
      return {
        ledger: new RedisCostLedger({ client }) as CostLedger,
        cleanup: async () => {
          await client.flushall();
        },
        client,
      };
    },
  },
] satisfies {
  name: string;
  create: () => Promise<{ ledger: CostLedger; cleanup: () => Promise<void> }>;
}[];

describe.each(implementations.filter((i) => i.name !== "RedisCostLedger"))(
  "CostLedger 契约：$name",
  ({ create }) => {
    let ledger: CostLedger;
    let cleanup: () => Promise<void>;

    beforeEach(async () => {
      ({ ledger, cleanup } = await create());
    });

    afterEach(async () => {
      await cleanup();
    });

    it("record 100 条后 sumUsage 按租户与窗口聚合一致", async () => {
      for (let i = 0; i < 50; i++) {
        await ledger.record(record({ runId: `run-a-${i}` }));
      }
      for (let i = 0; i < 50; i++) {
        await ledger.record(
          record({
            runId: `run-b-${i}`,
            tenantId: "tenant-b",
            promptTokens: 200,
          })
        );
      }
      const a = await ledger.sumUsage("tenant-a", WINDOW_MS);
      expect(a.tokens).toBe(50 * 110);
      const b = await ledger.sumUsage("tenant-b", WINDOW_MS);
      expect(b.tokens).toBe(50 * 210);
    });

    it("窗口外的记录不计入（滚动窗截止 now）", async () => {
      await ledger.record(
        record({ runId: "old", finishedAt: Date.now() - 25 * 60 * 60 * 1000 })
      );
      await ledger.record(record({ runId: "new" }));
      const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
      expect(usage.tokens).toBe(110);
    });

    it("costUsd 只累计命中计价的记录，未命中不进钱账", async () => {
      await ledger.record(record({ runId: "p1", costUsd: 0.01 }));
      await ledger.record(record({ runId: "p2", costUsd: 0.02 }));
      await ledger.record(record({ runId: "p3" }));
      const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
      expect(usage.costUsd).toBeCloseTo(0.03, 6);
    });
  }
);

describe("ModelPricingTable 与 多维 FinOps 计费", () => {
  it("computeCostUsd 按 1M tokens 换算且 6 位小数", () => {
    expect(computeCostUsd({ input: 2.5, output: 10 }, 1_000_000, 500_000)).toBe(
      7.5
    );
  });

  it("支持 Prompt Caching 折价与 Reasoning Token 分档计费", () => {
    const tieredCost = computeCostUsd(
      { input: 3.0, output: 15.0, cacheRead: 0.3, reasoning: 15.0 },
      1_000_000,
      200_000,
      { cachedPromptTokens: 900_000, reasoningTokens: 100_000 }
    );
    expect(tieredCost).toBe(3.57);
  });

  it("ModelPricingTable 支持直接内存配置注入", () => {
    const table = new ModelPricingTable({
      "gpt-4o": { input: 2.5, output: 10, cacheRead: 1.25 },
    });
    expect(table.priceFor("gpt-4o-2024-08-06")).toEqual({
      input: 2.5,
      output: 10,
      cacheRead: 1.25,
    });
  });
});

describe("长驻进程台账治理（P1-3）", () => {
  it("InMemoryCostLedger maxRecords 滚动修剪：只保留最近 N 条", async () => {
    const ledger = new InMemoryCostLedger({ maxRecords: 5 });
    // 写入 8 条，token 数递增以便区分新旧（每条 prompt 100）
    for (let i = 0; i < 8; i++) {
      await ledger.record(record({ runId: `r${i}`, promptTokens: 100 + i }));
    }
    const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
    // 内存只保留最近 5 条（r3..r7），但被修剪的 r0..r2 仍在窗口内：
    // EvictedQuotaGuard 保守计入（防配额漏放）→ 全量 8 条合计
    // prompt(800+0..7)=828 + completion(8×10)=80 → 908
    expect(usage.tokens).toBe(908);
  });

  it("InMemoryCostLedger 缺省 maxRecords=10000，超限自动修剪", async () => {
    const ledger = new InMemoryCostLedger();
    for (let i = 0; i < 10_002; i++) {
      await ledger.record(record({ runId: `bulk-${i}`, promptTokens: 1 }));
    }
    const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
    // 留存 10000 条 × 11 = 110000 + 被修剪 2 条 × 11 = 22（仍窗内，保守计入）→ 110022
    expect(usage.tokens).toBe(110_022);
  });

  it("InMemoryCostLedger 被修剪记录已彻底出窗时不计入配额", async () => {
    const ledger = new InMemoryCostLedger({ maxRecords: 2 });
    const stale = Date.now() - 25 * 60 * 60 * 1000;
    await ledger.record(record({ runId: "o1", finishedAt: stale, promptTokens: 100 }));
    await ledger.record(record({ runId: "o2", finishedAt: stale, promptTokens: 200 }));
    await ledger.record(record({ runId: "n1", promptTokens: 300 }));
    await ledger.record(record({ runId: "n2", promptTokens: 400 }));
    const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
    // 修剪掉 o1/o2（聚合 newest < since，已彻底出窗，不计入）→ 只剩 n1/n2
    expect(usage.tokens).toBe(720);
  });

  it("InMemoryCostLedger 被修剪聚合跨界时整笔保守计入（宁可 429 不漏放）", async () => {
    const ledger = new InMemoryCostLedger({ maxRecords: 2 });
    const now = Date.now();
    await ledger.record(record({ runId: "out", finishedAt: now - 25 * 60 * 60 * 1000 }));
    await ledger.record(record({ runId: "in", finishedAt: now - 1000 }));
    await ledger.record(record({ runId: "k1" }));
    await ledger.record(record({ runId: "k2" }));
    const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
    // 修剪掉 out/in：聚合 newest(=in, 窗内) >= since → 整笔保守计入（含已出窗的 out）
    expect(usage.tokens).toBe(4 * 110);
  });

  it("NdjsonCostLedger record 改异步追加：等待后文件落盘、内容完整", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-async-"));
    const file = path.join(dir, "cost.ndjson");
    try {
      const ledger = new NdjsonCostLedger({ filePath: file });
      await ledger.record(record({ runId: "a1" }));
      await ledger.record(record({ runId: "a2" }));
      // fire-and-forget 异步落盘：轮询等待追加完成（不阻塞主链路语义）
      let raw = "";
      for (let i = 0; i < 50 && !raw.includes("a2"); i++) {
        await new Promise((r) => setTimeout(r, 10));
        raw = await fs.readFile(file, "utf-8").catch(() => "");
      }
      expect(raw.includes('"a1"')).toBe(true);
      expect(raw.includes('"a2"')).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("NdjsonCostLedger 启动回放按 maxRecords 修剪内存（文件保留全量）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-replay-"));
    const file = path.join(dir, "cost.ndjson");
    try {
      // 预置 8 行历史（token 递增区分新旧）
      const lines: string[] = [];
      for (let i = 0; i < 8; i++) {
        lines.push(
          JSON.stringify(
            record({ runId: `h${i}`, promptTokens: 100 + i })
          )
        );
      }
      await fs.writeFile(file, lines.join("\n") + "\n", "utf-8");

      const ledger = new NdjsonCostLedger({ filePath: file, maxRecords: 5 });
      const usage = await ledger.sumUsage("tenant-a", WINDOW_MS);
      // 内存只保留最近 5 条（h3..h7），被修剪的 h0..h2 仍在窗口内 → 保守计入全量
      // 8 条：prompt 828 + completion 80 = 908；文件仍是 8 行全量
      expect(usage.tokens).toBe(908);
      const raw = await fs.readFile(file, "utf-8");
      expect(raw.trim().split("\n")).toHaveLength(8);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("NdjsonCostLedger 缺省路径优先 HARNESS_FINOPS_STORAGE_PATH（cwd 仅最后兜底）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-env-"));
    const prev = process.env.HARNESS_FINOPS_STORAGE_PATH;
    process.env.HARNESS_FINOPS_STORAGE_PATH = path.join(dir, "ledger", "cost.ndjson");
    try {
      const ledger = new NdjsonCostLedger();
      await ledger.record(record({ runId: "env-path" }));
      const file = path.join(dir, "ledger", "cost.ndjson");
      let raw = "";
      for (let i = 0; i < 50 && !raw; i++) {
        await new Promise((r) => setTimeout(r, 10));
        raw = await fs.readFile(file, "utf-8").catch(() => "");
      }
      expect(raw).toContain('"env-path"');
    } finally {
      if (prev === undefined) delete process.env.HARNESS_FINOPS_STORAGE_PATH;
      else process.env.HARNESS_FINOPS_STORAGE_PATH = prev;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("NdjsonCostLedger 旧名 LLM_COST_STORE_PATH 兜底，正名 env 优先于旧名", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-legacy-"));
    const legacyFile = path.join(dir, "legacy", "cost.ndjson");
    const canonicalFile = path.join(dir, "canonical", "cost.ndjson");
    const prevLegacy = process.env.LLM_COST_STORE_PATH;
    const prevCanonical = process.env.HARNESS_FINOPS_STORAGE_PATH;
    delete process.env.HARNESS_FINOPS_STORAGE_PATH;
    process.env.LLM_COST_STORE_PATH = legacyFile;
    try {
      // 只设旧名 → 旧部署配置仍生效（所在目录兼作台账/计价表根的文档承诺成立）
      const legacyLedger = new NdjsonCostLedger();
      await legacyLedger.record(record({ runId: "legacy-hit" }));
      await legacyLedger.flush();
      expect(await fs.readFile(legacyFile, "utf-8")).toContain('"legacy-hit"');

      // 正名与旧名同设 → 正名优先
      process.env.HARNESS_FINOPS_STORAGE_PATH = canonicalFile;
      const canonicalLedger = new NdjsonCostLedger();
      await canonicalLedger.record(record({ runId: "canonical-win" }));
      await canonicalLedger.flush();
      expect(await fs.readFile(canonicalFile, "utf-8")).toContain('"canonical-win"');
      await expect(fs.readFile(legacyFile, "utf-8")).resolves.not.toContain('"canonical-win"');
    } finally {
      if (prevCanonical === undefined) delete process.env.HARNESS_FINOPS_STORAGE_PATH;
      else process.env.HARNESS_FINOPS_STORAGE_PATH = prevCanonical;
      if (prevLegacy === undefined) delete process.env.LLM_COST_STORE_PATH;
      else process.env.LLM_COST_STORE_PATH = prevLegacy;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("并发 record 落盘 FIFO：文件行序与调用顺序一致（I-3 写队列串行化）", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-ledger-fifo-"));
    const file = path.join(dir, "cost.ndjson");
    try {
      const ledger = new NdjsonCostLedger({ filePath: file });
      const ids = Array.from({ length: 20 }, (_, i) => `c${String(i).padStart(2, "0")}`);
      // 同时发起 20 条（不逐条 await），落盘经写队列按调用顺序串行
      const pending = ids.map((id) => ledger.record(record({ runId: id })));
      // flush = 队列排空通道：等所有已入队写完成，替代不可靠的轮询等待
      await ledger.flush();
      await Promise.all(pending);
      const raw = await fs.readFile(file, "utf-8");
      const order = raw
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { runId: string }).runId);
      expect(order).toEqual(ids);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("ModelPricingTable 缺省路径惰性求值：构造时实时读 env，旧名目录兼作计价表根", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "core-pricing-lazy-"));
    const prevLegacy = process.env.LLM_COST_STORE_PATH;
    process.env.LLM_COST_STORE_PATH = path.join(dir, "ledger", "cost.ndjson");
    try {
      await fs.mkdir(path.join(dir, "ledger", "config"), { recursive: true });
      await fs.writeFile(
        path.join(dir, "ledger", "config", "model-pricing.json"),
        JSON.stringify({ "lazy-model": { input: 1, output: 2 } }),
        "utf-8"
      );
      // 模块加载后才设的 env 仍生效（惰性求值），旧名目录的 config/ 兼作计价表根
      const table = new ModelPricingTable();
      expect(table.priceFor("lazy-model-2026")).toEqual({ input: 1, output: 2 });
    } finally {
      if (prevLegacy === undefined) delete process.env.LLM_COST_STORE_PATH;
      else process.env.LLM_COST_STORE_PATH = prevLegacy;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

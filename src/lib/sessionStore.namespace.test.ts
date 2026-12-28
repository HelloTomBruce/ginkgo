// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSessionStore,
  migrateSessionContextNamespaces,
  validateSessionFields,
  isNamespacedContext,
  partitionContextKeys,
  SESSION_CONTEXT_TOTAL_MAX,
  SESSION_HOST_CONTEXT_KEYS,
  SESSION_STATE_SCHEMA_VERSION,
  type SessionContextMigrationReport,
} from "./sessionStore";

/**
 * TASK-123 · context 命名空间迁移回归（O5 / DEC-1798185257155③ / DEC-1798185079292）。
 *
 * 覆盖面（任务卡交付 1/3/5 + 测试交付 6）：
 * 1. 命名空间读写隔离：host 键 / apps[appId] 键分域落盘；应用域互不可见
 *    （跨 appId 投影隔离）；应用域混入宿主键 → 结构化拒绝；
 * 2. 迁移管线：dry-run / 原子性 / .bak / 幂等 / 失败停在旧态 / migrate hook 三支；
 * 3. 双读单写窗口：旧扁平文件可读（扁平投影）+ 新写一律 v2 形态；
 * 4. null=清除三层统一（DEC③）：pendingPlan null 与 pendingHumanInput/resumable
 *    null 同语义存活；
 * 5. update 增量合并字节上限：超 64KB → 413。
 */

let dir: string;
let store: ReturnType<typeof createSessionStore>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-ns-"));
  store = createSessionStore({ dir });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function createSession(appId?: string): Promise<string> {
  const verdict = await store.create(
    appId ? { title: "ns", appId } : { title: "ns" }
  );
  if (!verdict.ok) throw new Error(`create 失败: ${verdict.errors.join(";")}`);
  return verdict.record.id;
}

function readRaw(id: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf-8"));
}

// ---------- 1. 命名空间读写隔离 ----------

describe("命名空间落盘：键域路由（host / apps[appId]）", () => {
  it("扁平 patch：宿主治理键落 context.host，应用键落 context.apps[本会话 appId]", async () => {
    const id = await createSession();
    const verdict = await store.update(id, {
      context: {
        lastPromptTokens: 42,
        summary: "s",
        pendingPlan: { methodIds: ["m1"] },
      },
    });
    expect(verdict.ok).toBe(true);

    const raw = readRaw(id) as {
      schemaVersion?: number;
      context?: { host?: Record<string, unknown>; apps?: Record<string, Record<string, unknown>> };
    };
    expect(raw.schemaVersion).toBe(SESSION_STATE_SCHEMA_VERSION);
    expect(raw.context?.host).toMatchObject({ lastPromptTokens: 42, summary: "s" });
    expect(raw.context?.apps?.general).toMatchObject({
      pendingPlan: { methodIds: ["m1"] },
    });
    // 消费面扁平投影：两域合并，形状与迁移前逐字段一致
    const record = await store.get(id);
    expect(record?.context).toMatchObject({
      lastPromptTokens: 42,
      summary: "s",
      pendingPlan: { methodIds: ["m1"] },
    });
  });

  it("命名空间 patch：apps[appId] 子树浅合并，跨 appId 域互不吞并", async () => {
    const id = await createSession("analytics");
    const first = await store.update(id, {
      context: { apps: { analytics: { pendingPlan: { methodIds: ["a1"] } } } },
    });
    expect(first.ok).toBe(true);
    const second = await store.update(id, {
      context: { apps: { analytics: { customKey: { v: 1 } } } },
    });
    expect(second.ok).toBe(true);

    const raw = readRaw(id) as {
      context?: { apps?: Record<string, Record<string, unknown>> };
    };
    // 两级浅合并：同域子树增量合并（非整树替换）
    expect(raw.context?.apps?.analytics).toMatchObject({
      pendingPlan: { methodIds: ["a1"] },
      customKey: { v: 1 },
    });
    // 消费面投影只含本会话应用域
    const record = await store.get(id);
    expect(record?.context).toMatchObject({
      pendingPlan: { methodIds: ["a1"] },
      customKey: { v: 1 },
    });
  });

  it("跨 appId 隔离：其他应用域的键不进入本会话消费面投影（落盘保留）", async () => {
    const id = await createSession("analytics");
    await store.update(id, {
      context: { apps: { analytics: { pendingPlan: { methodIds: ["a1"] } } } },
    });
    // 通道包装按调用方 appId 落域：general 的写入进 apps.general（不在
    // analytics 会话的消费投影中，但文件保留——所有权随调用方）
    const verdict = await store.update(id, {
      context: { apps: { general: { generalOnly: true } } },
    });
    expect(verdict.ok).toBe(true);

    const record = await store.get(id);
    expect(record?.context).toMatchObject({ pendingPlan: { methodIds: ["a1"] } });
    expect(record?.context).not.toHaveProperty("generalOnly");
    const raw = readRaw(id) as {
      context?: { apps?: Record<string, Record<string, unknown>> };
    };
    expect(raw.context?.apps?.general).toMatchObject({ generalOnly: true });
  });

  it("应用域混入宿主治理键 → 结构化拒绝（400 + reason），既有数据不受污染", async () => {
    const id = await createSession("analytics");
    await store.update(id, {
      context: { apps: { analytics: { pendingPlan: { methodIds: ["a1"] } } } },
    });
    const verdict = await store.update(id, {
      context: { apps: { analytics: { lastPromptTokens: 999 } } },
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.status).toBe(400);
      expect(verdict.errors.join(";")).toContain("宿主治理键");
      expect(verdict.errors.join(";")).toContain("lastPromptTokens");
    }
    const record = await store.get(id);
    expect(record?.context?.pendingPlan).toEqual({ methodIds: ["a1"] });
    expect(record?.context?.lastPromptTokens).toBeUndefined();
  });

  it("context.host 子树混入应用键（pendingPlan）→ 400（治理域只收 5 键）", async () => {
    const verdict = validateSessionFields({
      context: { host: { pendingPlan: { methodIds: ["m1"] } } },
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.status).toBe(400);
      expect(verdict.errors.join(";")).toContain("context.host.pendingPlan");
    }
  });

  it("命名空间 patch 混入保留命名空间外的顶层键 → 400", async () => {
    const verdict = validateSessionFields({
      context: { apps: { a: {} }, stray: 1 },
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.status).toBe(400);
      expect(verdict.errors.join(";")).toContain("stray");
    }
  });

  it("扁平 patch 顶层 host/apps 保留键 → 400（v2 起显式拒绝，不再静默丢弃）", async () => {
    for (const key of ["host", "apps"]) {
      const verdict = validateSessionFields({ context: { [key]: { x: 1 } } });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) {
        expect(verdict.status).toBe(400);
        expect(verdict.errors.join(";")).toContain(`context.${key}`);
      }
    }
  });
});

// ---------- 键域划分与形态判别纯函数 ----------

describe("partitionContextKeys / isNamespacedContext", () => {
  it("键域划分：5 宿主键 → host，其余 → app", () => {
    const { hostKeys, appKeys } = partitionContextKeys([
      ...SESSION_HOST_CONTEXT_KEYS,
      "pendingPlan",
      "custom",
    ]);
    expect(hostKeys).toEqual([...SESSION_HOST_CONTEXT_KEYS]);
    expect(appKeys).toEqual(["pendingPlan", "custom"]);
  });

  it("形态判别：host/apps 对象 → 命名空间；标量值的同名扁平扩展键 → 旧扁平", () => {
    expect(isNamespacedContext({ host: {}, apps: {} })).toBe(true);
    expect(isNamespacedContext({ host: { lastPromptTokens: 1 } })).toBe(true);
    // 旧扁平文件中恰好叫 host 的应用扩展键（标量值）不误判
    expect(isNamespacedContext({ host: "x" })).toBe(false);
    expect(isNamespacedContext({ pendingPlan: { methodIds: [] } })).toBe(false);
    expect(isNamespacedContext(null)).toBe(false);
  });
});

// ---------- 3. 双读单写窗口 ----------

describe("双读单写窗口：旧扁平文件可读 + 新写一律 v2", () => {
  it("手写旧扁平文件（无 schemaVersion）→ 读出扁平投影，写后落 v2 命名空间", async () => {
    const legacy = {
      id: "sess_00000001",
      title: "旧扁平",
      createdAt: 1000,
      updatedAt: 2000,
      messages: [],
      context: {
        lastPromptTokens: 123,
        summary: "旧摘要",
        pendingPlan: { methodIds: ["m0"] },
      },
    };
    fs.writeFileSync(
      path.join(dir, "sess_00000001.json"),
      JSON.stringify(legacy),
      "utf-8"
    );

    // 双读：旧扁平文件读出扁平投影（llm/客户端消费面无感）
    const record = await store.get("sess_00000001");
    expect(record?.context).toMatchObject({
      lastPromptTokens: 123,
      summary: "旧摘要",
      pendingPlan: { methodIds: ["m0"] },
    });
    expect(record?.schemaVersion).toBe(1);

    // 访问期迁移：任意一次写 → 整文件落 v2 命名空间（写一律新形态）
    const verdict = await store.update("sess_00000001", {
      context: { lastPromptTokens: 456 },
    });
    expect(verdict.ok).toBe(true);
    const raw = readRaw("sess_00000001") as {
      schemaVersion?: number;
      context?: {
        host?: Record<string, unknown>;
        apps?: Record<string, Record<string, unknown>>;
      };
    };
    expect(raw.schemaVersion).toBe(2);
    expect(raw.context?.host).toMatchObject({ lastPromptTokens: 456, summary: "旧摘要" });
    expect(raw.context?.apps?.general).toMatchObject({
      pendingPlan: { methodIds: ["m0"] },
    });
  });

  it("context: null 整体清除语义保持（两域一并清除）", async () => {
    const id = await createSession("analytics");
    await store.update(id, {
      context: {
        apps: { analytics: { pendingPlan: { methodIds: ["a1"] } } },
      },
    });
    const cleared = await store.update(id, { context: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect("context" in cleared.record).toBe(false);
    expect((await store.get(id))?.context).toBeUndefined();
    const raw = readRaw(id) as { context?: unknown };
    expect("context" in raw).toBe(false);
  });
});

// ---------- 4. null=清除三层统一（DEC-1798185257155③） ----------

describe("null=清除语义统一（三状态键）", () => {
  it("pendingPlan: null 校验存活（原：400 拒绝）", () => {
    const verdict = validateSessionFields({ context: { pendingPlan: null } });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({ pendingPlan: null });
  });

  it("pendingPlan: null 落应用域（apps[appId].pendingPlan = null）并投影存活", async () => {
    const id = await createSession("analytics");
    await store.update(id, {
      context: { apps: { analytics: { pendingPlan: { methodIds: ["a1"] } } } },
    });
    const verdict = await store.update(id, {
      context: { apps: { analytics: { pendingPlan: null } } },
    });
    expect(verdict.ok).toBe(true);
    const record = await store.get(id);
    expect(record?.context?.pendingPlan).toBeNull();
    const raw = readRaw(id) as {
      context?: { apps?: Record<string, Record<string, unknown>> };
    };
    expect(raw.context?.apps?.analytics?.pendingPlan).toBeNull();
  });

  it("扁平 patch 的 pendingPlan: null 同样落清除（既有通道语义对齐）", async () => {
    const id = await createSession();
    await store.update(id, {
      context: { pendingPlan: { methodIds: ["m1"] } },
    });
    const verdict = await store.update(id, { context: { pendingPlan: null } });
    expect(verdict.ok).toBe(true);
    expect((await store.get(id))?.context?.pendingPlan).toBeNull();
  });

  it("pendingHumanInput / resumable null 清除在 host 域保持（C0 语义不回退）", async () => {
    const id = await createSession();
    await store.update(id, { context: { pendingHumanInput: null, resumable: null } });
    const record = await store.get(id);
    expect(record?.context?.pendingHumanInput).toBeNull();
    expect(record?.context?.resumable).toBeNull();
    const raw = readRaw(id) as { context?: { host?: Record<string, unknown> } };
    expect(raw.context?.host?.pendingHumanInput).toBeNull();
    expect(raw.context?.host?.resumable).toBeNull();
  });
});

// ---------- 5. 增量合并字节上限 ----------

describe("context 增量合并字节上限（复用 64KB 约束）", () => {
  it("合并后超 64KB → 413 verdict，落盘不被触碰", async () => {
    const id = await createSession("analytics");
    // 40KB 应用域键（透传键，域内自治）
    const first = await store.update(id, {
      context: { apps: { analytics: { blobA: "a".repeat(40 * 1024) } } },
    });
    expect(first.ok).toBe(true);
    const before = fs.readFileSync(path.join(dir, `${id}.json`), "utf-8");

    // 再写 40KB → 合并后 ~80KB > 64KB → 413
    const second = await store.update(id, {
      context: { apps: { analytics: { blobB: "b".repeat(40 * 1024) } } },
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.status).toBe(413);
      expect(second.errors.join(";")).toContain("64KB");
    }
    // 失败写不触碰落盘（原子边界）
    const after = fs.readFileSync(path.join(dir, `${id}.json`), "utf-8");
    expect(after).toBe(before);
    const record = await store.get(id);
    expect(record?.context?.blobA).toBeDefined();
    expect(record?.context?.blobB).toBeUndefined();
  });

  it("单笔 patch 本体超限同样 413（合并后口径统一）", async () => {
    const id = await createSession();
    const verdict = await store.update(id, {
      context: { apps: { general: { blob: "x".repeat(SESSION_CONTEXT_TOTAL_MAX + 1) } } },
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.status).toBe(413);
  });
});

// ---------- 2. 迁移管线 ----------

describe("migrateSessionContextNamespaces", () => {
  function seedLegacy(id: string, context: Record<string, unknown>, appId?: string): void {
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      JSON.stringify({
        id,
        ...(appId ? { appId } : {}),
        title: "legacy",
        createdAt: 1000,
        updatedAt: 2000,
        messages: [{ id: "m1", role: "user" }],
        context,
      }),
      "utf-8"
    );
  }

  it("dry-run：列出键归属判定，零写入（无 .bak、文件原文不变）", async () => {
    seedLegacy("sess_00000002", {
      lastPromptTokens: 1,
      summary: "s",
      pendingPlan: { methodIds: ["m1"] },
      customKey: { v: 1 },
    }, "analytics");
    const before = fs.readFileSync(path.join(dir, "sess_00000002.json"), "utf-8");

    const report = await migrateSessionContextNamespaces({ dir, dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.scanned).toBe(1);
    expect(report.migrations).toHaveLength(1);
    const item = report.migrations[0];
    expect(item.id).toBe("sess_00000002");
    expect(item.keys).toEqual([
      { key: "lastPromptTokens", domain: "host" },
      { key: "summary", domain: "host" },
      { key: "pendingPlan", domain: "apps.analytics" },
      { key: "customKey", domain: "apps.analytics" },
    ]);
    expect(item.hookApplied).toBe("none");
    expect(report.legacyKeyRetirement).toContain("双读窗口");

    // 零写入证据
    expect(fs.readFileSync(path.join(dir, "sess_00000002.json"), "utf-8")).toBe(before);
    expect(fs.readdirSync(dir)).not.toContain("sess_00000002.json.bak");
  });

  it("真实迁移：原子写 v2 + .bak 保留原文 + 归属判定正确 + 幂等重跑", async () => {
    seedLegacy("sess_00000003", {
      lastPromptTokens: 7,
      pendingHumanInput: null,
      pendingPlan: { methodIds: ["m1"] },
    }, "analytics");
    const original = fs.readFileSync(path.join(dir, "sess_00000003.json"), "utf-8");

    const report = await migrateSessionContextNamespaces({ dir });
    expect(report.dryRun).toBe(false);
    expect(report.migrations).toHaveLength(1);
    expect(report.failures).toHaveLength(0);

    // v2 形态与归属
    const raw = readRaw("sess_00000003") as {
      schemaVersion?: number;
      createdAt?: number;
      updatedAt?: number;
      context?: {
        host?: Record<string, unknown>;
        apps?: Record<string, Record<string, unknown>>;
      };
    };
    expect(raw.schemaVersion).toBe(2);
    expect(raw.context?.host).toEqual({ lastPromptTokens: 7, pendingHumanInput: null });
    expect(raw.context?.apps?.analytics).toEqual({ pendingPlan: { methodIds: ["m1"] } });
    // 时间戳保留
    expect(raw.createdAt).toBe(1000);
    expect(raw.updatedAt).toBe(2000);

    // .bak 保留原文
    expect(fs.readFileSync(path.join(dir, "sess_00000003.json.bak"), "utf-8")).toBe(original);
    // 无临时文件残留（原子写）
    expect(fs.readdirSync(dir).filter((n) => n.includes(".tmp-"))).toEqual([]);

    // 双读投影一致性
    const record = await store.get("sess_00000003");
    expect(record?.context).toEqual({
      lastPromptTokens: 7,
      pendingHumanInput: null,
      pendingPlan: { methodIds: ["m1"] },
    });

    // 幂等：重跑全跳过（alreadyNamespaced），零失败零新迁移，.bak 不被重写
    const bakBefore = fs.readFileSync(path.join(dir, "sess_00000003.json.bak"), "utf-8");
    const rerun = await migrateSessionContextNamespaces({ dir });
    expect(rerun.migrations).toHaveLength(0);
    expect(rerun.alreadyNamespaced).toEqual(["sess_00000003"]);
    expect(rerun.failures).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, "sess_00000003.json.bak"), "utf-8")).toBe(bakBefore);
  });

  it("migrate hook 三支：未声明保留 / 返回对象替换 / 返回 null 丢弃", async () => {
    seedLegacy("sess_00000004", { pendingPlan: { methodIds: ["m1"] }, oldKey: 1 }, "analytics");
    seedLegacy("sess_00000005", { pendingPlan: { methodIds: ["m2"] } }, "analytics");
    seedLegacy("sess_00000006", { pendingPlan: { methodIds: ["m3"] } }, "analytics");

    const report = await migrateSessionContextNamespaces({
      dir,
      resolveAppMigrateHook: (appId) => {
        if (appId !== "analytics") return undefined;
        const hook = (legacy: Record<string, unknown>): Record<string, unknown> | null => {
          if (legacy.oldKey !== undefined) {
            // transform 分支：应用自行改形（丢弃 oldKey，保留 pendingPlan）
            const transformed: Record<string, unknown> = { ...legacy };
            delete transformed.oldKey;
            return transformed;
          }
          return null; // discard 分支：显式丢弃
        };
        return hook;
      },
    });
    expect(report.failures).toHaveLength(0);
    const byId = new Map(report.migrations.map((m) => [m.id, m]));
    expect(byId.get("sess_00000004")?.hookApplied).toBe("transform");
    expect(byId.get("sess_00000005")?.hookApplied).toBe("discard");
    expect(byId.get("sess_00000006")?.hookApplied).toBe("discard");

    const raw4 = readRaw("sess_00000004") as {
      context?: { apps?: Record<string, Record<string, unknown>> };
    };
    expect(raw4.context?.apps?.analytics).toEqual({ pendingPlan: { methodIds: ["m1"] } });
    const raw5 = readRaw("sess_00000005") as {
      context?: { apps?: Record<string, Record<string, unknown>> };
    };
    // discard：应用域不落（宿主键域不受影响；本文件只有应用键 → 无 apps）
    expect(raw5.context?.apps?.analytics).toBeUndefined();
    const raw6 = readRaw("sess_00000006") as { context?: unknown };
    expect(raw6.context).toBeUndefined();
  });

  it("hook 抛错 → 该文件迁移失败、停在旧版可读形态（双读兜底）", async () => {
    seedLegacy("sess_00000007", { pendingPlan: { methodIds: ["m1"] } }, "analytics");
    const before = fs.readFileSync(path.join(dir, "sess_00000007.json"), "utf-8");

    const report = await migrateSessionContextNamespaces({
      dir,
      resolveAppMigrateHook: () => () => {
        throw new Error("hook exploded");
      },
    });
    expect(report.migrations).toHaveLength(0);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].id).toBe("sess_00000007");
    expect(report.failures[0].error).toContain("hook exploded");

    // 文件原样（旧版可读），存储层经双读窗口照常消费
    expect(fs.readFileSync(path.join(dir, "sess_00000007.json"), "utf-8")).toBe(before);
    const record = await store.get("sess_00000007");
    expect(record?.context).toEqual({ pendingPlan: { methodIds: ["m1"] } });
    expect(record?.schemaVersion).toBe(1);
  });

  it("失败隔离：一个文件失败不阻断其他文件迁移", async () => {
    fs.writeFileSync(path.join(dir, "sess_00000008.json"), "not-json", "utf-8");
    seedLegacy("sess_00000009", { lastPromptTokens: 3 });

    const report = await migrateSessionContextNamespaces({ dir });
    expect(report.failures.map((f) => f.id)).toEqual(["sess_00000008"]);
    expect(report.migrations.map((m) => m.id)).toEqual(["sess_00000009"]);
    const raw = readRaw("sess_00000009") as { schemaVersion?: number };
    expect(raw.schemaVersion).toBe(2);
  });

  it("宿主键-only 旧文件迁移：只落 host 域，无 apps 残留", async () => {
    seedLegacy("sess_0000000a", { summary: "s", summaryUptoMessageId: "msg_1" });
    const report = await migrateSessionContextNamespaces({ dir });
    expect(report.migrations[0].keys).toEqual([
      { key: "summary", domain: "host" },
      { key: "summaryUptoMessageId", domain: "host" },
    ]);
    const raw = readRaw("sess_0000000a") as {
      context?: { host?: Record<string, unknown>; apps?: unknown };
    };
    expect(raw.context?.host).toEqual({ summary: "s", summaryUptoMessageId: "msg_1" });
    expect(raw.context?.apps).toBeUndefined();
  });
});

// ---------- 迁移报告类型完整性（编译面） ----------

describe("迁移报告类型面", () => {
  it("SessionContextMigrationReport 形状守卫（防报告字段静默漂移）", async () => {
    const report: SessionContextMigrationReport = await migrateSessionContextNamespaces({
      dir,
      dryRun: true,
    });
    expect(report).toHaveProperty("targetSchemaVersion", SESSION_STATE_SCHEMA_VERSION);
    expect(Array.isArray(report.migrations)).toBe(true);
    expect(Array.isArray(report.failures)).toBe(true);
    expect(typeof report.legacyKeyRetirement).toBe("string");
  });
});

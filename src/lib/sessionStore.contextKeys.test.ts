// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSessionStore,
  validateSessionFields,
} from "./sessionStore";

/**
 * TASK-124 C0-A 白名单修复回归（直接翻转 T0.4 审计探针结论）。
 *
 * T0.4 实测（tasks/phase0/T0.4-session-context-hook-audit.md §1.6）：
 *   validateContextMeta 白名单只放行 lastPromptTokens/summary/summaryUptoMessageId
 *   三键，pendingPlan/pendingHumanInput/resumable 全部静默重建为 context:{}，
 *   且 update 对空 context 以 ok 收场——调用方无从区分「成功写入」与「键被吃掉」。
 *
 * 本文件把探针固化为常驻防线：
 *   1. 校验层：三键 set/clear patch 必须通过 validateSessionFields 存活；
 *   2. 落盘层：真实文件存储（临时目录）中 update → get 回读键值；
 *   3. 形态防线：非法形态 400 显式拒绝（不再静默），清除语义 null 必须存活。
 */

let dir: string;
let store: ReturnType<typeof createSessionStore>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-ctxkeys-"));
  store = createSessionStore({ dir });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function createSession(): Promise<string> {
  const verdict = await store.create({ title: "ctxkeys" });
  if (!verdict.ok) throw new Error(`create 失败: ${verdict.errors.join(";")}`);
  return verdict.record.id;
}

// ---------- T0.4 §1.6 探针逐条翻转（校验层） ----------

describe("validateSessionFields：T0.4 探针结论逐条翻转（校验层）", () => {
  it("pendingPlan set 存活（原：context:{} 静默归零）", () => {
    const verdict = validateSessionFields({
      context: { pendingPlan: { methodIds: ["m1", "m2"] } },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({
      pendingPlan: { methodIds: ["m1", "m2"] },
    });
  });

  it("pendingHumanInput set 存活（原：静默归零）", () => {
    const patch = {
      id: "u-1",
      purpose: "credentials",
      instruction: "请提供 API Key",
      askedAt: "2026-12-25T08:00:00.000Z",
    };
    const verdict = validateSessionFields({ context: { pendingHumanInput: patch } });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({ pendingHumanInput: patch });
  });

  it("pendingHumanInput null 清除存活（原：静默归零——清除写同为 no-op）", () => {
    const verdict = validateSessionFields({ context: { pendingHumanInput: null } });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({ pendingHumanInput: null });
  });

  it("resumable set 存活（原：静默归零）", () => {
    const mark = {
      runId: "run_abc",
      reason: "budget_exhausted",
      at: "2026-12-25T08:00:00.000Z",
    };
    const verdict = validateSessionFields({ context: { resumable: mark } });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({ resumable: mark });
  });

  it("resumable null 清除存活（原：静默归零）", () => {
    const verdict = validateSessionFields({ context: { resumable: null } });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({ resumable: null });
  });

  it("治理键回归面：lastPromptTokens/summary/summaryUptoMessageId 行为不变", () => {
    const verdict = validateSessionFields({
      context: {
        lastPromptTokens: 1234,
        summary: "s",
        summaryUptoMessageId: "msg_1",
      },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toEqual({
      lastPromptTokens: 1234,
      summary: "s",
      summaryUptoMessageId: "msg_1",
    });
  });

  it("治理键 + 状态键共存：一次 patch 混合写入互不吞并", () => {
    const verdict = validateSessionFields({
      context: {
        lastPromptTokens: 100,
        pendingPlan: { methodIds: ["m1"] },
        pendingHumanInput: null,
        resumable: { runId: "r", reason: "aborted", at: "t" },
      },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.value.context).toMatchObject({
      lastPromptTokens: 100,
      pendingPlan: { methodIds: ["m1"] },
      pendingHumanInput: null,
      resumable: { runId: "r", reason: "aborted", at: "t" },
    });
  });
});

// ---------- 形态防线：非法形态显式 400（失败可见，不再静默） ----------

describe("validateSessionFields：状态键形态防线（400 显式拒绝）", () => {
  it("pendingPlan 非对象 → 400", () => {
    const verdict = validateSessionFields({ context: { pendingPlan: "x" } });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
    expect(verdict.errors.join(";")).toContain("pendingPlan");
  });

  it("pendingPlan.methodIds 非字符串数组 → 400", () => {
    const verdict = validateSessionFields({
      context: { pendingPlan: { methodIds: [1, 2] } },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
    expect(verdict.errors.join(";")).toContain("methodIds");
  });

  it("pendingHumanInput 缺字段 → 400", () => {
    const verdict = validateSessionFields({
      context: { pendingHumanInput: { id: "u-1" } },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
    expect(verdict.errors.join(";")).toContain("pendingHumanInput");
  });

  it("pendingHumanInput 指引超长（>8KB）→ 400（防模型幻觉撑爆会话 JSON）", () => {
    const verdict = validateSessionFields({
      context: {
        pendingHumanInput: {
          id: "u-1",
          purpose: "question",
          instruction: "x".repeat(8 * 1024 + 1),
          askedAt: "2026-12-25T08:00:00.000Z",
        },
      },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
  });

  it("resumable 缺字段 → 400", () => {
    const verdict = validateSessionFields({
      context: { resumable: { runId: "r" } },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
    expect(verdict.errors.join(";")).toContain("resumable");
  });
});

// ---------- 落盘层：真实文件存储写 + 清链路（criticality high 的集成证明） ----------

describe("sessionStore.update：状态键写 + 清链路真实落盘（集成）", () => {
  it("pendingHumanInput 写 → 落盘 → null 清 → 落盘（high criticality 全链）", async () => {
    const id = await createSession();
    const patch = {
      id: "u-9",
      purpose: "confirmation",
      instruction: "确认后再执行",
      askedAt: "2026-12-25T08:00:00.000Z",
    };

    // 写：hitl.request_human_input 同款 patch
    const setVerdict = await store.update(id, { context: { pendingHumanInput: patch } });
    expect(setVerdict.ok).toBe(true);
    const afterSet = await store.get(id);
    expect(afterSet?.context?.pendingHumanInput).toEqual(patch);
    // 文件证据（不只内存对象）。
    // 【TASK-123 命名空间迁移改写——非静默】原断言锁定旧扁平落盘形态
    // （raw.context.pendingHumanInput）；磁盘 v2 形态下宿主治理键落
    // context.host（flat patch 按键域路由），消费面扁平投影语义不变。
    const rawSet = JSON.parse(
      fs.readFileSync(path.join(dir, `${id}.json`), "utf-8")
    ) as { schemaVersion?: number; context?: Record<string, unknown> };
    expect(rawSet.schemaVersion).toBe(2);
    expect(rawSet.context).toHaveProperty("host");
    expect(
      (rawSet.context?.host as Record<string, unknown>).pendingHumanInput
    ).toEqual(patch);

    // 清：turnAssembly 消费后同款 null patch
    const clearVerdict = await store.update(id, { context: { pendingHumanInput: null } });
    expect(clearVerdict.ok).toBe(true);
    const afterClear = await store.get(id);
    expect(afterClear?.context?.pendingHumanInput).toBeNull();
    const rawClear = JSON.parse(
      fs.readFileSync(path.join(dir, `${id}.json`), "utf-8")
    ) as { context?: Record<string, unknown> };
    expect(
      (rawClear.context?.host as Record<string, unknown>).pendingHumanInput
    ).toBeNull();
  });

  it("pendingPlan 写（外仓 analytics 同款形态）→ 落盘（high criticality）", async () => {
    const id = await createSession();
    const verdict = await store.update(id, {
      context: { pendingPlan: { methodIds: ["m1", "m2"] } },
    });
    expect(verdict.ok).toBe(true);
    const record = await store.get(id);
    expect(record?.context?.pendingPlan).toEqual({ methodIds: ["m1", "m2"] });
    // 【TASK-123 命名空间迁移改写——非静默】应用域键落 context.apps[appId]
    //（本会话未显式指定 appId → 缺省 general）；消费面扁平投影不变。
    const raw = JSON.parse(
      fs.readFileSync(path.join(dir, `${id}.json`), "utf-8")
    ) as { context?: { apps?: Record<string, Record<string, unknown>> } };
    expect(raw.context?.apps?.general?.pendingPlan).toEqual({
      methodIds: ["m1", "m2"],
    });
  });

  it("resumable 写 + null 清落盘（low criticality：补键不接消费，仅持久化证明）", async () => {
    const id = await createSession();
    const mark = { runId: "run_x", reason: "step_limit_reached", at: "t0" };
    await store.update(id, { context: { resumable: mark } });
    let record = await store.get(id);
    expect(record?.context?.resumable).toEqual(mark);
    await store.update(id, { context: { resumable: null } });
    record = await store.get(id);
    expect(record?.context?.resumable).toBeNull();
  });

  it("增量合并：状态键写入不清掉既有治理键（浅合并语义回归面）", async () => {
    const id = await createSession();
    await store.update(id, { context: { lastPromptTokens: 777, summary: "s1" } });
    await store.update(id, { context: { pendingPlan: { methodIds: ["m1"] } } });
    const record = await store.get(id);
    expect(record?.context?.lastPromptTokens).toBe(777);
    expect(record?.context?.summary).toBe("s1");
    expect(record?.context?.pendingPlan).toEqual({ methodIds: ["m1"] });
  });

  it("非法状态键 patch：update 返回 400 verdict（C0-B 透传的失败源头），存储不被破坏", async () => {
    const id = await createSession();
    await store.update(id, { context: { pendingPlan: { methodIds: ["ok"] } } });
    const verdict = await store.update(id, {
      context: { pendingHumanInput: 42 as unknown as never },
    });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.status).toBe(400);
    // 既有数据不受污染
    const record = await store.get(id);
    expect(record?.context?.pendingPlan).toEqual({ methodIds: ["ok"] });
    expect(record?.context?.pendingHumanInput).toBeUndefined();
  });
});

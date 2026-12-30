// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSessionStore,
  validateSessionFields,
  SESSION_MESSAGES_MAX,
} from "./sessionStore";

let dir: string;
let store: ReturnType<typeof createSessionStore>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sessions-"));
  store = createSessionStore({ dir });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedMessages() {
  return [
    { id: "m1", role: "user", content: "分析各渠道 CAC" },
    { id: "m2", role: "assistant", content: "```ginkgo\nroot = Root([])\n```" },
  ];
}

describe("create 新建会话", () => {
  it("缺省入参：生成 sess_ id、缺省标题、空消息，原子落盘可回读", async () => {
    const verdict = await store.create({});
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;

    expect(verdict.record.id).toMatch(/^sess_[0-9a-f]{8}$/);
    expect(verdict.record.title).toBe("新建分析会话");
    expect(verdict.record.messages).toEqual([]);

    // 落盘验证：单 JSON 文件，无临时文件残留（原子写）
    const files = fs.readdirSync(dir);
    expect(files).toEqual([`${verdict.record.id}.json`]);
    const got = await store.get(verdict.record.id);
    expect(got?.id).toBe(verdict.record.id);
  });

  it("迁移场景：显式 createdAt/updatedAt 被保留", async () => {
    const verdict = await store.create({
      title: "旧会话",
      messages: seedMessages(),
      createdAt: 1000,
      updatedAt: 2000,
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.record.createdAt).toBe(1000);
    expect(verdict.record.updatedAt).toBe(2000);
  });

  it("enabledSources 与 context 元数据随创建落盘", async () => {
    const verdict = await store.create({
      enabledSources: ["postgres", "zentao"],
      context: { lastPromptTokens: 12345 },
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.record.enabledSources).toEqual(["postgres", "zentao"]);
    expect(verdict.record.context?.lastPromptTokens).toBe(12345);
  });
});

describe("list 摘要列表", () => {
  it("摘要不含 messages 且带 messageCount，按 updatedAt 降序", async () => {
    await store.create({ title: "旧", updatedAt: 1000 });
    await store.create({ title: "新", messages: seedMessages(), updatedAt: 3000 });
    const list = await store.list();
    expect(list.map((s) => s.title)).toEqual(["新", "旧"]);
    expect(Object.keys(list[0])).not.toContain("messages");
    expect(list[0].messageCount).toBe(2);
  });

  it("坏 JSON 与形态不符的文件静默跳过", async () => {
    await store.create({ title: "好" });
    fs.writeFileSync(path.join(dir, "sess_badbee01.json"), "not-json");
    fs.writeFileSync(
      path.join(dir, "sess_badbee02.json"),
      JSON.stringify({ id: "sess_badbee02" })
    );
    // 非 sess_ 前缀文件不参与扫描
    fs.writeFileSync(path.join(dir, "random.json"), "{}");
    const list = await store.list();
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("好");
  });
});

describe("get 详情", () => {
  it("未知 id / 非法 id（路径穿越形态）返回 null", async () => {
    expect(await store.get("sess_ffffffff")).toBeNull();
    expect(await store.get("../etc/passwd")).toBeNull();
    expect(await store.get("session_legacy_123")).toBeNull();
  });
});

describe("update 局部更新", () => {
  it("title / messages 整体替换，updatedAt 前移", async () => {
    const created = await store.create({ createdAt: 1000, updatedAt: 1000 });
    if (!created.ok) throw new Error("seed failed");
    const verdict = await store.update(created.record.id, {
      title: "改名",
      messages: seedMessages(),
    });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.record.title).toBe("改名");
    expect(verdict.record.messages).toHaveLength(2);
    expect(verdict.record.updatedAt).toBeGreaterThan(1000);
  });

  it("enabledSources: 数组设置、null 清除恢复全选语义", async () => {
    const created = await store.create({ enabledSources: ["postgres"] });
    if (!created.ok) throw new Error("seed failed");
    const id = created.record.id;

    const setRes = await store.update(id, { enabledSources: ["zentao"] });
    expect(setRes.ok && setRes.record.enabledSources).toEqual(["zentao"]);

    const cleared = await store.update(id, { enabledSources: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect("enabledSources" in cleared.record).toBe(false);
    }
    // 落盘后的记录同样无此字段
    const got = await store.get(id);
    expect(got && "enabledSources" in got).toBe(false);
  });

  it("context 增量合并；context:null 整体清除", async () => {
    const created = await store.create({
      context: { lastPromptTokens: 100, summary: "旧摘要" },
    });
    if (!created.ok) throw new Error("seed failed");
    const id = created.record.id;

    // 增量合并：只更新锚点，summary 保留
    const merged = await store.update(id, { context: { lastPromptTokens: 200 } });
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.record.context?.lastPromptTokens).toBe(200);
      expect(merged.record.context?.summary).toBe("旧摘要");
    }

    const cleared = await store.update(id, { context: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect("context" in cleared.record).toBe(false);
  });

  it("pendingInteraction：confirm 控件（无 name/label）通过校验并落盘；非法控件仍拒绝", async () => {
    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    const id = created.record.id;

    // Critical 回归（2026-12-30 评审）：confirm 是纯动作控件，schema 上无
    // name/label——宿主校验若一刀切要求两者非空，confirm 卡挂起态会 400 拒绝，
    // 槽位不落盘 → 用户回复后无消费锚点、任务挂死。
    const confirmed = await store.update(id, { context: { pendingInteraction: {
      id: "i1", title: "确认删除？", kind: "confirm", askedAt: "2026-12-30T00:00:00.000Z",
      controls: [{ type: "confirm", acceptLabel: "删除", rejectLabel: "保留" }],
    } } });
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) {
      expect(confirmed.record.context?.pendingInteraction).toMatchObject({ id: "i1", kind: "confirm" });
    }

    const rejected = await store.update(id, { context: { pendingInteraction: {
      id: "i2", title: "t", kind: "collect", askedAt: "2026-12-30T00:00:00.000Z",
      controls: [{ type: "text" }],   // 非 confirm 缺 name/label → 拒绝
    } } });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.errors.join(" ")).toContain("pendingInteraction");
  });

  it("无可更新字段 → 400；不存在 → 404", async () => {
    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    const empty = await store.update(created.record.id, {});
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.status).toBe(400);

    const missing = await store.update("sess_ffffffff", { title: "x" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);
  });

  it("并发更新锁：并发更新 context 与 messages 时保证原子性，杜绝无锁覆盖丢失 context", async () => {
    const created = await store.create({
      messages: [{ id: "m1", role: "user", content: "hello" }],
    });
    if (!created.ok) throw new Error("seed failed");
    const id = created.record.id;

    // 并发触发两个 update：一个更新 context，另一个更新 messages
    const [updateCtxRes, updateMsgRes] = await Promise.all([
      store.update(id, { context: { lastPromptTokens: 33290 } }),
      store.update(id, {
        messages: [
          { id: "m1", role: "user", content: "hello" },
          { id: "m2", role: "assistant", content: "hi" },
        ],
      }),
    ]);

    expect(updateCtxRes.ok).toBe(true);
    expect(updateMsgRes.ok).toBe(true);

    const finalRecord = await store.get(id);
    expect(finalRecord).not.toBeNull();
    expect(finalRecord?.context?.lastPromptTokens).toBe(33290);
    expect(finalRecord?.messages.length).toBe(2);
  });
});

describe("remove 删除", () => {
  it("删除存在会话返回 true；重复删除返回 false", async () => {
    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    expect(await store.remove(created.record.id)).toBe(true);
    expect(await store.remove(created.record.id)).toBe(false);
  });

  it("删除活跃会话时活跃指针一并清除", async () => {
    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    await store.setActiveId(created.record.id);
    await store.remove(created.record.id);
    expect(await store.getActiveId()).toBeNull();
  });
});

describe("活跃会话指针", () => {
  it("set/get 往返；null 清除；指向不存在会话返回 false", async () => {
    expect(await store.getActiveId()).toBeNull();

    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    expect(await store.setActiveId(created.record.id)).toBe(true);
    expect(await store.getActiveId()).toBe(created.record.id);

    expect(await store.setActiveId("sess_ffffffff")).toBe(false);
    expect(await store.setActiveId("../evil")).toBe(false);

    expect(await store.setActiveId(null)).toBe(true);
    expect(await store.getActiveId()).toBeNull();
  });

  it("meta 文件不参与会话列表扫描", async () => {
    const created = await store.create({});
    if (!created.ok) throw new Error("seed failed");
    await store.setActiveId(created.record.id);
    expect(fs.readdirSync(dir)).toContain("_meta.json");
    const list = await store.list();
    expect(list).toHaveLength(1);
  });
});

describe("planMode 字段", () => {
  it("创建/更新设置 planMode；null 恢复默认（删除字段）", async () => {
    const created = await store.create({ planMode: false });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.record.planMode).toBe(false);
    const id = created.record.id;

    // 摘要携带 planMode
    const list = await store.list();
    expect(list.find((s) => s.id === id)?.planMode).toBe(false);

    const on = await store.update(id, { planMode: true });
    expect(on.ok && on.record.planMode).toBe(true);

    const cleared = await store.update(id, { planMode: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect("planMode" in cleared.record).toBe(false);
    const got = await store.get(id);
    expect(got && "planMode" in got).toBe(false);
  });

  it("planMode 非布尔 → 400", () => {
    const verdict = validateSessionFields({ planMode: "yes" });
    expect(verdict.ok).toBe(false);
  });
});

describe("validateSessionFields 校验边界", () => {
  it("非对象请求体 → 400", () => {
    const verdict = validateSessionFields("nope");
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.status).toBe(400);
  });

  it("消息缺锚点字段 → 400", () => {
    const verdict = validateSessionFields({
      messages: [{ content: "没有 id 和 role" }],
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.errors[0]).toContain("messages[0].id");
    }
  });

  it("消息条数超限 → 413", () => {
    const messages = Array.from({ length: SESSION_MESSAGES_MAX + 1 }, (_, i) => ({
      id: `m${i}`,
      role: "user",
      content: "x",
    }));
    const verdict = validateSessionFields({ messages });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.status).toBe(413);
  });

  it("enabledSources 非法源 id → 400；空数组归一为清除语义", () => {
    const bad = validateSessionFields({ enabledSources: ["Bad ID!"] });
    expect(bad.ok).toBe(false);

    const empty = validateSessionFields({ enabledSources: [] });
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.value.enabledSources).toBeNull();
  });

  it("context 字段形态校验", () => {
    const bad = validateSessionFields({ context: { lastPromptTokens: -1 } });
    expect(bad.ok).toBe(false);

    const good = validateSessionFields({
      context: { lastPromptTokens: 5000, summaryUptoMessageId: "m9" },
    });
    expect(good.ok).toBe(true);
  });

  it("消息的 AI SDK 扩展字段（parts/toolInvocations）原样透传", async () => {
    const withParts = {
      id: "m1",
      role: "assistant",
      content: "",
      parts: [{ type: "tool-invocation", toolInvocation: { toolName: "execute_sql" } }],
      annotations: [{ type: "usage" }],
    };
    const verdict = await store.create({ messages: [withParts] });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    const got = await store.get(verdict.record.id);
    expect(got?.messages[0]).toEqual(withParts);
  });
});

describe("appId 应用归属与隔离", () => {
  it("缺省创建时自动打上默认应用（general）标记", async () => {
    const res = await store.create({ title: "普通分析会话" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.appId).toBe("general");

    const read = await store.get(res.record.id);
    expect(read?.appId).toBe("general");
  });

  it("支持指定 appId 创建并持久化", async () => {
    const res = await store.create({ title: "研发效能会话", appId: "devops" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.record.appId).toBe("devops");

    const read = await store.get(res.record.id);
    expect(read?.appId).toBe("devops");
  });

  it("非法格式 appId 校验拦截", async () => {
    const bad1 = await store.create({ appId: "bad space app" });
    expect(bad1.ok).toBe(false);

    const bad2 = await store.create({ appId: "a".repeat(70) });
    expect(bad2.ok).toBe(false);
  });

  it("list 支持按 appId 隔离过滤", async () => {
    await store.create({ title: "分析 1", appId: "analytics" });
    await store.create({ title: "分析 2", appId: "analytics" });
    await store.create({ title: "研发 1", appId: "devops" });

    const all = await store.list();
    expect(all.length).toBe(3);

    const analyticsList = await store.list({ appId: "analytics" });
    expect(analyticsList.length).toBe(2);
    expect(analyticsList.every((s) => s.appId === "analytics")).toBe(true);

    const devopsList = await store.list({ appId: "devops" });
    expect(devopsList.length).toBe(1);
    expect(devopsList[0].appId).toBe("devops");
    expect(devopsList[0].title).toBe("研发 1");
  });

  it("支持指定 workspaceId 创建并持久化", async () => {
    const created = await store.create({
      title: "工作区关联会话",
      appId: "general",
      workspaceId: "ws_custom_123",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.record.workspaceId).toBe("ws_custom_123");

    const list = await store.list();
    const found = list.find((s) => s.id === created.record.id);
    expect(found?.workspaceId).toBe("ws_custom_123");
  });
});

describe("pinnedAt 置顶字段", () => {
  it("支持置顶与取消置顶，置顶会话按 pinnedAt 降序排在最前且仅改置顶时不刷新 updatedAt", async () => {
    const a = await store.create({ title: "A", createdAt: 1000, updatedAt: 1000 });
    const b = await store.create({ title: "B", createdAt: 2000, updatedAt: 2000 });
    const c = await store.create({ title: "C", createdAt: 3000, updatedAt: 3000 });
    if (!a.ok || !b.ok || !c.ok) throw new Error("seed failed");

    // 置顶 A（pinnedAt=5000）与 B（pinnedAt=6000）→ B, A, C
    const pinA = await store.update(a.record.id, { pinnedAt: 5000 });
    expect(pinA.ok && pinA.record.updatedAt).toBe(1000);
    await store.update(b.record.id, { pinnedAt: 6000 });

    const list1 = await store.list();
    expect(list1.map((s) => s.title)).toEqual(["B", "A", "C"]);
    expect(list1[0].pinnedAt).toBe(6000);

    // 取消置顶 B → 恢复原 updatedAt=2000，排在 A 之后、C 之后：A, C, B
    const unpinB = await store.update(b.record.id, { pinnedAt: null });
    expect(unpinB.ok && unpinB.record.updatedAt).toBe(2000);
    expect(unpinB.ok && "pinnedAt" in unpinB.record).toBe(false);

    const list2 = await store.list();
    expect(list2.map((s) => s.title)).toEqual(["A", "C", "B"]);
  });

  it("pinnedAt 非法类型/非正整数 → 400", () => {
    expect(validateSessionFields({ pinnedAt: -1 }).ok).toBe(false);
    expect(validateSessionFields({ pinnedAt: "yes" }).ok).toBe(false);
    expect(validateSessionFields({ pinnedAt: null }).ok).toBe(true);
  });
});

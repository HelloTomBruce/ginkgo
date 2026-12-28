import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDatasourceCapability,
  resolveSessionSources,
  type SessionActiveSummary,
  type SessionSourceDescriptor,
  type SessionSourcesManager,
} from "./resolveSessionSources";
import { createDatasourceManager } from "../manager";

/** 与 manager.ts DB_SOURCE_TOOLS 同源的镜像（工具名清单属 manager 语义，不在此重复裁决） */
const DB_SOURCE_TOOLS = ["execute_sql", "list_tables", "describe_table"];

interface StubSource {
  id: string;
  name: string;
  kind: "db" | "file";
  enabled: boolean;
  dbType?: string;
}

/**
 * 窄接口桩：逐字镜像 manager.ts resolveActive/list 的既有语义
 * （undefined=全部启用源；非空=按选中序取命中；未知/停用 id 静默丢弃——
 * 丢弃即诊断要抓的输入，由 resolveSessionSources 结构化）。
 */
function stubManager(sources: StubSource[]): SessionSourcesManager {
  const enabled = sources.filter((s) => s.enabled);
  return {
    resolveActive(ids) {
      const enabledMap = new Map<string, SessionActiveSummary>(
        enabled.map((s) => [
          s.id,
          {
            id: s.id,
            name: s.name,
            kind: s.kind,
            dbType: s.kind === "db" ? s.dbType : undefined,
            tools: DB_SOURCE_TOOLS,
          },
        ])
      );
      if (ids === undefined) return [...enabledMap.values()];
      return ids.flatMap((id) => {
        const hit = enabledMap.get(id);
        return hit ? [hit] : [];
      });
    },
    list(): SessionSourceDescriptor[] {
      return sources.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        enabled: s.enabled,
        dbType: s.kind === "db" ? s.dbType : undefined,
      }));
    },
  };
}

const SOURCES: StubSource[] = [
  { id: "db-a", name: "订单库", kind: "db", enabled: true, dbType: "postgres" },
  { id: "db-b", name: "用户库", kind: "db", enabled: true, dbType: "mysql" },
  { id: "file-c", name: "知识库文件", kind: "file", enabled: true },
  { id: "db-off", name: "归档库", kind: "db", enabled: false, dbType: "sqlite" },
];

describe("resolveSessionSources 三态语义（冻结 F1.1）", () => {
  it("undefined → 应用默认：全部已配置且 enabled 的源，mode=app-default", () => {
    const r = resolveSessionSources(stubManager(SOURCES), undefined);
    expect(r.mode).toBe("app-default");
    expect(r.diagnostics).toEqual([]);
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a", "db-b", "file-c"]);
    // 停用源不出现在默认集
    expect(r.activeSources.map((s) => s.id)).not.toContain("db-off");
  });

  it("undefined + 无源配置 → 应用默认仍为空集，mode 保持 app-default（不误标 explicit-none）", () => {
    const r = resolveSessionSources(stubManager([]), undefined);
    expect(r.mode).toBe("app-default");
    expect(r.activeSources).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it("[] → 用户显式无源：空集 + mode=explicit-none（与 undefined 可区分）", () => {
    const r = resolveSessionSources(stubManager(SOURCES), []);
    expect(r.mode).toBe("explicit-none");
    expect(r.activeSources).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it("三态可区分：undefined 与 [] 的 mode 不同（禁止 truthy 合并）", () => {
    const mgr = stubManager(SOURCES);
    const byDefault = resolveSessionSources(mgr, undefined);
    const explicitNone = resolveSessionSources(mgr, []);
    expect(byDefault.mode).not.toBe(explicitNone.mode);
    expect(byDefault.activeSources).not.toEqual(explicitNone.activeSources);
  });

  it("非空命中 → 仅返回已配置且 enabled 的选中源（保持选中序）", () => {
    const r = resolveSessionSources(stubManager(SOURCES), ["file-c", "db-a"]);
    expect(r.mode).toBe("filtered");
    expect(r.diagnostics).toEqual([]);
    expect(r.activeSources.map((s) => s.id)).toEqual(["file-c", "db-a"]);
    // 摘要形状符合 L0 契约（db/file 分型 + 工具名原文）
    expect(r.activeSources[0]).toEqual({
      id: "file-c",
      name: "知识库文件",
      kind: "file",
      dbType: undefined,
      tools: DB_SOURCE_TOOLS,
    });
  });

  it("非空含未知 id → unknown-source 诊断，不静默、永不 throw", () => {
    const r = resolveSessionSources(stubManager(SOURCES), ["db-a", "ghost-x"]);
    expect(r.mode).toBe("filtered");
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a"]);
    expect(r.diagnostics).toHaveLength(1);
    const d = r.diagnostics[0];
    expect(d.id).toBe("ghost-x");
    expect(d.code).toBe("unknown-source");
    expect(typeof d.message).toBe("string");
    expect(d.message.length).toBeGreaterThan(0);
    expect(d.message).toContain("ghost-x");
  });

  it("非空含停用 id → disabled-source 诊断，装配集不含停用源", () => {
    const r = resolveSessionSources(stubManager(SOURCES), ["db-off"]);
    expect(r.mode).toBe("filtered");
    expect(r.activeSources).toEqual([]);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({
      id: "db-off",
      code: "disabled-source",
    });
    expect(r.diagnostics[0].message).toContain("db-off");
  });

  it("混合选择：有效 + 未知 + 停用 → 只装配有效源，诊断齐全且 code 互斥分型", () => {
    const r = resolveSessionSources(stubManager(SOURCES), [
      "db-a",
      "ghost-x",
      "db-off",
      "db-b",
    ]);
    expect(r.mode).toBe("filtered");
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a", "db-b"]);
    expect(r.diagnostics).toEqual([
      {
        id: "ghost-x",
        code: "unknown-source",
        message: expect.any(String),
      },
      {
        id: "db-off",
        code: "disabled-source",
        message: expect.any(String),
      },
    ]);
  });

  it("全部选中源无效 → activeSources 空但 mode=filtered（区别于 explicit-none），诊断逐条在场", () => {
    const r = resolveSessionSources(stubManager(SOURCES), ["ghost-x", "db-off"]);
    expect(r.mode).toBe("filtered");
    expect(r.activeSources).toEqual([]);
    expect(r.diagnostics.map((d) => d.code)).toEqual([
      "unknown-source",
      "disabled-source",
    ]);
  });
});

describe("createDatasourceCapability（L0 DatasourceCapability 实例化）", () => {
  it("capability.resolveSessionSources 与独立函数同语义", () => {
    const mgr = stubManager(SOURCES);
    const cap = createDatasourceCapability(mgr);
    expect(cap.resolveSessionSources(undefined)).toEqual(
      resolveSessionSources(mgr, undefined)
    );
    expect(cap.resolveSessionSources([])).toEqual(
      resolveSessionSources(mgr, [])
    );
    expect(cap.resolveSessionSources(["db-a", "ghost-x"])).toEqual(
      resolveSessionSources(mgr, ["db-a", "ghost-x"])
    );
  });
});

describe("真实 DatasourceManager 接线（结构兼容 Q1.2 + 语义复用）", () => {
  const tmpDirs: string[] = [];

  /**
   * 落盘配置需要 db 源携带 connectionString（loadConfigFile 会跳过缺连接串的
   * db 源）；窄接口侧（StubSource）刻意不带连接数据——解析面不需要它。
   */
  const CONFIG_SOURCES = SOURCES.map((s) =>
    s.kind === "db" ? { ...s, connectionString: `x://${s.id}` } : s
  );

  function managerFor(content: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-sources-"));
    tmpDirs.push(dir);
    const configPath = path.join(dir, "datasources.json");
    fs.writeFileSync(configPath, content, "utf-8");
    // 结构兼容断言（编译期）：DatasourceManager 必须满足窄接口 SessionSourcesManager
    const manager: SessionSourcesManager = createDatasourceManager({ configPath });
    return manager;
  }

  afterEach(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
    tmpDirs.length = 0;
  });

  it("真 manager × undefined → 全部启用源（resolveActive 既有语义复用）", () => {
    const mgr = managerFor(JSON.stringify({ sources: CONFIG_SOURCES }));
    const r = resolveSessionSources(mgr, undefined);
    expect(r.mode).toBe("app-default");
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a", "db-b", "file-c"]);
    expect(r.diagnostics).toEqual([]);
  });

  it("真 manager × 非空含未知/停用 id → 结构化诊断 + 有效源照常装配", () => {
    const mgr = managerFor(JSON.stringify({ sources: CONFIG_SOURCES }));
    const r = resolveSessionSources(mgr, ["db-a", "ghost-x", "db-off"]);
    expect(r.mode).toBe("filtered");
    expect(r.activeSources.map((s) => s.id)).toEqual(["db-a"]);
    expect(r.diagnostics.map((d) => [d.id, d.code])).toEqual([
      ["ghost-x", "unknown-source"],
      ["db-off", "disabled-source"],
    ]);
    // 真 manager 摘要携带原文工具名清单
    expect(r.activeSources[0].tools).toEqual(DB_SOURCE_TOOLS);
  });

  it("真 manager × [] → 显式无源，未触碰 manager 读取面也不产生诊断", () => {
    const mgr = managerFor(JSON.stringify({ sources: CONFIG_SOURCES }));
    const r = resolveSessionSources(mgr, []);
    expect(r.mode).toBe("explicit-none");
    expect(r.activeSources).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });
});

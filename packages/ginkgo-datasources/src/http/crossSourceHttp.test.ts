// @vitest-environment node
// 移植自 analytics crossSourceRoutes.test.ts（§4.1 下沉：跨源设置 HTTP 面归
// datasources 能力层），改为经 createDatasourceHttpHandlers 工厂断言。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatasourceManager } from "../manager";
import { CrossSourceRegistry } from "../crossSource";
import { createDatasourceHttpHandlers } from "./datasourcesHttp";

const MAPPING = {
  projectSource: "zentao-cli",
  project: "42",
  projectName: "交易平台重构",
  repoSource: "gitlab",
  repo: "backend/trading-platform",
};

const BASE = "http://localhost:3006/api/cross-source";

let dir: string;
let file: string;
let sourcesArray: Array<{ id: string; name: string; enabled: boolean }>;
let http: ReturnType<typeof createDatasourceHttpHandlers>;

function put(body: string) {
  return http.handleCrossSource("PUT", new Request(BASE, { method: "PUT", body }));
}

function get() {
  return http.handleCrossSource("GET", new Request(BASE, { method: "GET" }));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cross-source-routes-"));
  file = path.join(dir, "map.json");
  sourcesArray = [
    // gitlab 停用：映射存在但单侧未启用，能力不成立
    { id: "zentao-cli", name: "禅道", enabled: true },
    { id: "gitlab", name: "GitLab", enabled: false },
  ];
  http = createDatasourceHttpHandlers({
    datasources: { list: vi.fn(() => sourcesArray) } as unknown as DatasourceManager,
    crossSourceRegistry: new CrossSourceRegistry({ configPath: file }),
  });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/cross-source（工厂挂载）", () => {
  it("返回映射清单、源列表（仅 id/name/enabled）与能力开关，不触发落盘", async () => {
    sourcesArray = [
      {
        id: "gitlab",
        name: "GitLab",
        enabled: false,
        // 管理器传入的是完整描述符：响应须裁剪到分区所需字段
        maskedConnectionString: "postgres://u:***@h/db",
      } as { id: string; name: string; enabled: boolean },
    ];

    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mappings: [],
      sources: [{ id: "gitlab", name: "GitLab", enabled: false }],
      active: false,
    });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("不支持的方法 404", async () => {
    const res = await http.handleCrossSource(
      "POST",
      new Request(BASE, { method: "POST", body: "{}" })
    );
    expect(res.status).toBe(404);
  });
});

describe("PUT /api/cross-source（工厂挂载）", () => {
  it("合法清单：落盘并回传规范化结果；单侧源停用时能力不成立", async () => {
    const res = await put(
      JSON.stringify({
        mappings: [{ ...MAPPING, projectSource: " zentao-cli ", projectName: "" }],
      })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      mappings: [
        {
          projectSource: "zentao-cli",
          project: "42",
          repoSource: "gitlab",
          repo: "backend/trading-platform",
        },
      ],
      sources: [
        { id: "zentao-cli", name: "禅道", enabled: true },
        { id: "gitlab", name: "GitLab", enabled: false },
      ],
      active: false,
    });
    expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toEqual({
      mappings: [
        {
          projectSource: "zentao-cli",
          project: "42",
          repoSource: "gitlab",
          repo: "backend/trading-platform",
        },
      ],
    });
  });

  it("映射双侧源均启用时 active=true，且与 /api/datasources 的 features 同一判定", async () => {
    sourcesArray = sourcesArray.map((s) => ({ ...s, enabled: true }));

    const res = await put(JSON.stringify({ mappings: [MAPPING] }));

    expect((await res.json()).active).toBe(true);
  });

  it("清空清单：mappings 为空数组即能力关闭", async () => {
    fs.writeFileSync(file, JSON.stringify({ mappings: [MAPPING] }));

    const res = await put(JSON.stringify({ mappings: [] }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mappings).toEqual([]);
    expect(body.active).toBe(false);
  });

  it("请求体缺 mappings 或不是 JSON：400 且不落盘", async () => {
    for (const raw of ["{}", "{ not json", JSON.stringify({ mapping: [] })]) {
      const res = await put(raw);
      expect(res.status).toBe(400);
      expect(Array.isArray((await res.json()).errors)).toBe(true);
    }
    expect(fs.existsSync(file)).toBe(false);
  });

  it("映射校验失败：400 附逐条 errors，原文件不变", async () => {
    fs.writeFileSync(file, JSON.stringify({ mappings: [MAPPING] }));
    const before = fs.readFileSync(file, "utf-8");

    const res = await put(
      JSON.stringify({ mappings: [MAPPING, { ...MAPPING, repo: "" }] })
    );

    expect(res.status).toBe(400);
    expect((await res.json()).errors).toEqual([
      "第 2 条映射：仓库路径 不能为空",
    ]);
    expect(fs.readFileSync(file, "utf-8")).toBe(before);
  });

  it("配置文件损坏：500 带原因，不覆盖原文件", async () => {
    fs.writeFileSync(file, "{ broken");

    const res = await put(JSON.stringify({ mappings: [] }));

    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("不是合法的 JSON 对象");
    expect(fs.readFileSync(file, "utf-8")).toBe("{ broken");
  });

  it("保存结果对其它注册表实例可见（新实例从同一文件读出）", async () => {
    await put(JSON.stringify({ mappings: [MAPPING] }));

    const other = createDatasourceHttpHandlers({
      datasources: { list: vi.fn(() => sourcesArray) } as unknown as DatasourceManager,
      crossSourceRegistry: new CrossSourceRegistry({ configPath: file }),
    });

    const res = await other.handleCrossSource(
      "GET",
      new Request(BASE, { method: "GET" })
    );
    expect((await res.json()).mappings).toEqual([MAPPING]);
  });
});

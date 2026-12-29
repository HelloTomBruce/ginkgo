import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadCapabilityCatalog,
  parseCapabilitiesArgs,
  renderCatalogList,
  renderCatalogEntry,
  suggestCatalogIds,
  KIND_ORDER,
  KIND_PRESENTATION,
} from "./capabilities.mjs";

const CLI_PKG_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

describe("parseCapabilitiesArgs", () => {
  it("空参 / id / --json / 组合", () => {
    expect(parseCapabilitiesArgs([])).toEqual({ id: undefined, json: false });
    expect(parseCapabilitiesArgs(["--json"])).toEqual({
      id: undefined,
      json: true,
    });
    expect(parseCapabilitiesArgs(["server.getTools"])).toEqual({
      id: "server.getTools",
      json: false,
    });
    expect(parseCapabilitiesArgs(["server.getTools", "--json"])).toEqual({
      id: "server.getTools",
      json: true,
    });
  });

  it("用法错误：未知选项 / 多个位置参数", () => {
    expect(parseCapabilitiesArgs(["--nope"]).error).toContain("未知选项");
    expect(parseCapabilitiesArgs(["a", "b"]).error).toContain("用法");
  });
});

describe("loadCapabilityCatalog", () => {
  it("解析到 CAPABILITY_CATALOG（requireSymbols 跳过陈旧 runtime 副本）", async () => {
    const { catalog, warning } = await loadCapabilityCatalog(CLI_PKG_ROOT);
    expect(warning).toBeNull();
    expect(Array.isArray(catalog)).toBe(true);
    // 契约面锚点：91 条（24+18+4+15+8+14+8），与 app-sdk 守卫一致。
    // （117/118 增 actionPolicies、TASK-122 前后 client/server/perm 各自扩容、
    // TASK-125 增 runtime.AppResolutionContext.warn——历史锚点 85 曾漂移未同步）
    expect(catalog.length).toBe(91);
    expect(catalog.some((e) => e.id === "server.getTools")).toBe(true);
  });

  it("KIND_ORDER 覆盖 catalog 实际全部 kind（新增 kind 漏登记即失败）", async () => {
    const { catalog } = await loadCapabilityCatalog(CLI_PKG_ROOT);
    const catalogKinds = new Set(catalog.map((e) => e.kind));
    const missing = [...catalogKinds].filter((k) => !KIND_ORDER.includes(k));
    expect(
      missing,
      `catalog 出现 KIND_ORDER 未登记的 kind：${missing.join("、")}——` +
        `请在 capabilities.mjs 的 KIND_ORDER/KIND_TITLES 与 capability-matrix.mjs 的 KIND_LABELS 登记，否则渲染会静默漏掉整类`
    ).toEqual([]);
  });
});

describe("renderCatalogList / renderCatalogEntry", () => {
  it("分组清单：全部 kind 标题 + 条目数汇总 + 详情指引", async () => {
    const { catalog } = await loadCapabilityCatalog(CLI_PKG_ROOT);
    const output = renderCatalogList(catalog);
    for (const [, title] of KIND_PRESENTATION) {
      expect(output).toContain(title);
    }
    expect(output).toContain("server.getTools");
    expect(output).toContain("ginkgo capabilities <条目id>");
    // 宿主内置标记只出现在 platformProvided 条目
    expect(output).toContain("[宿主内置]");
  });

  it("单条详情：签名/guideRef/内置判定", async () => {
    const { catalog } = await loadCapabilityCatalog(CLI_PKG_ROOT);
    const getTools = catalog.find((e) => e.id === "server.getTools");
    const detail = renderCatalogEntry(getTools);
    expect(detail).toContain("server.getTools（server-seam · stable）");
    expect(detail).toContain("签名：");
    expect(detail).toContain("规范：");
    const bash = catalog.find((e) => e.id === "cap.bash");
    expect(renderCatalogEntry(bash)).toContain("宿主内置判定：是");
  });
});

describe("suggestCatalogIds", () => {
  it("前缀优先、包含其次、上限 5", async () => {
    const { catalog } = await loadCapabilityCatalog(CLI_PKG_ROOT);
    const suggestions = suggestCatalogIds(catalog, "server.get");
    expect(suggestions[0]).toBe("server.getTools");
    expect(suggestCatalogIds(catalog, "gettools")).toContain("server.getTools");
    expect(suggestCatalogIds(catalog, "zzz-no-match")).toEqual([]);
    expect(suggestCatalogIds(catalog, "c").length).toBeLessThanOrEqual(5);
  });
});

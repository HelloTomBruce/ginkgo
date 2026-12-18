import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  renderContractDoc,
  loadContractCatalog,
  TEMPLATE_USED_IDS,
} from "./contract-doc.mjs";

const CLI_PKG_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const FULL_CONTRACT = {
  platformRange: ">=0.3.0 <0.4.0",
  clientAbi: 1,
};

describe("renderContractDoc", () => {
  it("catalog 可用：盖章信息 + 模板已用条目 ★ 标注 + 详情指引", async () => {
    const catalog = await loadContractCatalog(CLI_PKG_ROOT);
    expect(catalog).not.toBeNull();
    const doc = renderContractDoc({
      catalog,
      cliVersion: "9.9.9",
      ...FULL_CONTRACT,
    });
    expect(doc).toContain("CLI v9.9.9");
    expect(doc).toContain("engines.platform `>=0.3.0 <0.4.0`");
    expect(doc).toContain("clientAbi `1`");
    expect(doc).toContain("本模板已用到的扩展点");
    for (const id of ["server.buildSystemPrompt", "client.WorkspaceComponent", "manifest.bundledDeps"]) {
      expect(doc).toContain(`★ \`${id}\``);
    }
    expect(doc).toContain("ginkgo capabilities");
    expect(doc).toContain("ginkgo app validate");
    // 未标注为已用的条目不出现在「已用」区（全文只允许已用区出现 ★）
    const stars = doc.match(/★ `/g) ?? [];
    expect(stars).toHaveLength(TEMPLATE_USED_IDS.length);
  });

  it("catalog 不可用：降级版明确标注，不假装有目录", () => {
    const doc = renderContractDoc({
      catalog: null,
      cliVersion: "9.9.9",
      ...FULL_CONTRACT,
    });
    expect(doc).toContain("CAPABILITY_CATALOG 不可用");
    expect(doc).not.toContain("★");
  });

  it("usedIds 引用不存在的条目：输出漂移告警", async () => {
    const catalog = await loadContractCatalog(CLI_PKG_ROOT);
    const doc = renderContractDoc({
      catalog,
      cliVersion: "9.9.9",
      ...FULL_CONTRACT,
      usedIds: ["client.welcomeMessage", "client.goneTomorrow"],
    });
    expect(doc).toContain("client.goneTomorrow");
    expect(doc).toContain("漂移");
  });

  it("TEMPLATE_USED_IDS 全部存在于 catalog（模板标注与目录同步守卫）", async () => {
    const catalog = await loadContractCatalog(CLI_PKG_ROOT);
    expect(catalog).not.toBeNull();
    const known = new Set(catalog.map((e) => e.id));
    const missing = TEMPLATE_USED_IDS.filter((id) => !known.has(id));
    expect(
      missing,
      `TEMPLATE_USED_IDS 引用了目录中不存在的条目：${missing.join("、")}`
    ).toEqual([]);
  });
});

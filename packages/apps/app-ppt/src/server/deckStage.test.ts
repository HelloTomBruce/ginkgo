import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectDeckStage, validateDeckInSandbox } from "./deckStage";

/**
 * 工作流状态投影 golden：从沙箱事实推导阶段——
 * 状态活在磁盘上而非对话里，各种中间态都能确定性还原。
 */

async function makeSandbox(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-stage-"));
}

function specJson(over: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    deckId: "stage-deck",
    meta: { title: "阶段验证" },
    style: "classic",
    pages: [{ layout: "title", title: "t", notes: "n" }],
    ...over,
  });
}

const layouts = [
  { id: "cover", name: "封面", compose: [{ type: "text", x: 64, y: 150, w: 1152, h: 100, text: "封面", scale: "display", color: "fg" }] },
  { id: "section", name: "章节幕", compose: [{ type: "text", x: 64, y: 160, w: 1152, h: 76, text: "章节", scale: "display", color: "brand" }] },
];

describe("inspectDeckStage 状态投影", () => {
  let sandbox: string;

  beforeAll(async () => {
    sandbox = await makeSandbox();
    await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
  });

  it("spec 缺失 → empty", async () => {
    const s = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s.stage).toBe("empty");
    expect(s.specExists).toBe(false);
  });

  it("spec 非法 JSON → invalid + issues", async () => {
    await fs.writeFile(path.join(sandbox, "decks", "bad.spec.json"), "{oops", "utf-8");
    const s = await inspectDeckStage(sandbox, "decks/bad.spec.json", "full");
    expect(s.stage).toBe("invalid");
    expect(s.issues.join("; ")).toContain("JSON");
  });

  it("合法 spec 但校验失败（缺 notes）→ invalid", async () => {
    await fs.writeFile(
      path.join(sandbox, "decks", "nonotes.spec.json"),
      specJson({ pages: [{ layout: "title", title: "t" }] }),
      "utf-8"
    );
    const s = await inspectDeckStage(sandbox, "decks/nonotes.spec.json", "full");
    expect(s.stage).toBe("invalid");
  });

  it("合法 spec 无 layouts → drafting（含 layouts 建议提示）", async () => {
    await fs.writeFile(path.join(sandbox, "decks", "deck.spec.json"), specJson({}), "utf-8");
    const s = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s.stage).toBe("drafting");
    expect(s.issues.join("; ")).toContain("layouts");
  });

  it("无 layouts 简单 deck：产物齐全且新鲜 → deliverable（闭环可达）", async () => {
    // 独立 deckId：避免与共享沙箱里其他用例的产物文件互相污染
    const specAbs = path.join(sandbox, "decks", "loop.spec.json");
    await fs.writeFile(specAbs, specJson({ deckId: "loop-deck" }), "utf-8");
    // spec mtime 显式拨回 2s 前：utimes 的 Date 仅 ms 精度，与 writeFile 的 ns 精度
    // 同毫秒竞争会截断出「产物早于 spec」的假象（fresh 翻转的偶发来源）
    const past = new Date(Date.now() - 2000);
    await fs.utimes(specAbs, past, past);
    const html = path.join(sandbox, "decks", "loop-deck.html");
    const pptx = path.join(sandbox, "decks", "loop-deck.pptx");
    await fs.writeFile(html, "<html></html>", "utf-8");
    await fs.writeFile(pptx, "PK", "utf-8");
    const s = await inspectDeckStage(sandbox, "decks/loop.spec.json", "full");
    expect(s.stage).toBe("deliverable");
    expect(s.artifacts.fresh).toBe(true);
  });

  it("混合页启发式：模板页 ≤ 版式数但出现非模板页 → filling（不再误判 preview_ready）", async () => {
    const specAbs = path.join(sandbox, "decks", "deck.spec.json");
    await fs.writeFile(
      specAbs,
      specJson({
        layouts,
        pages: [
          { layout: "template", template: "cover", params: {}, notes: "n" },
          { layout: "bullets", title: "内容页", bullets: ["一"], notes: "n" },
        ],
      }),
      "utf-8"
    );
    const s = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s.stage).toBe("filling"); // 1 模板 + 1 bullets，pages(2) <= layouts(2) 但非全模板
  });

  it("layouts + 占位页（pages ≤ layouts）→ preview_ready；预览产物缺失记入 issues", async () => {
    await fs.writeFile(
      path.join(sandbox, "decks", "deck.spec.json"),
      specJson({
        layouts,
        pages: [
          { layout: "template", template: "cover", params: {}, notes: "n" },
          { layout: "template", template: "section", params: {}, notes: "n" },
        ],
      }),
      "utf-8"
    );
    const s = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s.stage).toBe("preview_ready");
    expect(s.hasLayouts).toBe(true);
    expect(s.artifacts.preview).toBe(false);
    expect(s.issues.join("; ")).toContain("预览页尚未生成");
  });

  it("pages > layouts 且产物缺失/过期 → filling；产物新鲜 + notes 齐备 → deliverable", async () => {
    const specText = specJson({
      layouts,
      pages: [
        { layout: "template", template: "cover", params: {}, notes: "n" },
        { layout: "bullets", title: "内容页", bullets: ["一"], notes: "n" },
        { layout: "bullets", title: "内容页2", bullets: ["二"], notes: "n" },
      ],
    });
    const specAbs = path.join(sandbox, "decks", "deck.spec.json");
    await fs.writeFile(specAbs, specText, "utf-8");
    // spec mtime 拨回过去：utimes 的 ms 精度与 writeFile 的 ns 精度同毫秒竞争会截断出假 stale
    const past = new Date(Date.now() - 2000);
    await fs.utimes(specAbs, past, past);
    const s1 = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s1.stage).toBe("filling");
    expect(s1.artifacts.pptx).toBe(false);

    // 产物存在但早于 spec（改完没编译）→ 仍 filling
    const pptx = path.join(sandbox, "decks", "stage-deck.pptx");
    const html = path.join(sandbox, "decks", "stage-deck.html");
    await fs.writeFile(pptx, "PK", "utf-8");
    await fs.writeFile(html, "<html></html>", "utf-8");
    const old = new Date(Date.now() - 60_000);
    await fs.utimes(pptx, old, old);
    expect((await inspectDeckStage(sandbox, "decks/deck.spec.json", "full")).stage).toBe("filling");

    // 产物新鲜 + notes 齐备 → deliverable
    await fs.utimes(html, new Date(), new Date());
    await fs.utimes(pptx, new Date(), new Date());
    const s3 = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(s3.stage).toBe("deliverable");
    expect(s3.artifacts.fresh).toBe(true);
  });

  it("readonly 与 full 的 nextAction 均由阶段机供给且 readonly 无执行工具名", async () => {
    const ro = await inspectDeckStage(sandbox, "decks/deck.spec.json", "readonly");
    expect(ro.stage).toBe("deliverable");
    expect(ro.nextAction).not.toContain("compile_deck");
    expect(ro.nextAction).not.toContain("previewDsl");
    const fu = await inspectDeckStage(sandbox, "decks/deck.spec.json", "full");
    expect(fu.nextAction).not.toBe(ro.nextAction);
  });

  it("路径穿越被拒绝", async () => {
    await expect(
      inspectDeckStage(sandbox, "../outside.spec.json", "full")
    ).rejects.toThrow();
  });
});

describe("validateDeckInSandbox 编辑期校验（编译策略分层）", () => {
  let sandbox: string;

  beforeAll(async () => {
    sandbox = await makeSandbox();
    await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(sandbox, { recursive: true, force: true });
  });

  it("layouts 存在 → 校验通过并附刷新的 previewDsl（零产物刷新权威预览）", async () => {
    await fs.writeFile(
      path.join(sandbox, "decks", "vd.spec.json"),
      specJson({
        layouts,
        pages: [{ layout: "template", template: "cover", params: {}, notes: "n" }],
      }),
      "utf-8"
    );
    const r = await validateDeckInSandbox(sandbox, "decks/vd.spec.json");
    expect(r.ok).toBe(true);
    expect(r.ok && r.previewDsl).toContain("```ginkgo");
    expect(r.ok && r.note).toContain("刷新");
  });

  it("无 layouts → 通过但无 previewDsl；非法 spec → 错误清单", async () => {
    await fs.writeFile(path.join(sandbox, "decks", "vd2.spec.json"), specJson({}), "utf-8");
    const ok = await validateDeckInSandbox(sandbox, "decks/vd2.spec.json");
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.previewDsl).toBeUndefined();

    await fs.writeFile(
      path.join(sandbox, "decks", "vd3.spec.json"),
      specJson({ pages: [{ layout: "title", title: "t" }] }),
      "utf-8"
    );
    const bad = await validateDeckInSandbox(sandbox, "decks/vd3.spec.json");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join("; ")).toContain("notes");
  });

  it("非法 JSON 抛出可读错误", async () => {
    await fs.writeFile(path.join(sandbox, "decks", "vd4.spec.json"), "{oops", "utf-8");
    await expect(validateDeckInSandbox(sandbox, "decks/vd4.spec.json")).rejects.toThrow("JSON");
  });
});

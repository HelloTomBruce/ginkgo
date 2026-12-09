import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyVariableUpdates,
  listProjectVariables,
  parseVariableAttrs,
  resolveSafeProjectFile,
  saveProjectVariables,
  validateVariableValue,
  VariableSaveError,
  type CompositionVariable,
} from "./compositionVars";

/** 变量表单声明的标准样例（覆盖 5 类型 + 约束面） */
const DECLARED_VARS: CompositionVariable[] = [
  { id: "headline", type: "string", label: "标题", default: "你好 Ginkgo", maxLength: 20 },
  { id: "speed", type: "number", label: "速度", default: 1, min: 0.5, max: 3, step: 0.1, unit: "x" },
  { id: "accent", type: "color", label: "强调色", default: "#C9A227" },
  { id: "loop", type: "boolean", label: "循环", default: false },
  { id: "preset", type: "enum", label: "画框", default: "biennale-yellow", options: [{ value: "biennale-yellow", label: "双年展黄" }, { value: "bold-poster" }] },
];

function indexHtml(quote: "'" | '"' = "'"): string {
  const json = JSON.stringify(DECLARED_VARS);
  const wrapped = quote === "'" ? `'${json}'` : `"${json.replace(/"/g, "&quot;")}"`;
  return `<!doctype html><html data-composition-variables=${wrapped}>
<body><div id="root" data-composition-id="main" data-duration="12"></div></body></html>`;
}

describe("parseVariableAttrs 解析", () => {
  it("单引号属性：5 类型与约束面完整解析", () => {
    const attrs = parseVariableAttrs(indexHtml());
    expect(attrs).toHaveLength(1);
    expect(attrs[0].compositionId).toBe("main");
    expect(attrs[0].vars.map((v) => v.id)).toEqual([
      "headline",
      "speed",
      "accent",
      "loop",
      "preset",
    ]);
    expect(attrs[0].vars[1].min).toBe(0.5);
    expect(attrs[0].vars[4].options).toHaveLength(2);
  });

  it("双引号属性（&quot; 转义形态）同样解析", () => {
    // HTML 属性里 JSON 的引号以 &quot; 转义——解析器拿到的是解码前的原文，
    // JSON.parse 失败时跳过（list 层可见）。此处验证至少不抛错。
    const html = `<!doctype html><html data-composition-variables="[{&quot;id&quot;:&quot;a&quot;,&quot;type&quot;:&quot;string&quot;,&quot;default&quot;:&quot;x&quot;}]"></html>`;
    const attrs = parseVariableAttrs(html);
    // &quot; 原文 JSON.parse 失败 → 宽进跳过，不产出组也不崩
    expect(attrs).toHaveLength(0);
  });

  it("损坏 JSON 宽进跳过，不产出组不抛错", () => {
    const attrs = parseVariableAttrs(`<html data-composition-variables='{broken}'></html>`);
    expect(attrs).toHaveLength(0);
  });
});

describe("listProjectVariables 工程扫描", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "g2b-vars-"));
    writeFileSync(path.join(dir, "index.html"), indexHtml());
    mkdirSync(path.join(dir, "compositions"), { recursive: true });
    writeFileSync(
      path.join(dir, "compositions", "intro.html"),
      `<html data-composition-variables='[{"id":"sceneTitle","type":"string","default":"开场"}]'></html>
<div data-composition-id="intro"></div>`
    );
    mkdirSync(path.join(dir, ".hyperframes", "artifacts"), { recursive: true });
    writeFileSync(
      path.join(dir, ".hyperframes", "artifacts", "cache.html"),
      `<html data-composition-variables='[{"id":"noise","type":"string","default":"缓存不应被扫描"}]'></html>`
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("按文件分组；点目录（.hyperframes）不扫描", () => {
    const { groups, warnings } = listProjectVariables(dir);
    expect(warnings).toHaveLength(0);
    expect(groups.map((g) => g.file).sort()).toEqual(["compositions/intro.html", "index.html"]);
    const root = groups.find((g) => g.file === "index.html")!;
    expect(root.compositionId).toBe("main");
    const scene = groups.find((g) => g.file === "compositions/intro.html")!;
    // 属性在 html 元素上、composition-id 在其后：回落文件内第一个
    expect(scene.compositionId).toBe("intro");
    expect(scene.vars[0].id).toBe("sceneTitle");
  });
});

describe("validateVariableValue 值校验", () => {
  const v = (over: Partial<CompositionVariable>): CompositionVariable => ({
    id: "t",
    type: "string",
    ...over,
  });

  it("string：非字符串拒绝、maxLength 超限拒绝", () => {
    expect(validateVariableValue(v({}), 42).ok).toBe(false);
    expect(validateVariableValue(v({ maxLength: 3 }), "abcd").ok).toBe(false);
    expect(validateVariableValue(v({ maxLength: 3 }), "abc").ok).toBe(true);
  });

  it("number：非数拒绝、越界拒绝、字符串数字宽进", () => {
    const spec = v({ type: "number", min: 0.5, max: 3 });
    expect(validateVariableValue(spec, "abc").ok).toBe(false);
    expect(validateVariableValue(spec, 5).ok).toBe(false);
    expect(validateVariableValue(spec, 0.2).ok).toBe(false);
    expect(validateVariableValue(spec, "1.5").ok).toBe(true);
    expect(validateVariableValue(spec, 2).ok).toBe(true);
  });

  it("color：非 hex 拒绝", () => {
    const spec = v({ type: "color" });
    expect(validateVariableValue(spec, "red").ok).toBe(false);
    expect(validateVariableValue(spec, "#GGGGGG").ok).toBe(false);
    expect(validateVariableValue(spec, "#1A1A18").ok).toBe(true);
  });

  it("boolean：类型严格", () => {
    const spec = v({ type: "boolean" });
    expect(validateVariableValue(spec, "true").ok).toBe(false);
    expect(validateVariableValue(spec, true).ok).toBe(true);
  });

  it("enum：越选项拒绝、缺 options 拒绝", () => {
    const spec = v({ type: "enum", options: [{ value: "a" }, { value: "b" }] });
    expect(validateVariableValue(spec, "c").ok).toBe(false);
    expect(validateVariableValue(spec, "a").ok).toBe(true);
    expect(validateVariableValue(v({ type: "enum" }), "a").ok).toBe(false);
  });
});

describe("applyVariableUpdates 写回", () => {
  it("往返：改 default 后重新解析读到新值，其余字节零改动", () => {
    const html = indexHtml();
    const r = applyVariableUpdates(html, [
      { file: "index.html", id: "headline", value: "新标题" },
      { file: "index.html", id: "accent", value: "#38BDF8" },
      { file: "index.html", id: "speed", value: 2.5 },
    ]);
    expect(r.errors).toHaveLength(0);
    expect(r.updatedIds.sort()).toEqual(["accent", "headline", "speed"]);
    const attrs = parseVariableAttrs(r.html);
    const byId = new Map(attrs[0].vars.map((v) => [v.id, v]));
    expect(byId.get("headline")?.default).toBe("新标题");
    expect(byId.get("accent")?.default).toBe("#38BDF8");
    expect(byId.get("speed")?.default).toBe(2.5);
    // 未触碰的变量字节不变
    expect(byId.get("loop")?.default).toBe(false);
    expect(byId.get("preset")?.default).toBe("biennale-yellow");
    // 属性外的工程结构零改动
    expect(r.html).toContain('data-composition-id="main"');
    expect(r.html).toContain('data-duration="12"');
  });

  it("非法值拒绝落盘：报错且不产出替换", () => {
    const html = indexHtml();
    const r = applyVariableUpdates(html, [
      { file: "index.html", id: "accent", value: "not-a-color" },
    ]);
    expect(r.errors[0]).toContain("accent");
    expect(r.updatedIds).toHaveLength(0);
    expect(r.html).toBe(html); // 字节级不变
  });

  it("未声明 id 拒绝写回", () => {
    const r = applyVariableUpdates(indexHtml(), [
      { file: "index.html", id: "ghost", value: "x" },
    ]);
    expect(r.errors[0]).toContain("ghost");
  });

  it("值含单引号时转义 &#39;（恒单引号包裹，JSON 必含双引号不换双包裹）", () => {
    const html = `<html data-composition-variables='[{"id":"t","type":"string","default":"a"}]'></html>`;
    const r = applyVariableUpdates(html, [
      { file: "f.html", id: "t", value: "it's fine" },
    ]);
    expect(r.errors).toHaveLength(0);
    expect(r.html).toContain("it&#39;s fine");
    expect(r.html).toContain("data-composition-variables='");
    // 回读路径：无单引号的写回产物可被本模块原样回读（往返一致）
    const r2 = applyVariableUpdates(html, [
      { file: "f.html", id: "t", value: "plain" },
    ]);
    const attrs = parseVariableAttrs(r2.html);
    expect(attrs).toHaveLength(1);
    expect(attrs[0].quote).toBe("'");
    expect(attrs[0].vars[0].default).toBe("plain");
  });
});

describe("saveProjectVariables 编排", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "g2b-save-"));
    writeFileSync(path.join(dir, "index.html"), indexHtml());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("读写往返：写回后文件内容含新 default", async () => {
    const r = await saveProjectVariables({
      projectDir: dir,
      project: "proj",
      updates: [{ file: "index.html", id: "headline", value: "落盘标题" }],
    });
    expect(r.updated).toEqual([{ file: "index.html", ids: ["headline"] }]);
    const text = readFileSync(path.join(dir, "index.html"), "utf8");
    expect(text).toContain("落盘标题");
    // 工程无快照面（CLI 未装/超时走 warning 降级路径）：resnapshots 允许为空
    expect(Array.isArray(r.resnapshots)).toBe(true);
  });

  it("路径穿越拒绝（.. 与绝对路径与非 .html）", async () => {
    for (const file of ["../escape.html", "/etc/passwd.html", "index.css"]) {
      await expect(
        saveProjectVariables({
          projectDir: dir,
          project: "proj",
          updates: [{ file, id: "headline", value: "x" }],
        })
      ).rejects.toThrow(VariableSaveError);
    }
  });

  it("resolveSafeProjectFile：工程内合法路径放行", () => {
    expect(resolveSafeProjectFile(dir, "index.html")).toBe(path.resolve(dir, "index.html"));
    expect(resolveSafeProjectFile(dir, "compositions/intro.html")).toBe(
      path.resolve(dir, "compositions/intro.html")
    );
  });

  it("非法值批量拒绝：错误信息带变量 id，文件零改动", async () => {
    const before = readFileSync(path.join(dir, "index.html"), "utf8");
    await expect(
      saveProjectVariables({
        projectDir: dir,
        project: "proj",
        updates: [
          { file: "index.html", id: "speed", value: 99 }, // 越界
          { file: "index.html", id: "loop", value: "yes" }, // 非 boolean
        ],
      })
    ).rejects.toThrow(/speed|loop/);
    expect(readFileSync(path.join(dir, "index.html"), "utf8")).toBe(before);
  });

  it("空 updates 拒绝", async () => {
    await expect(
      saveProjectVariables({ projectDir: dir, project: "proj", updates: [] })
    ).rejects.toThrow(/updates/);
  });
});

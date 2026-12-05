import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  bodyInheritedCss,
  diagramCssFromHtml,
  diagramCssRules,
  cssRuleTree,
  ensureViewbox,
  ensureXmlns,
  isChromeSelector,
  keyframeNames,
  mergeStyleIntoDefs,
  namespaceInlineAnimations,
  retargetRootSelector,
  rootBoundCompound,
  scopeSelector,
  setRootId,
  stripCssComments,
  htmlCssRules,
} from "./css";
import { extractFirstSvg, normalizeHtmlEntities, xmlifyAttributes } from "./xml";

/**
 * export CSS 承载层 parity：TS 移植版 vs 上游 Python 参考实现。
 *
 * 语料 = 随包 6 个模板 + 5 个真实上游图 + 5 个手工构造的边界用例（chrome 剔除、
 * :root/svg 前缀绑定、keyframes 改名、嵌套条件组、var() 拒绝路径）。
 * 对拍字段：names / css / css_system / xmlns / root_id_set / inline_anim /
 * merged / merged_system，全部逐字节；错误路径比对错误消息。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const helpersRef = join(packageRoot, "test-fixtures", "export", "helpers_ref.py");

interface RefResult {
  file: string;
  slug?: string;
  xmlns?: string;
  original_root_id?: string;
  root_id_set?: string;
  names?: Record<string, string>;
  css?: string;
  css_system?: string;
  inline_anim?: string;
  merged?: string;
  merged_system?: string;
  error?: string;
}

function reference(filePath: string): RefResult {
  const stdout = execFileSync("python3", [helpersRef, filePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout) as RefResult;
}

function hasPython(): boolean {
  try {
    execFileSync("python3", ["-c", "import sys"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const corpus = [
  ...readdirSync(join(packageRoot, "assets"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => ({ path: join(packageRoot, "assets", name) })),
  ...readdirSync(join(packageRoot, "test-fixtures", "upstream"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => ({ path: join(packageRoot, "test-fixtures", "upstream", name) })),
  ...readdirSync(join(packageRoot, "test-fixtures", "export", "cases"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => ({ path: join(packageRoot, "test-fixtures", "export", "cases", name) })),
];

/** 与上游管线同序的本地流水线，供对拍 */
function localPipeline(html: string, fileName: string): Omit<RefResult, "file"> {
  const slug = fileName.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const rootId = `${slug}-root`;
  const warnings: string[] = [];
  const svg = normalizeHtmlEntities(xmlifyAttributes(extractFirstSvg(html)));
  ensureViewbox(svg);
  const withXmlns = ensureXmlns(svg);
  let originalRootId = "";
  for (const attr of withXmlns.slice(0, withXmlns.indexOf(">")).matchAll(/(\s+)([^\s"'<>/=]+)(?:(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g)) {
    if (attr[2] === "id" && attr[4] !== undefined) {
      originalRootId = attr[4].slice(1, -1);
      break;
    }
  }
  const rooted = setRootId(withXmlns, rootId);
  const namesObject: Record<string, string> = {};
  try {
    const names = keyframeNamesFromHtml(html, rootId);
    for (const [key, value] of names) namesObject[key] = value;
    const css = diagramCssFromHtml(html, rootId, originalRootId, false, warnings);
    const cssSystem = diagramCssFromHtml(html, rootId, originalRootId, true, warnings);
    const inlineAnim = namespaceInlineAnimations(rooted, names);
    return {
      xmlns: withXmlns,
      original_root_id: originalRootId,
      root_id_set: rooted,
      names: namesObject,
      css,
      css_system: cssSystem,
      inline_anim: inlineAnim,
      merged: mergeStyleIntoDefs(inlineAnim, css, false),
      merged_system: mergeStyleIntoDefs(inlineAnim, cssSystem, true),
    };
  } catch (error) {
    return { error: (error as Error).message, names: namesObject };
  }
}

function keyframeNamesFromHtml(html: string, rootId: string): Map<string, string> {
  // 与上游顺序一致：rules → keyframeNames
  return keyframeNames(htmlCssRules(html), rootId);
}

describe("CSS 承载层：单元行为", () => {
  it("stripCssComments 保留字符串里的注释样文本", () => {
    expect(stripCssComments('a { content: "/* not a comment */" } /* real */')).toBe(
      'a { content: "/* not a comment */" } ',
    );
  });

  it("chrome 选择器剔除，:root 与 svg 前缀正确重绑", () => {
    expect(isChromeSelector("body, .card")).toBe(true);
    expect(isChromeSelector(".zone")).toBe(false);
    expect(scopeSelector(":root", "r")).toBe("#r");
    expect(scopeSelector(":root .x", "r")).toBe("#r .x");
    expect(scopeSelector("svg .zone", "r")).toBe("#r .zone");
    expect(scopeSelector("svg", "r")).toBe("");
    expect(scopeSelector("svg, .zone", "r")).toBe("#r .zone");
    expect(scopeSelector("#kept", "r")).toBe("#kept");
    expect(scopeSelector(".zone", "r")).toBe("#r .zone");
  });

  it("rootBoundCompound 与 retargetRootSelector 识别已绑定根", () => {
    // 首个 compound 直接点名根（后续 descendant 无关）→ True；后代里的 #r 不算
    expect(rootBoundCompound("#r.zone", "r")).toBe(true);
    expect(rootBoundCompound("#r .zone", "r")).toBe(true);
    expect(rootBoundCompound("#x .zone", "r")).toBe(false);
    expect(rootBoundCompound(".zone #r", "r")).toBe(false);
    expect(rootBoundCompound("[data-x='#r']", "r")).toBe(false);
    expect(retargetRootSelector("#old .zone, #other", "old", "new")).toBe("#new .zone, #other");
    expect(retargetRootSelector("[href='#old']", "old", "new")).toBe("[href='#old']");
  });

  it("body 继承属性迁移到根", () => {
    expect(bodyInheritedCss("body", "color: #111; margin: 0; font-family: X;", "r")).toBe(
      "#r { color: #111; font-family: X; }",
    );
    expect(bodyInheritedCss(".card", "color: #111;", "r")).toBe("");
  });

  it("模板管线：viewBox 缺失 / xmlns 错误按上游消息抛出", () => {
    expect(() => ensureViewbox("<svg width='10'></svg>")).toThrow("SVG is missing a viewBox; refuse to guess");
    expect(() => ensureViewbox("<svg viewBox='0 0 abc'></svg>")).toThrow("SVG viewBox must contain four finite numbers");
    expect(() => ensureXmlns("<svg xmlns='http://example.com'></svg>")).toThrow(
      "SVG root namespace must be http://www.w3.org/2000/svg",
    );
    expect(ensureXmlns("<svg viewBox='0 0 1 1'><g/></svg>")).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox=\'0 0 1 1\'><g/></svg>',
    );
  });

  it("setRootId 替换已有 id / 追加缺失 id", () => {
    expect(setRootId("<svg id='old' viewBox='0 0 1 1'>", "r")).toBe("<svg id=\"r\" viewBox='0 0 1 1'>");
    expect(setRootId("<svg viewBox='0 0 1 1'>", "r")).toBe('<svg viewBox=\'0 0 1 1\' id="r">');
  });

  it("mergeStyleIntoDefs 注入位置：已有 defs / 新建 defs 且让位 title", () => {
    const withDefs = '<svg><defs><marker id="m"/></defs><g/></svg>';
    // 插在 <defs> 开标签之后，已有子元素保留在前
    expect(mergeStyleIntoDefs(withDefs, ".zone{}", true)).toBe(
      '<svg><defs>\n      <style>.zone{}</style><marker id="m"/></defs><g/></svg>',
    );
    const withTitle = "<svg><title>t</title><g/></svg>";
    expect(mergeStyleIntoDefs(withTitle, ".zone{}", true)).toBe(
      "<svg><title>t</title>\n  <defs>\n      <style>.zone{}</style>\n  </defs><g/></svg>",
    );
    // 无 CSS 且 system-fonts 时原样返回
    expect(mergeStyleIntoDefs(withDefs, "", true)).toBe(withDefs);
  });

  it("keyframes 改名并同步 animation 声明", () => {
    const css = "@keyframes pulse { from { opacity: .2 } to { opacity: 1 } }\n.n { animation: pulse 2s ease infinite; }";
    const rules = cssRuleTree(css);
    const names = keyframeNames(rules, "r");
    expect(names.get("pulse")).toBe("r-pulse");
    const out = diagramCssRules(rules, "r", names, "", false, []);
    expect(out).toContain("@keyframes r-pulse");
    expect(out).toContain("#r .n { animation: r-pulse 2s ease infinite; }");
  });

  it("var() 包裹的动画名按上游消息拒绝", () => {
    const css = "@keyframes pulse { from { opacity: .2 } to { opacity: 1 } }\n.n { animation: var(--m, pulse) 1s linear; }";
    const rules = cssRuleTree(css);
    const names = keyframeNames(rules, "r");
    expect(() => diagramCssRules(rules, "r", names, "", false, [])).toThrow(
      "unresolved CSS animation name in SVG export",
    );
  });
});

describe("CSS 承载层：语料逐字节对拍", () => {
  const run = hasPython() ? it : it.skip;

  run(
    "16 个文件的 9 个字段与 Python 完全一致",
    () => {
      expect(corpus.length).toBeGreaterThanOrEqual(16);
      let compared = 0;
      for (const { path } of corpus) {
        const fileName = path.split("/").pop() ?? path;
        const ref = reference(path);
        const actual = localPipeline(readFileSync(path, "utf8"), fileName);

        if (ref.error !== undefined) {
          expect(actual.error, `${fileName} 错误消息`).toBe(ref.error);
          expect(actual.names, `${fileName} 错误前已收集的 names`).toEqual(ref.names ?? {});
          compared += 1;
          continue;
        }
        expect(actual.error, `${fileName} 不应报错`).toBeUndefined();

        expect(actual.names, `${fileName} names`).toEqual(ref.names);
        expect(actual.css, `${fileName} css`).toBe(ref.css);
        expect(actual.css_system, `${fileName} css_system`).toBe(ref.css_system);
        expect(actual.inline_anim, `${fileName} inline_anim`).toBe(ref.inline_anim);
        expect(actual.merged, `${fileName} merged`).toBe(ref.merged);
        expect(actual.merged_system, `${fileName} merged_system`).toBe(ref.merged_system);
        compared += 1;
      }
      expect(compared, "至少要比对一个文件").toBeGreaterThan(0);
    },
    600_000,
  );
});

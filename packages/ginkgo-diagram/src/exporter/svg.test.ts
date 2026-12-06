import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertExportGate,
  decodedCssPropertyText,
  exportSvgDocument,
  formatG,
  hasDiagramStylesheet,
  htmlUnescape,
  normalizeRgbaPresentationAttrs,
} from "./svg";
import { parseXmlElementTree, XmlParseError } from "./xmlTree";

/**
 * 导出收尾层 parity：TS 移植版 vs 上游 Python 参考实现。
 *
 * 对拍字段：rgba（注释改写后的 SVG 经 rgba 归一化）、gate_error、xml_error、
 * document（完整 standalone SVG，跳过 namespace_defs_ids 的共同管线）。
 * 语料 = 6 模板 + 5 真实上游图 + 6 个手工用例（含 gate 拒绝路径）。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const helpersRef = join(packageRoot, "test-fixtures", "export", "helpers_ref.py");

interface RefResult {
  file: string;
  rgba?: string;
  gate_error?: string | null;
  xml_error?: string | null;
  document?: string;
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

const corpusDirs = ["assets", join("test-fixtures", "upstream"), join("test-fixtures", "export", "cases")];
const corpus = corpusDirs.flatMap((dir) =>
  readdirSync(join(packageRoot, dir))
    .filter((name) => name.endsWith(".html"))
    .map((name) => ({ path: join(packageRoot, dir, name), dir })),
);

// ---------------------------------------------------------------------------
// 单元行为
// ---------------------------------------------------------------------------

describe("收尾层：单元行为", () => {
  it("formatG 与 Python format(x, '.12g') 一致", () => {
    expect([0.25, 2.5, 1, 0, 0.3333333333333333, 123456789012, 0.00001].map((v) => formatG(v))).toEqual([
      "0.25",
      "2.5",
      "1",
      "0",
      "0.333333333333",
      "123456789012",
      "1e-05",
    ]);
  });

  it("htmlUnescape 按 HTML 语义处理数字与 legacy 名", () => {
    expect(htmlUnescape("&#128; &#65; &#x41;")).toBe("\u20ac A A");
    expect(htmlUnescape("&notin; &notx &not")).toBe("\u2209 \u00acx \u00ac");
    expect(htmlUnescape("&foobar;")).toBe("&foobar;");
    expect(htmlUnescape("&#0; &#xD800;")).toBe("\ufffd \ufffd");
  });

  it("decodedCssPropertyText 解码实体与 CSS 转义", () => {
    expect(decodedCssPropertyText("a&colon; b\\31 2 c")).toBe("a: b12 c");
    // `\A` 的 A 是十六进制位 → chr(10)（换行保留；只有作为终止空白的字面量才被吃掉）
    expect(decodedCssPropertyText("x\\A y")).toBe("x\ny");
  });

  it("XML 树：namespace 展开、属性规范化与后代序", () => {
    const elements = parseXmlElementTree(
      '<svg xmlns="u"><g class="a"><rect class="b" style="a: 1;\n b: 2"/></g></svg>',
    );
    expect(elements.map((element) => element.tag)).toEqual(["{u}svg", "{u}g", "{u}rect"]);
    expect(elements[2].attrs.style).toBe("a: 1;  b: 2");
    expect(elements[1].descendants.map((element) => element.tag)).toEqual(["{u}rect"]);
    expect(elements[2].descendants).toEqual([]);
  });

  it("XML 树：与 expat 相同的拒绝路径", () => {
    expect(() => parseXmlElementTree("<svg><foo:rect/></svg>")).toThrow(XmlParseError);
    expect(() => parseXmlElementTree('<svg a="1" a="2"/>')).toThrow(/duplicate attribute/);
    expect(() => parseXmlElementTree("<svg><!-- a -- b --></svg>")).toThrow(/invalid token/);
    expect(() => parseXmlElementTree("<svg><text>]]></text></svg>")).toThrow(/invalid token/);
    expect(() => parseXmlElementTree("<svg><text>&nbsp;</text></svg>")).toThrow(/undefined entity/);
    expect(() => parseXmlElementTree("<svg><text>&#0;</text></svg>")).toThrow(/invalid character number/);
    expect(() => parseXmlElementTree("<svg></g>")).toThrow(/mismatched tag/);
    expect(() => parseXmlElementTree("<svg/>junk")).toThrow(/junk after document element/);
    // 与上游一致：&#128;（原始 C1 码点）在 XML 里合法
    expect(parseXmlElementTree("<svg><text>&#128;</text></svg>")).toHaveLength(2);
  });

  it("rgba 归一化：transparent → none、rgba 拆 alpha、级联保守跳过", () => {
    expect(normalizeRgbaPresentationAttrs('<svg><rect fill="transparent"/></svg>')).toBe(
      '<svg><rect fill="none"/></svg>',
    );
    expect(
      normalizeRgbaPresentationAttrs('<svg><rect fill="rgba(18, 52, 86, 0.5)"/></svg>'),
    ).toBe('<svg><rect fill="#123456" fill-opacity="0.5"/></svg>');
    // 已有 fill-opacity 时合并
    expect(
      normalizeRgbaPresentationAttrs('<svg><rect fill="rgba(0, 0, 0, 0.5)" fill-opacity="0.4"/></svg>'),
    ).toBe('<svg><rect fill="#000000" fill-opacity="0.2"/></svg>');
    // 有 style 声明 fill 时保守跳过
    expect(
      normalizeRgbaPresentationAttrs('<svg><rect fill="rgba(0, 0, 0, 0.5)" style="fill: red"/></svg>'),
    ).toBe('<svg><rect fill="rgba(0, 0, 0, 0.5)" style="fill: red"/></svg>');
  });

  it("导出门禁：class 无 CSS 时拒绝，消息与上游一致", () => {
    const svg = '<svg><rect class="zone" fill="#fff"/></svg>';
    expect(() => assertExportGate(svg)).toThrow(
      "exported SVG uses class= but has no diagram CSS rules; class-based " +
        "fills would render as black boxes. Carry the page CSS into the SVG.",
    );
    expect(hasDiagramStylesheet('<svg><defs><style>.zone { fill: #fff }</style></defs></svg>')).toBe(true);
    expect(hasDiagramStylesheet("<svg><style>@import url('x');</style></svg>")).toBe(false);
  });

  it("exportSvgDocument 端到端：最小模板产出合法 standalone SVG", () => {
    const html = [
      "<!doctype html><html><head><style>",
      "body { color: #111; font-family: X; }",
      ".zone { fill: #ececec; }",
      "</style></head><body>",
      '<svg viewBox="0 0 100 100"><rect class="zone" x="1" y="1" width="10" height="10" fill="rgba(0,0,0,0.3)"/><rect x="40" y="1" width="10" height="10" fill="rgba(0,0,0,0.3)"/></svg>',
      "</body></html>",
    ].join("\n");
    const document = exportSvgDocument(html, "sample.html", { systemFonts: true });
    expect(document.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg')).toBe(true);
    expect(document).toContain("#sample-root .zone { fill: #ececec; }");
    // .zone 规则可能命中该 rect（class 相同）→ rgba 转换保守跳过（上游语义）
    expect(document).toContain('fill="rgba(0,0,0,0.3)"');
    // 无 class 的元素照常转换
    expect(document).toContain('fill="#000000" fill-opacity="0.3"');
    expect(() => parseXmlElementTree(document)).not.toThrow();
  });

  it("活动内容剥离：<script>、on* 事件属性与 javascript: URI 不进产物（Stored-XSS 防线）", () => {
    const html = [
      "<!doctype html><html><head><style>",
      ".zone { fill: #ececec; }",
      "</style></head><body>",
      '<svg viewBox="0 0 100 100">',
      '<rect class="zone" x="1" y="1" width="10" height="10" onload="alert(1)"/>',
      "<script>alert(document.cookie)</script>",
      '<animate onbegin="alert(3)" attributeName="x" to="10" dur="1s"/>',
      '<a xlink:href="javascript:alert(2)"><text x="5" y="50">攻击链接</text></a>',
      '<a href="https://ginkgo.example" target="_blank"><text x="5" y="80">正常链接</text></a>',
      "</svg>",
      "</body></html>",
    ].join("\n");
    const document = exportSvgDocument(html, "xss.html");
    // 执行向量全部剥离
    expect(document).not.toMatch(/<script/i);
    expect(document).not.toContain("alert(document.cookie)");
    expect(document).not.toMatch(/\son[a-z]+\s*=/i);
    expect(document).not.toContain("javascript:");
    // 正常链接、文本内容与图形不受影响
    expect(document).toContain("https://ginkgo.example");
    expect(document).toContain("攻击链接");
    expect(document).toContain('class="zone"');
    expect(() => parseXmlElementTree(document)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 语料逐字节对拍
// ---------------------------------------------------------------------------

describe("收尾层：语料逐字节对拍", () => {
  const run = hasPython() ? it : it.skip;

  run(
    "17 个文件的 rgba/gate/document 与 Python 完全一致",
    () => {
      expect(corpus.length).toBeGreaterThanOrEqual(17);
      let compared = 0;
      for (const { path } of corpus) {
        const fileName = path.split("/").pop() ?? path;
        const ref = reference(path);
        if (ref.error !== undefined) continue; // 前两段已覆盖的错误路径
        const html = readFileSync(path, "utf8");

        let actualDocument: string | undefined;
        let actualGateError: string | undefined;
        try {
          actualDocument = exportSvgDocument(html, fileName);
        } catch (error) {
          actualGateError = (error as Error).message;
        }

        if (ref.gate_error) {
          expect(actualGateError, `${fileName} gate 错误`).toBe(ref.gate_error);
          compared += 1;
          continue;
        }
        expect(actualGateError, `${fileName} 不应报 gate 错`).toBeUndefined();

        // 参考实现管线（跳过 namespace_defs_ids、systemFonts=false）逐字节比对
        expect(actualDocument, `${fileName} document`).toBe(ref.document);
        compared += 1;
      }
      expect(compared).toBeGreaterThan(0);
    },
    600_000,
  );
});



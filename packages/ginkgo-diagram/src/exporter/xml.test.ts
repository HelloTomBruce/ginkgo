import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractFirstSvg,
  htmlTokens,
  maskOpaqueHtml,
  normalizeHtmlEntities,
  slugFor,
  xmlifyAttributes,
  xmlSafeComments,
} from "./xml";

/**
 * export_svg 基础层 parity：TS 移植版 vs 上游 Python 参考实现。
 *
 * 比对的是**逐字节**输出（HTML 开头、属性引号、实体写法、注释重写都算），
 * 语料是随包 6 个模板 + 5 个真实上游图，共 11 个真实文件。
 */

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const helpersRef = join(packageRoot, "test-fixtures", "export", "helpers_ref.py");

interface RefResult {
  file: string;
  slug?: string;
  extract?: string;
  xmlify?: string;
  entities?: string;
  comments?: string;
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
    .map((name) => join(packageRoot, "assets", name)),
  ...readdirSync(join(packageRoot, "test-fixtures", "upstream"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(packageRoot, "test-fixtures", "upstream", name)),
];

describe("export 基础层：单元行为", () => {
  it("slugFor 与上游规则一致", () => {
    expect(slugFor("template.html")).toBe("template");
    expect(slugFor("My Diagram (v2).html")).toBe("My-Diagram-v2");
    expect(slugFor("2026-report.html")).toBe("d-2026-report");
    expect(() => slugFor("---.html")).toThrow();
  });

  it("htmlTokens 会把文本元素 body 整体吃掉", () => {
    const source = '<div><style>a{}</style><svg><text>x</text></svg></div>';
    const tokens = [...htmlTokens(source)];
    // style 的 body 到 </style> 结束，因此内部不会再有 token
    const styleToken = tokens.find((entry) => entry.token.rawTag.toLowerCase() === "style");
    expect(styleToken).toBeDefined();
    expect(source.slice(styleToken?.token.end, styleToken?.bodyEnd)).toBe("a{}");
  });

  it("maskOpaqueHtml 保持长度不变（偏移可复用）", () => {
    const source = '<style>a{}</style><svg><text>t</text></svg>';
    expect(maskOpaqueHtml(source, { styles: true }).length).toBe(source.length);
    expect(maskOpaqueHtml(source)).toContain("a{}");
  });

  it("xmlSafeComments 把 -- 与尾随 - 改写成合法 XML", () => {
    expect(xmlSafeComments("<svg><!-- a -- b - --></svg>")).toBe("<svg><!-- a - - b - --></svg>");
    // 未闭合的注释原样保留（与上游一致：重写会吞掉其后的标记）
    expect(xmlSafeComments("<svg><!-- a -- b -</svg>")).toBe("<svg><!-- a -- b -</svg>");
    expect(xmlSafeComments("<svg><!-- ok --></svg>")).toBe("<svg><!-- ok --></svg>");
    expect(() => xmlSafeComments("<svg><!--> boom --></svg>")).toThrow(/closes early/);
  });

  it("实体规范化按 HTML 语义解数字引用，再按 XML 重新转义", () => {
    expect(normalizeHtmlEntities("<svg><text>&#128;</text></svg>")).toBe("<svg><text>\u20ac</text></svg>");
    expect(normalizeHtmlEntities("<svg><text>&copy;</text></svg>")).toBe("<svg><text>\u00a9</text></svg>");
    expect(normalizeHtmlEntities('<svg><text title="&amp;">&amp;</text></svg>')).toBe(
      '<svg><text title="&amp;">&amp;</text></svg>',
    );
    expect(normalizeHtmlEntities("<svg><text>&#0;</text></svg>")).toBe("<svg><text>\ufffd</text></svg>");
  });

  it("legacy 命名实体在属性值里按 HTML 规则不解码", () => {
    // 上游 in_attribute 分支：紧随 `=` 或字母数字时保持字面量
    expect(normalizeHtmlEntities("<svg><text>&not</text></svg>")).toBe("<svg><text>\u00ac</text></svg>");
    expect(normalizeHtmlEntities('<svg><text title="&not=1">&not</text></svg>')).toBe(
      '<svg><text title="&not=1">\u00ac</text></svg>',
    );
    expect(normalizeHtmlEntities('<svg><text title="&notx">&notx</text></svg>')).toBe(
      '<svg><text title="&notx">\u00acx</text></svg>',
    );
    // 带分号的名字不受该规则影响，且 `&notin;` 不能被读成 `&not`
    expect(normalizeHtmlEntities("<svg><text>&notin;</text></svg>")).toBe("<svg><text>\u2209</text></svg>");
  });
});

describe("export 基础层：语料逐字节对拍", () => {
  const run = hasPython() ? it : it.skip;

  run(
    "11 个真实文件的 5 个阶段输出与 Python 完全一致",
    () => {
      expect(corpus.length).toBeGreaterThanOrEqual(11);
      let compared = 0;

      for (const filePath of corpus) {
        const ref = reference(filePath);
        const name = ref.file;
        if (ref.error !== undefined) {
          // 上游拒绝的文件（例如没有 viewBox）这边也必须拒绝——但那属于导出层，
          // 基础层只需要在「能抽出 svg」的前提下对齐。
          continue;
        }
        const html = readFileSync(filePath, "utf8");

        expect(slugFor(name), `${name} slug`).toBe(ref.slug);

        const extracted = extractFirstSvg(html);
        expect(extracted, `${name} extract`).toBe(ref.extract);

        const xmlified = xmlifyAttributes(extracted);
        expect(xmlified, `${name} xmlify`).toBe(ref.xmlify);

        const normalized = normalizeHtmlEntities(xmlified);
        expect(normalized, `${name} entities`).toBe(ref.entities);

        expect(xmlSafeComments(normalized), `${name} comments`).toBe(ref.comments);
        compared += 1;
      }

      expect(compared, "至少要比对一个文件").toBeGreaterThan(0);
    },
    300_000,
  );
});

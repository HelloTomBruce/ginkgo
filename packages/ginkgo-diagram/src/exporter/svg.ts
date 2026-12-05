/**
 * @ginkgolab/diagram - SVG 导出收尾层（TypeScript 移植，零运行时依赖）
 *
 * 移植来源：上游 `diagram-design` v2.6.192 `scripts/export_svg.py` 的收尾段。
 * 上游 Python 版仅用于 parity 测试的参考实现，运行时永不调用。
 *
 * 本文件覆盖（与 Python 版逐字节对齐）：
 *   - `normalize_rgba_presentation_attrs` → {@link normalizeRgbaPresentationAttrs}
 *     （依赖 {@link ./xmlTree} 的 ET 语义 XML 树做后代/级联判定）
 *   - `_decoded_css_property_text`        → {@link decodedCssPropertyText}
 *   - `has_diagram_stylesheet`            → {@link hasDiagramStylesheet}
 *   - `assert_export_gate`                → {@link assertExportGate}
 *   - `export_svg_document`               → {@link exportSvgDocument}
 *   - `.12g` 数字格式                      → {@link formatG}
 *
 * **有意延后**：`namespace_defs_ids`（多图共存的 defs ID 隔离，上游 202 行）。
 * 单文件导出语义完整；多个导出 SVG 内联进同一宿主文档时才需要，
 * 届时补齐并同步 `exportSvgDocument` 的管线顺序。
 */

import {
  START_TAG_RE,
  TAG_ATTR_RE,
  decodeXmlReferences,
  extractFirstSvg,
  rewriteStartTags,
  xmlifyAttributes,
  xmlSafeComments,
  normalizeHtmlEntities,
  slugFor,
} from "./xml";
import {
  diagramCssRules,
  ensureViewbox,
  ensureXmlns,
  htmlCssRules,
  keyframeNames,
  mergeStyleIntoDefs,
  namespaceInlineAnimations,
  selectorListParts,
  setRootId,
  stripCssComments,
} from "./css";
import { HTML5_ENTITIES, LEGACY_ENTITY_NAMES } from "./htmlEntities";
import { parseXmlElementTree, assertWellFormedXml, XmlElement } from "./xmlTree";
import { flattenSvgCss } from "./cssFlatten";

// ---------------------------------------------------------------------------
// 数字格式：Python `format(x, ".12g")`
// ---------------------------------------------------------------------------

export function formatG(value: number, significantDigits = 12): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  const exponent = Math.floor(Math.log10(abs));
  if (exponent < -4 || exponent >= significantDigits) {
    const mantissa = value
      .toExponential(significantDigits - 1)
      .replace(/(\.\d*?)0+e/, "$1e")
      .replace(/\.e/, "e");
    return mantissa.replace(/e([+-])(\d)$/, "e$10$2");
  }
  const decimals = Math.max(0, significantDigits - 1 - exponent);
  const fixed = value.toFixed(Math.min(20, decimals));
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

// ---------------------------------------------------------------------------
// HTML 实体还原（Python `html.unescape` 的等价实现）
// ---------------------------------------------------------------------------

const C1_REMAP: Record<number, string> = {
  0x80: "\u20ac",
  0x82: "\u201a",
  0x83: "\u0192",
  0x84: "\u201e",
  0x85: "\u2026",
  0x86: "\u2020",
  0x87: "\u2021",
  0x88: "\u02c6",
  0x89: "\u2030",
  0x8a: "\u0160",
  0x8b: "\u2039",
  0x8c: "\u0152",
  0x8e: "\u017d",
  0x91: "\u2018",
  0x92: "\u2019",
  0x93: "\u201c",
  0x94: "\u201d",
  0x95: "\u2022",
  0x96: "\u2013",
  0x97: "\u2014",
  0x98: "\u02dc",
  0x99: "\u2122",
  0x9a: "\u0161",
  0x9b: "\u203a",
  0x9c: "\u0153",
  0x9e: "\u017e",
  0x9f: "\u0178",
};

const BARE_LEGACY = new Set(LEGACY_ENTITY_NAMES.map((name) => name.replace(/;$/, "")));

function decodeNumericHtml(body: string): string {
  // body 形如 "#128" / "#x41" / "#128;" —— 先剥 "#"
  const stripped = body.startsWith("#") ? body.slice(1) : body;
  const hex = stripped.startsWith("x") || stripped.startsWith("X");
  const digits = (hex ? stripped.slice(1) : stripped).replace(/;$/, "").replace(/^0+/, "") || "0";
  if (digits.length > 8) return "\ufffd";
  const code = Number.parseInt(digits, hex ? 16 : 10);
  if (!Number.isFinite(code)) return "\ufffd";
  if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return "\ufffd";
  if (code >= 0x80 && code <= 0x9f) return C1_REMAP[code] ?? String.fromCodePoint(code);
  return String.fromCodePoint(code);
}

/** Python `html.unescape`：数字引用（分号可省）、完整 HTML5 名（分号可省，仅限 legacy 集） */
export function htmlUnescape(text: string): string {
  return text.replace(
    /&(#[xX][0-9A-Fa-f]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]*;?)/g,
    (whole: string, body: string) => {
      if (body[0] === "#") return decodeNumericHtml(body.replace(/;$/, ""));
      if (body.endsWith(";")) {
        const decoded = HTML5_ENTITIES[body];
        return decoded !== undefined ? decoded : whole;
      }
      // 无分号：只在 legacy 集合里做最长前缀匹配，剩余字符原样保留
      let name = body;
      while (name.length > 0) {
        if (BARE_LEGACY.has(name)) {
          return `${HTML5_ENTITIES[`${name};`]}${body.slice(name.length)}`;
        }
        name = name.slice(0, -1);
      }
      return whole;
    },
  );
}

/** CSS 转义解码后的属性文本，供保守地读取 opacity 拼写 */
export function decodedCssPropertyText(style: string): string {
  const unescaped = stripCssComments(htmlUnescape(style));
  return unescaped.replace(
    /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/g,
    (_whole: string, hex?: string, literal?: string) => {
      if (hex !== undefined) {
        const value = Number.parseInt(hex, 16);
        return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
          ? String.fromCodePoint(value)
          : "\ufffd";
      }
      return literal !== undefined && "\r\n\f".includes(literal) ? "" : literal ?? "";
    },
  );
}

// ---------------------------------------------------------------------------
// rgba 呈现属性归一化
// ---------------------------------------------------------------------------

const STYLE_BLOCK_ALL_RE = /<style\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/style\s*>/gi;
const RGBA_ATTR_RE = /(fill|stroke)="rgba\(\s*([+-]?\d+)\s*,\s*([+-]?\d+)\s*,\s*([+-]?\d+)\s*,\s*([+-]?\d*\.?\d+)\s*\)"/;
const CSS_RULE_ATOM = String.raw`(?:/\*(?:[^*]|\*(?!/))*\*/|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|/(?!\*)|[^{}"'\\/])`;
const RULE_RE = new RegExp(`(${CSS_RULE_ATOM}+)\\{(${CSS_RULE_ATOM}*)\\}`, "s");
const RULE_RE_ALL = new RegExp(`(${CSS_RULE_ATOM}+)\\{(${CSS_RULE_ATOM}*)\\}`, "gs");

function styleBlocksOf(svg: string): string[] {
  return [...svg.matchAll(STYLE_BLOCK_ALL_RE)].map((match) => match[1]);
}

function declaresProperty(styleText: string, property: string): boolean {
  return new RegExp(`(?:^|[;{])\\s*${property}\\s*:`, "i").test(styleText);
}

/** 保守判断：选择器是否可能命中这些元素之一（无法排除就返回 true） */
function cssPaintMayTargetDescendants(selector: string, elements: readonly XmlElement[]): boolean {
  for (const branch of selectorListParts(selector)) {
    if (branch.includes("\\")) return true;
    const terminal = branch.trim().split(/[\s>+~]+/).pop() ?? "";
    if (terminal === "" || !/^(?:[A-Za-z][\w-]*|\*)?(?:[.#][\w-]+)*$/.test(terminal)) return true;
    const tagMatch = /^[A-Za-z][\w-]*/.exec(terminal);
    const classes = [...terminal.matchAll(/\.([\w-]+)/g)].map((match) => match[1]);
    const ids = [...terminal.matchAll(/#([\w-]+)/g)].map((match) => match[1]);
    for (const element of elements) {
      // ET 风格标签带 {namespace} 前缀，比较时剥掉（对齐上游 rsplit("}", 1)）
      const localTag = element.tag.split("}").pop() ?? element.tag;
      if (tagMatch && localTag !== tagMatch[0]) continue;
      const elementClasses = (element.attrs.class ?? "").split(/\s+/).filter(Boolean);
      if (
        classes.every((name) => elementClasses.includes(name)) &&
        ids.every((name) => element.attrs.id === name)
      ) {
        return true;
      }
    }
  }
  return false;
}

const PAINT_PROPERTIES = ["fill", "stroke"] as const;
const OPACITY_PROPERTIES = ["fill-opacity", "stroke-opacity"] as const;

/**
 * 把 `fill="rgba(...)"` / `stroke="rgba(...)"` 的 alpha 拆进 `-opacity`，
 * `fill="transparent"` 改写为 `none`。当级联不可证安全（内联/后代/样式表
 * 可能覆写该 paint，或 CSS 声明了对应 `-opacity`）时保持原样。
 */
export function normalizeRgbaPresentationAttrs(svg: string): string {
  let elements: XmlElement[];
  try {
    elements = parseXmlElementTree(svg);
  } catch {
    return svg; // 与上游一致：交给导出终检给出公开错误
  }
  const descendantsByIndex = new Map<number, XmlElement[]>();
  elements.forEach((element, index) => {
    if (element.children.length > 0) descendantsByIndex.set(index, element.descendants);
  });

  const opacityCounts: Record<string, number> = { "fill-opacity": 0, "stroke-opacity": 0 };
  const styles: string[] = styleBlocksOf(svg);
  rewriteStartTags(svg, (match) => {
    const attrs = match[2] ?? "";
    for (const attr of attrs.matchAll(TAG_ATTR_RE)) {
      const key = attr[2];
      const value = attr[4];
      if (key !== undefined && (key === "fill-opacity" || key === "stroke-opacity")) {
        opacityCounts[key] += 1;
      } else if (key === "style" && value !== undefined) {
        styles.push(value.slice(1, -1));
      }
    }
    return match[0];
  });
  const cssOpacity = new Set<string>(
    OPACITY_PROPERTIES.filter((key) =>
      styles.some((style) => declaresProperty(decodedCssPropertyText(style), key)),
    ),
  );

  let position = 0;
  return rewriteStartTags(svg, (match) => {
    const element = elements[position];
    const descendants = descendantsByIndex.get(position) ?? [];
    position += 1;
    const name = match[1];
    const attrs = match[2] ?? "";
    const end = match[3] ?? "";

    const values: Record<string, string> = {};
    for (const attr of attrs.matchAll(TAG_ATTR_RE)) {
      if (attr[4] !== undefined) values[attr[2]] = attr[4].slice(1, -1);
    }
    const updates: Record<string, string> = {};
    const additions: string[] = [];
    for (const prop of PAINT_PROPERTIES) {
      const value = values[prop] ?? "";
      if (value === "transparent") {
        updates[prop] = "none";
        continue;
      }
      const rgba = new RegExp(`^${RGBA_ATTR_RE.source}$`).exec(`${prop}="${value}"`);
      if (!rgba) continue;
      const [, , r, g, b, alpha] = rgba;
      const opacityName = `${prop}-opacity`;
      const inlinePaint = declaresProperty(
        decodedCssPropertyText(element.attrs.style ?? ""),
        prop,
      );
      const descendantPaint = descendants.some(
        (child) =>
          prop in child.attrs ||
          declaresProperty(decodedCssPropertyText(child.attrs.style ?? ""), prop),
      );
      const stylesheetPaint = styleBlocksOf(svg).some((style) =>
        [...stripCssComments(style).matchAll(RULE_RE_ALL)].some(
          (rule) =>
            declaresProperty(decodedCssPropertyText(rule[2]), prop) &&
            cssPaintMayTargetDescendants(rule[1], [element, ...descendants]),
        ),
      );
      if (
        inlinePaint ||
        descendantPaint ||
        stylesheetPaint ||
        cssOpacity.has(opacityName) ||
        opacityCounts[opacityName] > (opacityName in values ? 1 : 0)
      ) {
        continue;
      }
      const alphaValue = Number.parseFloat(alpha);
      let opacity =
        alphaValue >= 0 && alphaValue <= 1 ? alpha : alphaValue < 0 ? "0" : "1";
      if (opacityName in values) {
        const original = values[opacityName].trim();
        const amount = Number.parseFloat(original.endsWith("%") ? original.slice(0, -1) : original) /
          (original.endsWith("%") ? 100 : 1);
        if (!Number.isFinite(amount)) continue;
        opacity = formatG(
          Math.min(1, Math.max(0, amount)) * Math.max(0, Math.min(1, alphaValue)),
        );
        updates[opacityName] = opacity;
      } else {
        additions.push(` ${opacityName}="${opacity}"`);
      }
      const channels = [r, g, b]
        .map((channel) => Math.max(0, Math.min(255, Number.parseInt(channel, 10))))
        .map((channel) => channel.toString(16).padStart(2, "0"));
      updates[prop] = `#${channels.join("")}`;
    }

    const rewritten = attrs.replace(TAG_ATTR_RE, (whole: string, space: string, key: string) =>
      key in updates ? `${space}${key}="${updates[key]}"` : whole,
    );
    return `<${name}${rewritten}${additions.join("")}${end}>`;
  });
}

// ---------------------------------------------------------------------------
// 导出门禁
// ---------------------------------------------------------------------------

/** `<style>` 块里是否含 fonts @import 以外的 CSS 规则 */
export function hasDiagramStylesheet(svg: string): boolean {
  for (const block of styleBlocksOf(svg)) {
    const stripped = stripCssComments(block.replace(/@import\b[^;]*;/gi, ""));
    if (RULE_RE.test(stripped)) return true;
  }
  return false;
}

/** 拒绝「用了 class 却没带图表 CSS」的导出——否则类填充会渲染成黑块 */
export function assertExportGate(svg: string): void {
  const regionRe =
    /(?<skip><!\[CDATA\[[\s\S]*?\]\]>|<script\b[\s\S]*?<\/script\s*>)|<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?<\/style\s*>|<[A-Za-z/?!](?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let usesClasses = false;
  for (const region of svg.matchAll(regionRe)) {
    if (region.groups?.skip !== undefined) continue;
    const token = region[0];
    const start = new RegExp(`^(?:${START_TAG_RE.source})$`).exec(token);
    if (!start) continue;
    for (const attr of (start[2] ?? "").matchAll(TAG_ATTR_RE)) {
      if (attr[2] === "class" && attr[4] !== undefined) {
        if (decodeXmlReferences(attr[4].slice(1, -1)).trim().length > 0) usesClasses = true;
      }
    }
  }
  if (usesClasses && !hasDiagramStylesheet(svg)) {
    throw new Error(
      "exported SVG uses class= but has no diagram CSS rules; class-based " +
        "fills would render as black boxes. Carry the page CSS into the SVG.",
    );
  }
}

// ---------------------------------------------------------------------------
// 总编排：HTML → standalone SVG document（Python `export_svg_document`）
// ---------------------------------------------------------------------------

function findOriginalRootId(svg: string): string {
  START_TAG_RE.lastIndex = 0;
  const opening = START_TAG_RE.exec(svg);
  if (!opening || opening.index !== 0) {
    throw new Error("cannot identify SVG root namespace");
  }
  for (const attr of (opening[2] ?? "").matchAll(TAG_ATTR_RE)) {
    if (attr[2] === "id" && attr[4] !== undefined) {
      return decodeXmlReferences(attr[4].slice(1, -1));
    }
  }
  return "";
}

export interface ExportSvgOptions {
  /** 丢弃 @font-face 与 Google Fonts @import，SVG 零网络请求 */
  systemFonts?: boolean;
  /** 收集「丢弃不支持的 CSS 块」等警告（上游写到 stderr） */
  warnings?: string[];
  /**
   * 展平 CSS：把 class 规则与 CSS 变量按浏览器级联语义就地计算为元素 inline
   * style 并删除 `<style>` 块。产物可被 librsvg（sharp PNG 光栅化）、Office
   * 旧版、图片查看器等不支持 SVG 内 CSS 的渲染器正确着色（「兼容模式」）。
   * preferDark 选择 prefers-color-scheme 条件组的基准（默认浅色）。
   */
  flattenCss?: boolean;
  preferDark?: boolean;
}

/**
 * 与上游 `export_svg_document` 同序的完整管线。
 * 与上游唯一的差异：跳过 `namespace_defs_ids`（多图共存的 ID 隔离，有意延后）——
 * 单文件导出语义完整；多图内联场景补齐后需恢复该步骤。
 */
export function exportSvgDocument(html: string, sourceFileName: string, options: ExportSvgOptions = {}): string {
  const systemFonts = options.systemFonts === true;
  const slug = slugFor(sourceFileName);
  const rootId = `${slug}-root`;

  let svg = normalizeHtmlEntities(xmlifyAttributes(extractFirstSvg(html)));
  ensureViewbox(svg);
  svg = ensureXmlns(svg);
  const originalRootId = findOriginalRootId(svg);
  svg = setRootId(svg, rootId);
  const rules = htmlCssRules(html);
  const names = keyframeNames(rules, rootId);
  const diagramCss = diagramCssRules(rules, rootId, names, originalRootId, systemFonts, options.warnings);
  svg = namespaceInlineAnimations(svg, names);
  svg = mergeStyleIntoDefs(svg, diagramCss, systemFonts);
  // 上游此处还有 namespace_defs_ids(svg, slug)；本实现有意延后（见文件头说明）
  svg = xmlSafeComments(svg);
  svg = normalizeRgbaPresentationAttrs(svg);
  // 门禁在展平之前：语义是「class 必须有承载的图表 CSS」（防黑箱）；
  // 展平后 class 依赖的规则已内联为 style，门禁前提不再成立。
  assertExportGate(svg);
  if (options.flattenCss === true) {
    svg = flattenSvgCss(svg, { preferDark: options.preferDark, warnings: options.warnings });
  }
  const document = `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`;
  try {
    assertWellFormedXml(document);
  } catch (error) {
    throw new Error(`exported SVG is not well-formed XML: ${(error as Error).message}`);
  }
  return document;
}

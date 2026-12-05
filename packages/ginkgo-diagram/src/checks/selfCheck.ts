/**
 * @ginkgolab/diagram - self_check TypeScript 移植（零运行时依赖）
 *
 * 移植来源：上游 `diagram-design` v2.6.192 `scripts/self_check.py`。
 * 上游 Python 版仅用于 parity 测试的参考实现，运行时永不调用。
 *
 * 检查族（与上游 verify() 同序，错误消息逐字节对齐）：
 *   1. 不安全元素/属性（base/embed/object/iframe、on*、srcdoc）
 *   2. 文档完整性（</html> 收尾、U+FFFD、配对容器开合平衡）
 *   3. CSS 引用（@import / 非片段 url() / image-set() / 远程引用）
 *   4. 资源引用（javascript:、data:text/html、远程引用；Google Fonts 白名单；offline 旗标）
 *   5. 可访问 SVG 契约（role=img、title 首子元素、title/desc 非空、前缀化 ID、aria-labelledby）
 *   6. viewBox 溢出（绘制点越界 + 4px 网格扩框建议）
 *   7. 文本宽度预算（0.60em sans / 0.62em mono，越出容器盒报告）
 *   8. 脚本契约（至多一个、仅 data-diagram-controls、正文与 template-motion 逐字一致）
 *   9. 动效结构（mode/count/items/steps/controls/status/降级 CSS/noscript）
 */

import { tokenizeHtml } from "./htmlParser";
import { isAlpha, isCombiningMark, isWideEastAsian } from "./unicode";
import { g as g6, g0 } from "../validators/geometry";

// ---------------------------------------------------------------------------
// 常量（与上游一一对应）
// ---------------------------------------------------------------------------

const MODES = ["loop", "none", "reveal", "step"]; // sorted(MODES) 的展示顺序
const MODE_SET = new Set(["none", "reveal", "step", "loop"]);
const ACTIONS = new Set(["play", "pause", "replay", "prev", "next"]);
const ASCII_DECIMAL_RE = /^[0-9]+$/;
const CSS_IMPORT_RE = /@import\b/i;
const CSS_URL_RE = /url\(\s*([^)]+?)\s*\)/gi;
const CSS_IMAGE_SET_RE = /(?:-webkit-)?image-set\s*\(/i;
const CSS_REMOTE_RE = /(?:https?:)?\/\//i;
const CSS_REFERENCE_ATTRS = new Set([
  "style",
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
]);
const REFERENCE_ATTRS = new Set(["src", "href", "xlink:href", "poster", "srcset", "action", "formaction"]);
const VIEWBOX_TOLERANCE = 2.0;
const SANS_ADVANCE = 0.6;
const MONO_ADVANCE = 0.62;
const WIDE_ADVANCE = 1.0;
const TEXT_FIT_PROPERTIES = ["font-size", "font-family", "text-anchor", "letter-spacing"];
const TEXT_FIT_IGNORED = new Set(["font-weight", "font-style"]);
const PAINT_PROPERTIES = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "fill-opacity",
  "stroke-opacity",
  "opacity",
]);
const TEXT_LAYOUT_PROPERTIES = ["direction", "unicode-bidi", "writing-mode", "white-space", "xml:space"];
const TEXT_LAYOUT_SET = new Set(TEXT_LAYOUT_PROPERTIES);
const TEXT_FIT_TOLERANCE_EM = 0.3;
const SVG_NUMBER = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";
const SVG_PLAIN_NUMBER_RE = new RegExp(`^\\s*${SVG_NUMBER}\\s*$`);
const TRANSLATE_RE = new RegExp(`^\\s*translate\\(\\s*(${SVG_NUMBER})(?:[\\s,]+(${SVG_NUMBER}))?\\s*\\)\\s*$`);
const REPLACEMENT_CHAR = "\ufffd";
const PAIRED_CONTAINER_TAGS = [
  "title",
  "desc",
  "div",
  "section",
  "main",
  "article",
  "header",
  "footer",
  "figure",
  "figcaption",
  "svg",
  "g",
  "defs",
  "pattern",
  "marker",
  "style",
  "script",
  "span",
  "text",
  "tspan",
];
const UNPAINTED_TAGS = new Set([
  "defs",
  "symbol",
  "marker",
  "pattern",
  "clippath",
  "mask",
  "foreignobject",
  "svg",
]);
const UNSTATIC_CSS_PROPERTIES = new Set([
  "transform",
  "translate",
  "rotate",
  "scale",
  "display",
  "visibility",
  "x",
  "y",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
]);
const UNSTATIC_CSS_PREFIXES = ["animation", "offset", "clip", "mask"];
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const CSS_KEYFRAMES_RE = /@(?:-[a-z]+-)?keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gi;
const CSS_RULE_RE = /([^{}]+)\{([^{}]*)\}/g;
const CSS_STRING_RE = /"[^"]*"|'[^']*'/g;
const CSS_PARENS_RE = /\([^()]*\)/g;
const CSS_COMBINATOR_SPLIT = /\s*[>+~]\s*|\s+/;
const CSS_TAG_RE = /^[a-zA-Z][\w-]*/;
const GEOMETRY_ATTRS: Record<string, readonly string[]> = {
  rect: ["x", "y", "width", "height"],
  line: ["x1", "y1", "x2", "y2"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  polygon: ["points"],
  polyline: ["points"],
  text: ["x", "y"],
};

type AttrData = Record<string, string>;

interface Subject {
  tag: string;
  classes: Set<string>;
  ids: Set<string>;
  attributeNames: Set<string>;
}

interface ScriptInfo {
  attrs: AttrData;
  attrNames: string[];
  body: string[];
  closed: boolean;
}

interface TitleDescInfo {
  attrs: AttrData;
  text: string;
}

interface SvgInfo {
  attrs: AttrData;
  first: string | null;
  title: TitleDescInfo;
  desc: TitleDescInfo;
}

interface DiagramResult {
  roots: AttrData[];
  items: AttrData[];
  actions: Set<string>;
  controls: number;
  statuses: AttrData[];
  statusesInControls: number;
  scripts: ScriptInfo[];
  styles: string[];
  cssAttributes: string[];
  svgs: SvgInfo[];
  ids: Map<string, number>;
  unsafe: string[];
  references: [string, string, string][];
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function attrsToDataFirstWins(attrs: [string, string | null][]): AttrData {
  const data: AttrData = {};
  for (const [key, value] of attrs) {
    const name = key.toLowerCase();
    if (!(name in data)) data[name] = value ?? "";
  }
  return data;
}

function attrsToDataLastWins(attrs: [string, string | null][]): AttrData {
  const data: AttrData = {};
  for (const [key, value] of attrs) data[key.toLowerCase()] = value ?? "";
  return data;
}

/** Python str.split()：按空白段切分、丢弃空串 */
function splitWhitespace(text: string): string[] {
  return text.split(/\s+/).filter((part) => part.length > 0);
}

/** Python f"{v:g}"（6 位有效数字）与 f"{v:.0f}"，来自 geometry 移植层 */
const fmtG = g6;
const fmt0 = g0;

/** Python repr() 的图表标签等价实现 */
function pyRepr(text: string): string {
  const hasSingle = text.includes("'");
  const hasDouble = text.includes('"');
  const quote = hasSingle && !hasDouble ? '"' : "'";
  let body = text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  body = quote === "'" ? body.replace(/'/g, "\\'") : body.replace(/"/g, '\\"');
  return `${quote}${body}${quote}`;
}

function sortedSet(values: Iterable<string>): string[] {
  return [...values].sort();
}

/** Python dict 的 repr（用于 crowded 步骤计数） */
function pyDictRepr(entries: [number, number][]): string {
  return `{${entries.map(([key, value]) => `${key}: ${value}`).join(", ")}}`;
}

/** Python list 的 repr（整数） */
function pyListRepr(values: number[]): string {
  return `[${values.join(", ")}]`;
}

// ---------------------------------------------------------------------------
// DiagramParser（事件驱动的等价实现）
// ---------------------------------------------------------------------------

export function runDiagramParser(source: string): DiagramResult {
  const result: DiagramResult = {
    roots: [],
    items: [],
    actions: new Set(),
    controls: 0,
    statuses: [],
    statusesInControls: 0,
    scripts: [],
    styles: [],
    cssAttributes: [],
    svgs: [],
    ids: new Map(),
    unsafe: [],
    references: [],
  };
  let svgDepth = 0;
  let currentSvg: SvgInfo | null = null;
  let capture: "title" | "desc" | null = null;
  let currentScript: ScriptInfo | null = null;
  let inStyle = false;
  const elementStack: string[] = [];
  let motionRootDepth: number | null = null;
  let controlsDepth: number | null = null;

  tokenizeHtml(source, {
    onStartTag(tag, attrs, selfClosing) {
      const name = tag.toLowerCase();
      const data = attrsToDataFirstWins(attrs);
      if (data.id) result.ids.set(data.id, (result.ids.get(data.id) ?? 0) + 1);
      if (name === "base" || name === "embed" || name === "object" || name === "iframe") {
        result.unsafe.push(`<${name}> is not allowed in a diagram file`);
      }
      for (const [key, value] of attrs) {
        const attrKey = key.toLowerCase();
        const attrValue = value ?? "";
        if (attrKey.startsWith("on")) {
          result.unsafe.push(`executable attribute ${attrKey} on <${name}>`);
        }
        if (attrKey === "srcdoc") {
          result.unsafe.push(`srcdoc attribute on <${name}>`);
        }
        if (REFERENCE_ATTRS.has(attrKey)) {
          result.references.push([name, data.rel ?? "", attrValue]);
        }
        if (CSS_REFERENCE_ATTRS.has(attrKey)) {
          result.cssAttributes.push(attrValue);
        }
      }
      if ("data-motion-root" in data) {
        result.roots.push(data);
        if (motionRootDepth === null) motionRootDepth = elementStack.length;
      }
      if (motionRootDepth !== null) {
        if ("data-motion-item" in data) result.items.push(data);
        if ("data-motion-action" in data) result.actions.add(data["data-motion-action"]);
        if ("data-motion-controls" in data) {
          result.controls += 1;
          if (controlsDepth === null) controlsDepth = elementStack.length;
        }
        if ("data-motion-status" in data) {
          result.statuses.push(data);
          if (controlsDepth !== null) result.statusesInControls += 1;
        }
      }
      if (name === "script") {
        currentScript = {
          attrs: data,
          attrNames: attrs.map(([key]) => key.toLowerCase()),
          body: [],
          closed: false,
        };
        result.scripts.push(currentScript);
      }
      if (name === "style") inStyle = true;
      elementStack.push(name);
      if (name === "svg" && svgDepth === 0) {
        svgDepth = 1;
        currentSvg = {
          attrs: data,
          first: null,
          title: { attrs: {}, text: "" },
          desc: { attrs: {}, text: "" },
        };
        result.svgs.push(currentSvg);
        if (selfClosing) {
          handleEnd(name);
        }
        return;
      }
      if (svgDepth) {
        svgDepth += 1;
        if (svgDepth === 2 && currentSvg && currentSvg.first === null) currentSvg.first = name;
        if (svgDepth === 2 && (name === "title" || name === "desc") && currentSvg) {
          currentSvg[name] = { attrs: data, text: "" };
          capture = name;
        }
      }
      if (selfClosing) handleEnd(name);
    },
    onEndTag(tag) {
      handleEnd(tag.toLowerCase());
    },
    onData(text, cdata) {
      void cdata;
      if (currentScript !== null) currentScript.body.push(text);
      if (inStyle) result.styles.push(text);
      if (capture !== null && currentSvg !== null) {
        currentSvg[capture].text += text;
      }
    },
  });

  function handleEnd(name: string): void {
    if (name === "script" && currentScript !== null) {
      currentScript.closed = true;
      currentScript = null;
    }
    if (name === "style") inStyle = false;
    if (svgDepth) {
      if (name === "title" || name === "desc") capture = null;
      svgDepth -= 1;
      if (svgDepth === 0) currentSvg = null;
    }
    for (let index = elementStack.length - 1; index >= 0; index -= 1) {
      if (elementStack[index] === name) {
        elementStack.length = index;
        break;
      }
    }
    if (motionRootDepth !== null && elementStack.length <= motionRootDepth) {
      motionRootDepth = null;
    }
    if (controlsDepth !== null && elementStack.length <= controlsDepth) {
      controlsDepth = null;
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// BalanceParser
// ---------------------------------------------------------------------------

const RCDATA_ELEMENTS = new Set(["title", "textarea"]);

interface BalanceResult {
  opens: Map<string, number>;
  closes: Map<string, number>;
  rcdata: string;
}

function runBalanceParser(source: string): BalanceResult {
  const result: BalanceResult = { opens: new Map(), closes: new Map(), rcdata: "" };
  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };
  tokenizeHtml(source, {
    onStartTag(tag, _attrs, selfClosing) {
      if (result.rcdata) return;
      const name = tag.toLowerCase();
      bump(result.opens, name);
      if (RCDATA_ELEMENTS.has(name)) result.rcdata = name;
      // Python 默认 handle_startendtag 会连发 start + end，自闭合因此自平衡
      if (selfClosing) bump(result.closes, name);
    },
    onEndTag(tag) {
      const name = tag.toLowerCase();
      if (result.rcdata) {
        if (name === result.rcdata) {
          result.rcdata = "";
          bump(result.closes, name);
        }
        return;
      }
      bump(result.closes, name);
    },
    onData() {},
  });
  return result;
}

// ---------------------------------------------------------------------------
// CSS 选择器主体（unstatic / text / paint 共用）
// ---------------------------------------------------------------------------

function declaresUnstaticCss(declarations: string): boolean {
  for (const declaration of declarations.split(";")) {
    const name = declaration.split(":", 1)[0].trim().toLowerCase();
    if (
      UNSTATIC_CSS_PROPERTIES.has(name) ||
      UNSTATIC_CSS_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      return true;
    }
  }
  return false;
}

function selectorSubjects(selector: string): Subject[] {
  const subjects: Subject[] = [];
  const stripped = selector.replace(CSS_STRING_RE, "").replace(CSS_PARENS_RE, "");
  for (const alternative of stripped.split(",")) {
    const parts = alternative.trim().split(CSS_COMBINATOR_SPLIT).filter((part) => part.length > 0);
    if (parts.length === 0) continue;
    const compound = parts[parts.length - 1].split("::", 1)[0];
    const tagMatch = CSS_TAG_RE.exec(compound);
    const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((match) => match[1]);
    const ids = [...compound.matchAll(/#([\w-]+)/g)].map((match) => match[1]);
    const attributeNames = [...compound.matchAll(/\[\s*([\w:-]+)/g)].map((match) => match[1]);
    subjects.push({
      tag: tagMatch ? tagMatch[0].toLowerCase() : "",
      classes: new Set(classes),
      ids: new Set(ids),
      attributeNames: new Set(attributeNames.map((name) => name.toLowerCase())),
    });
  }
  return subjects;
}

function styleSheetOf(source: string): string {
  const blocks = [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((match) => match[1]);
  return blocks.join("\n").replace(CSS_COMMENT_RE, "").replace(CSS_KEYFRAMES_RE, "");
}

function unstaticCssSubjects(sheet: string): Subject[] {
  const subjects: Subject[] = [];
  for (const match of sheet.matchAll(CSS_RULE_RE)) {
    if (declaresUnstaticCss(match[2])) subjects.push(...selectorSubjects(match[1]));
  }
  return subjects;
}

function declaringCssSubjects(sheet: string, declares: (name: string) => boolean): Subject[] {
  const subjects: Subject[] = [];
  for (const match of sheet.matchAll(CSS_RULE_RE)) {
    const names = match[2].split(";").map((part) => part.split(":", 1)[0].trim().toLowerCase());
    if (names.some((name) => declares(name))) subjects.push(...selectorSubjects(match[1]));
  }
  return subjects;
}

function matchesSubject(tag: string, attrs: AttrData, subject: Subject): boolean {
  if (subject.tag !== "" && subject.tag !== "*" && subject.tag !== tag) return false;
  const elementClasses = new Set(splitWhitespace(attrs.class ?? ""));
  for (const name of subject.classes) if (!elementClasses.has(name)) return false;
  const elementIds = new Set([attrs.id ?? ""]);
  for (const name of subject.ids) if (!elementIds.has(name)) return false;
  for (const name of subject.attributeNames) if (!(name in attrs)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 几何与文本预算
// ---------------------------------------------------------------------------

interface PaintedPoint {
  x: number;
  y: number;
}

function svgLength(attrs: AttrData, name: string, fallback: number | null = null): number | null {
  const value = attrs[name];
  if (value === undefined) return fallback;
  return SVG_PLAIN_NUMBER_RE.test(value) ? Number.parseFloat(value) : null;
}

function paintedPoints(tag: string, attrs: AttrData): PaintedPoint[] {
  if (tag === "rect") {
    const x = svgLength(attrs, "x", 0);
    const y = svgLength(attrs, "y", 0);
    const width = svgLength(attrs, "width");
    const height = svgLength(attrs, "height");
    if (x === null || y === null || width === null || height === null) return [];
    if (width <= 0 || height <= 0) return [];
    return [
      { x, y },
      { x: x + width, y: y + height },
    ];
  }
  if (tag === "line") {
    const points: PaintedPoint[] = [];
    for (const [xName, yName] of [
      ["x1", "y1"],
      ["x2", "y2"],
    ]) {
      const x = svgLength(attrs, xName, 0);
      const y = svgLength(attrs, yName, 0);
      if (x !== null && y !== null) points.push({ x, y });
    }
    return points;
  }
  if (tag === "circle" || tag === "ellipse") {
    const cx = svgLength(attrs, "cx", 0);
    const cy = svgLength(attrs, "cy", 0);
    const rx = svgLength(attrs, tag === "circle" ? "r" : "rx");
    const ry = svgLength(attrs, tag === "circle" ? "r" : "ry");
    if (cx === null || cy === null || rx === null || ry === null) return [];
    if (rx <= 0 || ry <= 0) return [];
    return [
      { x: cx - rx, y: cy - ry },
      { x: cx + rx, y: cy + ry },
    ];
  }
  if (tag === "polygon" || tag === "polyline") {
    const numbers = [...(attrs.points ?? "").matchAll(new RegExp(SVG_NUMBER, "g"))].map((match) =>
      Number.parseFloat(match[0]),
    );
    const points: PaintedPoint[] = [];
    for (let index = 0; index + 1 < numbers.length; index += 2) {
      points.push({ x: numbers[index], y: numbers[index + 1] });
    }
    return points;
  }
  if (tag === "text") {
    const x = svgLength(attrs, "x");
    const y = svgLength(attrs, "y");
    return x === null || y === null ? [] : [{ x, y }];
  }
  return [];
}

function childOffset(
  tag: string,
  attrs: AttrData,
  parent: [number, number] | null,
  cssSubjects: readonly Subject[],
): [number, number] | null {
  if (parent === null || UNPAINTED_TAGS.has(tag)) return null;
  if (declaresUnstaticCss(attrs.style ?? "")) return null;
  if ((attrs.display ?? "").trim().toLowerCase() === "none") return null;
  const visibility = (attrs.visibility ?? "").trim().toLowerCase();
  if (visibility === "hidden" || visibility === "collapse") return null;
  if ((attrs["clip-path"] ?? "none").trim().toLowerCase() !== "none") return null;
  if ((attrs.mask ?? "none").trim().toLowerCase() !== "none") return null;
  if (cssSubjects.some((subject) => matchesSubject(tag, attrs, subject))) return null;
  const transform = attrs.transform;
  if (transform === undefined) return parent;
  const match = TRANSLATE_RE.exec(transform);
  if (!match) return null;
  return [parent[0] + Number.parseFloat(match[1]), parent[1] + Number.parseFloat(match[2] ?? "0")];
}

function gridUp(value: number): number {
  return Math.ceil(value / 4) * 4;
}

// ---------------------------------------------------------------------------
// 检查 1：文档完整性
// ---------------------------------------------------------------------------

function endsWithShellClose(source: string): boolean {
  let tail = source.replace(/\s+$/, "");
  for (;;) {
    const start = tail.lastIndexOf("<!--");
    if (start < 0) break;
    const end = tail.indexOf("-->", start + 4);
    if (end < 0 || tail.slice(end + 3).trim().length > 0) break;
    tail = tail.slice(0, start).replace(/\s+$/, "");
  }
  return /<\/html\s*>$/i.test(tail);
}

export function checkDocumentCompleteness(source: string, errors: string[]): void {
  if (!endsWithShellClose(source)) {
    errors.push("document does not end with </html>; the file looks truncated");
  }
  const replacements = source.split(REPLACEMENT_CHAR).length - 1;
  if (replacements > 0) {
    const line = source.slice(0, source.indexOf(REPLACEMENT_CHAR)).split("\n").length;
    errors.push(
      `contains ${replacements} U+FFFD replacement character(s), first on line ${line}:` +
        " the file has mojibake or a truncated multi-byte character",
    );
  }
  const balance = runBalanceParser(source);
  if (balance.rcdata) {
    errors.push(
      `<${balance.rcdata}> is never closed; the rest of the document reads as its text`,
    );
    return;
  }
  for (const tag of PAIRED_CONTAINER_TAGS) {
    const opens = balance.opens.get(tag) ?? 0;
    const closes = balance.closes.get(tag) ?? 0;
    if (opens !== closes) {
      errors.push(
        `<${tag}> opens ${opens} time(s) and closes ${closes} time(s);` +
          " the document is not balanced",
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 检查 2：CSS 引用与资源引用
// ---------------------------------------------------------------------------

const CSS_ESCAPE_RE = /\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|(.))/gs;

export function normalizeCssEscapes(cssSource: string): string {
  const normalizedLineEnds = cssSource.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\f/g, "\n");
  return normalizedLineEnds.replace(CSS_ESCAPE_RE, (_whole, hex?: string, literal?: string) => {
    if (hex === undefined) {
      return literal === "\n" ? "" : literal ?? "";
    }
    const codepoint = Number.parseInt(hex, 16);
    if (codepoint === 0 || codepoint > 0x10ffff) return "\ufffd";
    return String.fromCodePoint(codepoint);
  });
}

export function checkCssReferences(diagram: DiagramResult, errors: string[]): void {
  const source = normalizeCssEscapes([...diagram.styles, ...diagram.cssAttributes].join("\n"));
  let foundLoader = false;
  if (CSS_IMPORT_RE.test(source)) {
    errors.push("CSS @import is not allowed");
    foundLoader = true;
  }
  for (const match of source.matchAll(CSS_URL_RE)) {
    const value = match[1].trim().replace(/^['"]|['"]$/g, "").trim();
    if (!value.startsWith("#")) {
      errors.push("non-fragment CSS url() is not allowed");
      foundLoader = true;
    }
  }
  if (CSS_IMAGE_SET_RE.test(source)) {
    errors.push("CSS image-set() is not allowed");
    foundLoader = true;
  }
  if (CSS_REMOTE_RE.test(source) && !foundLoader) {
    errors.push("remote reference in CSS is not allowed");
  }
}

function isApprovedGoogleFontsStylesheet(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.toLowerCase() === "fonts.googleapis.com" &&
    parsed.port === "" &&
    parsed.pathname === "/css2" &&
    parsed.hash === ""
  );
}

export function referenceError(tag: string, rel: string, value: string): string | null {
  const stripped = value.trim();
  const lowered = stripped.toLowerCase();
  if (!stripped || stripped.startsWith("#")) return null;
  if (lowered.startsWith("javascript:") || lowered.startsWith("data:text/html")) {
    return `executable URL on <${tag}>: ${stripped.slice(0, 80)}`;
  }
  const firstSegment = stripped.split("/", 1)[0];
  const remote =
    lowered.startsWith("http://") ||
    lowered.startsWith("https://") ||
    lowered.startsWith("//") ||
    (firstSegment.includes(":") && !lowered.startsWith("data:"));
  if (!remote) {
    if (lowered.startsWith("data:") && !lowered.startsWith("data:image/")) {
      return `non-image data URL on <${tag}>: ${stripped.slice(0, 80)}`;
    }
    return null;
  }
  if (tag === "link" && splitWhitespace(rel.toLowerCase()).includes("stylesheet")) {
    if (isApprovedGoogleFontsStylesheet(stripped)) return null;
    return `remote stylesheet is not the approved Google Fonts /css2 URL: ${stripped.slice(0, 80)}`;
  }
  return `remote reference on <${tag}>: ${stripped.slice(0, 80)}`;
}

// ---------------------------------------------------------------------------
// 检查 3：可访问 SVG 契约
// ---------------------------------------------------------------------------

export function checkSvgs(diagram: DiagramResult, errors: string[]): void {
  const checkable = diagram.svgs.filter(
    (svg) => (svg.attrs["aria-hidden"] ?? "").toLowerCase() !== "true",
  );
  if (checkable.length === 0) {
    errors.push("diagram file needs at least one accessible (non-aria-hidden) SVG");
  }
  for (let index = 0; index < checkable.length; index += 1) {
    const number = index + 1;
    const svg = checkable[index];
    if (svg.attrs.role !== "img") errors.push(`svg ${number} needs role=img`);
    const labelled = splitWhitespace(svg.attrs["aria-labelledby"] ?? "");
    const title = svg.title;
    const desc = svg.desc;
    if (svg.first !== "title") {
      errors.push(`svg ${number} title must be its first child`);
    }
    if (!title.text.trim() || !desc.text.trim()) {
      errors.push(`svg ${number} needs non-empty title and desc`);
    }
    const titleId = title.attrs.id ?? "";
    const descId = desc.attrs.id ?? "";
    if (titleId === "" || titleId === "title" || descId === "" || descId === "desc") {
      errors.push(`svg ${number} title/desc IDs must be diagram-prefixed, never bare`);
    }
    const seen: string[] = [];
    for (const namingId of [titleId, descId]) {
      if (!seen.includes(namingId)) seen.push(namingId);
    }
    for (const namingId of seen) {
      if ((diagram.ids.get(namingId) ?? 0) > 1) {
        errors.push(`duplicate accessible SVG naming ID ${pyRepr(namingId)}`);
      }
    }
    if (
      labelled.length !== 2 ||
      labelled[0] !== titleId ||
      labelled[1] !== descId
    ) {
      errors.push(`svg ${number} aria-labelledby must name title then desc`);
    }
  }
}

// ---------------------------------------------------------------------------
// 检查 4：viewBox 溢出
// ---------------------------------------------------------------------------

interface SvgExtent {
  attrs: AttrData;
  points: { x: number; y: number; label: string }[];
}

function runViewBoxParser(source: string, sheet: string = styleSheetOf(source)): SvgExtent[] {
  const cssSubjects = unstaticCssSubjects(sheet);
  const svgs: SvgExtent[] = [];
  const frames: [string, [number, number] | null][] = [];
  tokenizeHtml(source, {
    onStartTag(tag, attrs, selfClosing) {
      const name = tag.toLowerCase();
      const data = attrsToDataLastWins(attrs);
      if (frames.length === 0) {
        if (name === "svg") {
          svgs.push({ attrs: data, points: [] });
          frames.push([name, [0, 0]]);
        }
        if (selfClosing) closeTag(name);
        return;
      }
      const offset = childOffset(name, data, frames[frames.length - 1][1], cssSubjects);
      frames.push([name, offset]);
      if (offset === null) {
        if (selfClosing) closeTag(name);
        return;
      }
      const geometry = GEOMETRY_ATTRS[name] ?? [];
      const label =
        [`<${name}`, ...geometry.filter((attrName) => attrName in data).map((attrName) => `${attrName}="${data[attrName]}"`)].join(" ") +
        ">";
      for (const point of paintedPoints(name, data)) {
        svgs[svgs.length - 1].points.push({
          x: point.x + offset[0],
          y: point.y + offset[1],
          label,
        });
      }
      if (selfClosing) closeTag(name);
    },
    onEndTag(tag) {
      closeTag(tag.toLowerCase());
    },
    onData() {},
  });

  function closeTag(name: string): void {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      if (frames[index][0] === name) {
        frames.length = index;
        return;
      }
    }
  }

  return svgs;
}

export function checkViewbox(source: string, errors: string[], sheet?: string): void {
  const svgs = runViewBoxParser(source, sheet ?? styleSheetOf(source)).filter(
    (svg) => (svg.attrs["aria-hidden"] ?? "").toLowerCase() !== "true",
  );
  for (let index = 0; index < svgs.length; index += 1) {
    const number = index + 1;
    const svg = svgs[index];
    const box = [...(svg.attrs.viewbox ?? "").matchAll(new RegExp(SVG_NUMBER, "g"))].map((match) =>
      Number.parseFloat(match[0]),
    );
    if (box.length !== 4 || box[2] <= 0 || box[3] <= 0) continue;
    const [left, top, width, height] = box;
    const numbers = [left, top, width, height];
    const worst = new Map<string, { overshoot: number; label: string }>();
    for (const { x, y, label } of svg.points) {
      const sides: [string, number][] = [
        ["left", left - x],
        ["top", top - y],
        ["right", x - (left + width)],
        ["bottom", y - (top + height)],
      ];
      for (const [side, overshoot] of sides) {
        const current = worst.get(side);
        if (overshoot > VIEWBOX_TOLERANCE && (current === undefined || overshoot > current.overshoot)) {
          worst.set(side, { overshoot, label });
        }
      }
    }
    const bigger = [...numbers];
    for (const [side, { overshoot }] of worst) {
      const grow = gridUp(overshoot);
      bigger[side === "left" || side === "right" ? 2 : 3] += grow;
      if (side === "left" || side === "top") {
        bigger[side === "left" ? 0 : 1] -= grow;
      }
    }
    const awayMap: Record<string, string> = { left: "right", right: "left", top: "down", bottom: "up" };
    for (const [side, { overshoot, label }] of worst) {
      const grow = gridUp(overshoot);
      errors.push(
        `svg ${number}: ${label} paints ${fmtG(overshoot)}px past the viewBox ${side} edge ` +
          `and is clipped; grow the viewBox to "${bigger.map((value) => fmtG(value)).join(" ")}" ` +
          `or move it ${fmtG(grow)}px ${awayMap[side]}`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 检查 5：文本宽度预算
// ---------------------------------------------------------------------------

function restylesTextWidth(name: string): boolean {
  if (TEXT_FIT_IGNORED.has(name)) return false;
  return (
    name.startsWith("font") ||
    name.startsWith("letter-spacing") ||
    name.startsWith("word-spacing") ||
    name === "text-anchor" ||
    TEXT_LAYOUT_SET.has(name)
  );
}

function zeroAlpha(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "none" || normalized === "transparent") return true;
  const number = new RegExp(`^(${SVG_NUMBER})(%?)$`).exec(normalized);
  if (number) return Number.parseFloat(number[1]) <= 0;
  if (/^#[0-9a-f]{4}$/.test(normalized) || /^#[0-9a-f]{8}$/.test(normalized)) {
    const alphaIndex = normalized.length === 5 ? 4 : 7;
    return Number.parseInt(normalized[alphaIndex], 16) === 0;
  }
  const fn = /^(?:rgba?|hsla?)\((.*)\)$/.exec(normalized);
  if (fn) {
    const parts = fn[1].trim().split(/[\s,/]+/).filter((part) => part.length > 0);
    return parts.length === 4 ? zeroAlpha(parts[3]) : false;
  }
  return normalized.startsWith("#") || isAlpha(normalized) ? false : null;
}

function textAdvance(text: string, mono: boolean): number {
  const narrow = mono ? MONO_ADVANCE : SANS_ADVANCE;
  let advance = 0;
  for (const char of text) {
    if (isCombiningMark(char)) continue;
    advance += isWideEastAsian(char) ? WIDE_ADVANCE : narrow;
  }
  return advance;
}

function fontSizePx(style: Record<string, string>): number | null {
  const match = new RegExp(`^\\s*(${SVG_NUMBER})\\s*(?:px)?\\s*$`).exec(style["font-size"] ?? "");
  return match ? Number.parseFloat(match[1]) : null;
}

function textRunWidth(text: string, style: Record<string, string>): number | null {
  const size = fontSizePx(style);
  if (size === null) return null;
  const spacing = (style["letter-spacing"] ?? "normal").trim().toLowerCase();
  const spacingMatch = new RegExp(`^(${SVG_NUMBER})\\s*(em|px)?$`).exec(spacing);
  let tracking: number;
  if (spacing === "normal") {
    tracking = 0;
  } else if (!spacingMatch) {
    return null;
  } else {
    tracking = Number.parseFloat(spacingMatch[1]) * (spacingMatch[2] === "em" ? size : 1);
  }
  let glyphs = 0;
  for (const char of text) {
    if (!isCombiningMark(char)) glyphs += 1;
  }
  const mono = (style["font-family"] ?? "").toLowerCase().includes("mono");
  return textAdvance(text, mono) * size + tracking * glyphs;
}

function inlinePaintValues(attrs: AttrData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of PAINT_PROPERTIES) {
    if (name in attrs) values[name] = attrs[name].trim().toLowerCase();
  }
  for (const declaration of (attrs.style ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    if (PAINT_PROPERTIES.has(name)) {
      values[name] = declaration.slice(colon + 1).trim().toLowerCase();
    }
  }
  return values;
}

function inlineTextStyle(attrs: AttrData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of TEXT_FIT_PROPERTIES) {
    if (name in attrs) values[name] = attrs[name];
  }
  for (const name of TEXT_LAYOUT_PROPERTIES) {
    if (name in attrs) values[name] = "";
  }
  for (const declaration of (attrs.style ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    if (restylesTextWidth(name)) {
      values[name] = TEXT_FIT_PROPERTIES.includes(name) ? declaration.slice(colon + 1).trim() : "";
    }
  }
  return values;
}

interface TextLine {
  x: number;
  y: number;
  anchor: string;
  runs: [string, Record<string, string>][];
  rectsCount: number;
}

type Frame = [string, [number, number] | null, Record<string, string> | null, Record<string, string> | null];

interface TextFitSvg {
  attrs: AttrData;
  rects: [number, number, number, number, string | null, boolean][];
  lines: TextLine[];
  papers: Set<string | null>;
}

function runTextFitParser(source: string, sheet: string = styleSheetOf(source)): TextFitSvg[] {
  const cssSubjects = unstaticCssSubjects(sheet);
  const textSubjects = declaringCssSubjects(sheet, restylesTextWidth);
  const paintSubjects = declaringCssSubjects(sheet, (name) => PAINT_PROPERTIES.has(name));
  const svgs: TextFitSvg[] = [];
  const frames: Frame[] = [];
  let text: { static: boolean; lines: TextLine[] } | null = null;

  tokenizeHtml(source, {
    onStartTag(tag, attrs, selfClosing) {
      const name = tag.toLowerCase();
      const data = attrsToDataLastWins(attrs);
      if (frames.length === 0) {
        if (name === "svg") {
          svgs.push({ attrs: data, rects: [], lines: [], papers: new Set() });
          const [style, paint] = inherit(name, data, {}, {}, textSubjects, paintSubjects);
          frames.push([name, [0, 0], style, paint]);
        }
        if (selfClosing) endTag(name);
        return;
      }
      const parent = frames[frames.length - 1];
      const offset = childOffset(name, data, parent[1], cssSubjects);
      const [style, paint] = inherit(name, data, parent[2], parent[3], textSubjects, paintSubjects);
      frames.push([name, offset, style, paint]);
      const svg = svgs[svgs.length - 1];
      if (offset === null) {
        if ((name === "text" || name === "tspan") && text !== null) text.static = false;
        if (selfClosing) endTag(name);
        return;
      }
      if (name === "rect" && text === null) {
        let fill: string | null = null;
        let stroked = false;
        if (paint !== null) {
          fill = paint.fill ?? "black";
          const stroke = paint.stroke ?? "none";
          stroked = stroke !== "none" && stroke !== "transparent" && paint["stroke-width"] !== "0";
          const faded = [
            zeroAlpha(paint.opacity ?? "1"),
            zeroAlpha(fill),
            zeroAlpha(paint["fill-opacity"] ?? "1"),
            zeroAlpha(stroke),
            zeroAlpha(paint["stroke-opacity"] ?? "1"),
          ];
          if (faded.includes(null)) {
            fill = null;
            stroked = false;
          } else {
            const flags = faded as boolean[];
            if (flags[0] || flags[1] || flags[2]) fill = "none";
            stroked = stroked && !(flags[0] || flags[3] || flags[4]);
          }
          if ((data.width ?? "").trim() === "100%") {
            svg.papers.add(fill);
          }
        }
        const points = paintedPoints(name, data);
        if (points.length > 0 && (fill !== "none" && fill !== "transparent" || stroked)) {
          const [{ x: x0, y: y0 }, { x: x1, y: y1 }] = points;
          svg.rects.push([
            x0 + offset[0],
            y0 + offset[1],
            x1 + offset[0],
            y1 + offset[1],
            fill,
            stroked,
          ]);
        }
      } else if (name === "text" && text === null) {
        const x = svgLength(data, "x");
        const y = svgLength(data, "y");
        const shifted = ["dx", "dy", "rotate", "textlength"].some((attrName) => attrName in data);
        text = { static: x !== null && y !== null && !shifted, lines: [] };
        if (x !== null && y !== null) startLine(x + offset[0], y + offset[1], style);
      } else if (name === "tspan" && text !== null) {
        if (["dx", "rotate", "textlength"].some((attrName) => attrName in data)) {
          text.static = false;
        }
        const x = svgLength(data, "x");
        if ("x" in data) {
          if (x === null) {
            text.static = false;
            if (selfClosing) endTag(name);
            return;
          }
          const dy = svgLength(data, "dy", 0);
          const y = svgLength(data, "y");
          const previousY = text.lines.length > 0 ? text.lines[text.lines.length - 1].y : 0;
          const lineY = y !== null ? y + offset[1] : previousY + (dy ?? 0);
          startLine(x + offset[0], lineY, style);
        } else if ("y" in data || "dy" in data) {
          text.static = false;
        }
      }
      if (selfClosing) endTag(name);
    },
    onEndTag(tag) {
      endTag(tag.toLowerCase());
    },
    onData(data) {
      if (text === null || frames.length === 0) return;
      if (text.lines.length === 0) return;
      const style = frames[frames.length - 1][2];
      if (style === null) {
        text.static = false;
        return;
      }
      text.lines[text.lines.length - 1].runs.push([data, style]);
    },
  });

  function startLine(x: number, y: number, style: Record<string, string> | null): void {
    if (text === null) return;
    const anchor = ((style ?? {})["text-anchor"] ?? "start").trim().toLowerCase();
    text.lines.push({ x, y, anchor, runs: [], rectsCount: svgs[svgs.length - 1].rects.length });
  }

  function endTag(name: string): void {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      if (frames[index][0] === name) {
        frames.length = index;
        break;
      }
    }
    if (name === "text" && text !== null) {
      if (text.static && svgs.length > 0) {
        svgs[svgs.length - 1].lines.push(...text.lines);
      }
      text = null;
    }
  }

  return svgs;
}

function inherit(
  tag: string,
  data: AttrData,
  parentStyle: Record<string, string> | null,
  parentPaint: Record<string, string> | null,
  textSubjects: readonly Subject[],
  paintSubjects: readonly Subject[],
): [Record<string, string> | null, Record<string, string> | null] {
  let style: Record<string, string> | null = null;
  if (parentStyle !== null && !textSubjects.some((subject) => matchesSubject(tag, data, subject))) {
    const own = inlineTextStyle(data);
    style = Object.values(own).includes("") ? null : { ...parentStyle, ...own };
  }
  let paint: Record<string, string> | null = null;
  if (parentPaint !== null && !paintSubjects.some((subject) => matchesSubject(tag, data, subject))) {
    const own = inlinePaintValues(data);
    const hidden = parentPaint.opacity === "0" || zeroAlpha(own.opacity ?? "1");
    paint = { ...parentPaint, ...own, opacity: hidden === true ? "0" : "1" };
    if (hidden === null) paint = null;
  }
  return [style, paint];
}

function rectArea(rect: readonly [number, number, number, number, string | null, boolean]): number {
  return (rect[2] - rect[0]) * (rect[3] - rect[1]);
}

export function checkTextFit(source: string, errors: string[], sheet?: string): void {
  const svgs = runTextFitParser(source, sheet ?? styleSheetOf(source));
  const checkable = svgs.filter(
    (svg) => (svg.attrs["aria-hidden"] ?? "").toLowerCase() !== "true",
  );
  for (let index = 0; index < checkable.length; index += 1) {
    const number = index + 1;
    const svg = checkable[index];
    for (const line of svg.lines) {
      const runs: [string, Record<string, string>][] = line.runs.map(([run, style]) => [
        run.replace(/\s+/g, " "),
        style,
      ]);
      const text = runs.map(([run]) => run).join("");
      if (!text.trim()) continue;
      runs[0][0] = runs[0][0].replace(/^\s+/, "");
      runs[runs.length - 1][0] = runs[runs.length - 1][0].replace(/\s+$/, "");
      const widths = runs.map(([run, style]) => textRunWidth(run, style));
      if (widths.some((width) => width === null)) continue;
      const width: number = widths.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      const size = Math.max(...runs.map(([, style]) => fontSizePx(style) ?? 0));
      const { x, y } = line;
      const behind = svg.rects
        .slice(0, line.rectsCount)
        .filter((rect) => rect[0] <= x && x <= rect[2] && rect[1] <= y && y <= rect[3]);
      const visible = behind.filter(
        (rect) => rect[5] || (rect[4] !== null && !svg.papers.has(rect[4])),
      );
      if (visible.length === 0) continue;
      const box = visible.reduce((smallest, rect) =>
        rectArea(rect) < rectArea(smallest) ? rect : smallest,
      );
      if (
        behind.reduce((smallest, rect) => Math.min(smallest, rectArea(rect)), Number.POSITIVE_INFINITY) <
          rectArea(box) ||
        box[4] === null
      ) {
        continue;
      }
      const [left, right] = [box[0], box[2]];
      const anchor = line.anchor;
      const start = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
      const overshoot = Math.max(left - start, start + width - right);
      if (overshoot > TEXT_FIT_TOLERANCE_EM * size) {
        const pastLeft = left - start;
        const pastRight = start + width - right;
        const side =
          Math.min(pastLeft, pastRight) > 0
            ? "both sides"
            : pastLeft > pastRight
              ? "the left"
              : "the right";
        const pad = 8.0;
        let room: number;
        let needed: number;
        let keep: string;
        if (anchor === "middle") {
          room = 2 * (Math.min(x - left, right - x) - pad);
          needed = gridUp(width + 2 * pad);
          const centered = Math.abs((left + right) / 2 - x) <= 1;
          keep = centered ? "" : ` centered on x=${fmtG(x)}`;
        } else if (anchor === "end") {
          room = x - left - pad;
          needed = gridUp(right - x + width + pad);
          keep = ", keeping its right edge";
        } else {
          room = right - x - pad;
          needed = gridUp(x - left + width + pad);
          keep = ", keeping its left edge";
        }
        const label = text.trim();
        let fits = 0;
        let used = 0;
        outer: for (const [run, runStyle] of runs) {
          for (const char of run) {
            used += textRunWidth(char, runStyle) ?? 0;
            if (used > room) break outer;
            fits += 1;
          }
        }
        const shorten = fits > 0 ? `, or cut the label to ${fits} characters` : "";
        errors.push(
          `svg ${number}: text ${pyRepr(label)} at (${fmtG(x)}, ${fmtG(y)}) is about ${fmt0(width)}px wide ` +
            `and overflows its ${fmtG(right - left)}px box by ${fmt0(overshoot)}px on ${side}; ` +
            `widen the box to ${fmtG(needed)}px${keep}${shorten} ` +
            "(budget: 0.60em sans, 0.62em mono per char)",
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 检查 6：脚本契约
// ---------------------------------------------------------------------------

export function normalizedController(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}

export function extractCanonicalController(templateSource: string): string {
  const diagram = runDiagramParser(templateSource);
  if (diagram.scripts.length !== 1 || !diagram.scripts[0].closed) {
    throw new Error("template-motion.html must contain one closed controller");
  }
  return normalizedController(diagram.scripts[0].body.join(""));
}

export function checkScripts(
  diagram: DiagramResult,
  canonicalController: string,
  errors: string[],
): void {
  if (diagram.scripts.length === 0) return;
  if (diagram.scripts.length > 1) {
    errors.push(`at most one script is allowed; found ${diagram.scripts.length}`);
  }
  for (let index = 0; index < diagram.scripts.length; index += 1) {
    const number = index + 1;
    const script = diagram.scripts[index];
    if (!script.closed) {
      errors.push(`script ${number} must have a closing script tag`);
    }
    if (
      script.attrNames.length !== 1 ||
      script.attrNames[0] !== "data-diagram-controls" ||
      script.attrs["data-diagram-controls"] !== ""
    ) {
      errors.push(`script ${number} must carry only the canonical data-diagram-controls attribute`);
      continue;
    }
    if (normalizedController(script.body.join("")) !== canonicalController) {
      errors.push(`script ${number} must exactly match the controller in template-motion.html`);
    }
  }
}

// ---------------------------------------------------------------------------
// 检查 7：动效结构
// ---------------------------------------------------------------------------

export function checkMotion(diagram: DiagramResult, source: string, errors: string[]): void {
  const hasMotionMarkup =
    diagram.roots.length > 0 || diagram.items.length > 0 || diagram.scripts.length > 0;
  if (!hasMotionMarkup) return;
  if (diagram.roots.length !== 1) {
    errors.push(`expected exactly one data-motion-root; found ${diagram.roots.length}`);
    return;
  }
  const root = diagram.roots[0];
  const mode = root["data-motion-mode"] ?? "";
  if (!MODE_SET.has(mode)) {
    errors.push(`data-motion-mode must be one of ${pyListStr(MODES)}; got ${pyRepr(mode)}`);
  }
  const rawCount = root["data-step-count"] ?? "";
  let count = -1;
  if (!ASCII_DECIMAL_RE.test(rawCount)) {
    errors.push("data-step-count must be an ASCII decimal integer");
  } else {
    count = Number.parseInt(rawCount, 10);
  }
  const minimumCount = mode === "none" ? 0 : 1;
  if (count < minimumCount || count > 8) {
    errors.push(`semantic step count must be ${minimumCount}..8; got ${count}`);
  }
  if (diagram.items.length > 12) {
    errors.push(`motion item budget is 12; found ${diagram.items.length}`);
  }
  const semanticSteps: number[] = [];
  for (let index = 0; index < diagram.items.length; index += 1) {
    const item = diagram.items[index];
    const itemNumber = index + 1;
    const rawStep = item["data-step"] ?? "";
    if (!ASCII_DECIMAL_RE.test(rawStep)) {
      errors.push(`motion item ${itemNumber} has a non-ASCII-decimal data-step`);
      continue;
    }
    const step = Number.parseInt(rawStep, 10);
    const decorative = "data-motion-decorative" in item;
    if (!decorative) {
      semanticSteps.push(step);
      if (!(item["aria-label"] ?? "").trim()) {
        errors.push(`semantic motion item ${itemNumber} needs a non-color aria-label`);
      }
    } else if (item["aria-hidden"] !== "true" || item.focusable !== "false") {
      errors.push(`decorative motion item ${itemNumber} needs aria-hidden=true and focusable=false`);
    }
    const inline = (item.style ?? "").split(" ").join("").toLowerCase();
    if (["display:none", "visibility:hidden", "opacity:0"].some((token) => inline.includes(token))) {
      errors.push(`motion item ${itemNumber} is hidden in source; the fallback must be visible`);
    }
  }
  const expected: Set<number> =
    count > 0 ? new Set(Array.from({ length: count }, (_value, index) => index + 1)) : new Set();
  const semanticSet = new Set(semanticSteps);
  if (
    semanticSet.size !== expected.size ||
    [...semanticSet].some((step) => !expected.has(step))
  ) {
    errors.push(
      `semantic steps must be contiguous 1..${count}; found ${pyListRepr([...semanticSet].sort((a, b) => a - b))}`,
    );
  }
  const counts = new Map<number, number>();
  for (const step of semanticSteps) counts.set(step, (counts.get(step) ?? 0) + 1);
  const crowded: [number, number][] = [];
  for (const [step, n] of counts) {
    if (n > 2) crowded.push([step, n]);
  }
  if (crowded.length > 0) {
    errors.push(`no more than two semantic items may share a step; found ${pyDictRepr(crowded)}`);
  }
  if ((mode === "none" || mode === "loop") && diagram.scripts.length > 0) {
    errors.push(`${mode} mode must be script-free`);
  }
  if (
    (mode === "none" || mode === "loop") &&
    (diagram.controls > 0 || diagram.actions.size > 0 || diagram.statuses.length > 0)
  ) {
    errors.push(`${mode} mode must not expose playback controls or live status`);
  }
  const controlled = mode === "step" || (mode === "reveal" && diagram.scripts.length > 0);
  if (controlled) {
    if (diagram.controls !== 1) {
      errors.push(`controlled mode needs one in-root control group; found ${diagram.controls}`);
    }
    const missing = sortedSet([...ACTIONS].filter((action) => !diagram.actions.has(action)));
    if (missing.length > 0) {
      errors.push(`controlled mode is missing actions: ${missing.join(", ")}`);
    }
    if (diagram.statuses.length === 0) {
      errors.push("controlled mode needs data-motion-status");
    } else {
      const status = diagram.statuses[0];
      if (
        status.role !== "status" ||
        status["aria-live"] !== "polite" ||
        status["aria-atomic"] !== "true"
      ) {
        errors.push("motion status needs role=status, aria-live=polite, aria-atomic=true");
      }
      if (diagram.statusesInControls > 0) {
        errors.push("motion status must sit outside data-motion-controls");
      }
    }
    if (diagram.scripts.length === 0) {
      errors.push("controlled mode needs the scoped control script");
    }
  }
  const styleSource = diagram.styles.join("");
  if (diagram.scripts.length > 0) {
    if (!/prefers-reduced-motion\s*:\s*reduce/i.test(styleSource)) {
      errors.push("missing reduced-motion CSS fallback (prefers-reduced-motion)");
    }
    if (!/@media\s+print\b/i.test(styleSource)) {
      errors.push("missing print CSS fallback (@media print)");
    }
    if (!source.toLowerCase().includes("<noscript")) {
      errors.push("motion file needs a <noscript> explanation of the complete static frame");
    }
  }
}

function pyListStr(values: readonly string[]): string {
  return `[${values.map((value) => pyRepr(value)).join(", ")}]`;
}

// ---------------------------------------------------------------------------
// verify 编排（与上游 verify() 同序）
// ---------------------------------------------------------------------------

export interface VerifyOptions {
  offline?: boolean;
  /** template-motion.html 中的规范控制器（由 assetResolver 供文） */
  canonicalController?: string;
}

export function verifyDiagramHtml(source: string, options: VerifyOptions = {}): string[] {
  const diagram = runDiagramParser(source);
  const errors: string[] = [...diagram.unsafe];
  checkDocumentCompleteness(source, errors);
  checkCssReferences(diagram, errors);
  for (const [tag, rel, value] of diagram.references) {
    const finding = referenceError(tag, rel, value);
    if (finding !== null) {
      errors.push(finding);
    } else if (options.offline === true && isApprovedGoogleFontsStylesheet(value.trim())) {
      errors.push("offline: file loads Google Fonts; remove the font <link> to use system fonts");
    }
  }
  checkSvgs(diagram, errors);
  // 四个 tokenizer 各自全量解析是有意保留的（与上游 parser 语义逐字对齐，合并得不偿失）；
  // 但 <style> 样式表提取是纯函数，一次计算供 viewBox 与文本预算两族共享。
  const sheet = styleSheetOf(source);
  checkViewbox(source, errors, sheet);
  checkTextFit(source, errors, sheet);
  checkScripts(diagram, options.canonicalController ?? "", errors);
  checkMotion(diagram, source, errors);
  return errors;
}

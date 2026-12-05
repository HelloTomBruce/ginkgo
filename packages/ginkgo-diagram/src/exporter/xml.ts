/**
 * @ginkgolab/diagram - HTML→XML 基元（TypeScript 移植，零运行时依赖）
 *
 * 移植来源：上游 `diagram-design` v2.6.192 `scripts/export_svg.py` 的**基础层**。
 * 上游 Python 版仅用于 parity 测试的参考实现，运行时永不调用。
 *
 * 本文件已移植（与 Python 版逐字节对齐）：
 *   - `html_tokens`            → {@link htmlTokens}
 *   - `mask_opaque_html`       → {@link maskOpaqueHtml}
 *   - `extract_first_svg`      → {@link extractFirstSvg}
 *   - `xml_safe_comments`      → {@link xmlSafeComments}
 *   - `_rewrite_start_tags`    → {@link rewriteStartTags}
 *   - `xmlify_attributes`      → {@link xmlifyAttributes}
 *   - `decode_xml_references`  → {@link decodeXmlReferences}
 *   - `normalize_html_entities`→ {@link normalizeHtmlEntities}
 *   - `slug_for`               → {@link slugFor}
 *
 * 尚未移植（见 `docs`/后续增量）：
 *   - CSS 承载层（`_css_rule_tree` / `_diagram_css_*` / `scope_selector`）
 *   - `namespace_defs_ids`（多图共存的 ID 隔离）
 *   - `normalize_rgba_presentation_attrs`（需要 XML 树）
 */

import { HTML5_ENTITIES, LEGACY_ENTITY_NAMES } from "./htmlEntities";

// ---------------------------------------------------------------------------
// 正则（与上游常量一一对应）
// ---------------------------------------------------------------------------

/** 不参与「开始标签重写」的不透明区：注释与 CDATA */
const XML_OPAQUE_OPEN_RE = /<!--|<!\[CDATA\[/g;

export const START_TAG_RE =
  /<([A-Za-z][\w:.-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)(\s*\/?)>/g;

export const TAG_ATTR_RE = /(\s+)([^\s"'<>/=]+)(?:(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

const SVG_TAG_RE = /<svg(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>|<\/svg\s*>/gi;

const HTML_TOKEN_RE =
  /<!--.*?(?:-->|$)|<!\[CDATA\[.*?(?:\]\]>|$)|<(\/)?([A-Za-z][^\s/>]*)(?:[^>"']|"[^"]*"|'[^']*')*>/gis;

const CDATA_SECTION_RE = /<!\[CDATA\[(.*?)\]\]>/gs;

const NUMERIC_REF_RE = /&(#[xX][0-9A-Fa-f]+;?|#[0-9]+;?)/;
const NAMED_TERMINATED_RE = /&[A-Za-z][A-Za-z0-9]+;/;
const LEGACY_ALT = LEGACY_ENTITY_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const XML_TAG_RE = /<[A-Za-z/!?](?:[^>"']|"[^"]*"|'[^']*')*>/g;
const XML_REFERENCE_RE = /&(?:(amp|lt|gt|quot|apos);|#[0-9]+;?|#[xX][0-9A-Fa-f]+;?)/g;

/** Python `html.unescape` 对 C1 控制区（0x80–0x9F）的 windows-1252 重映射 */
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

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/** Python `html.escape(s, quote=True)` */
function escapeHtmlQuote(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/** 字符引用里必须换掉的码点（0 码点、代理区、越界）→ U+FFFD */
function isInvalidCodepoint(code: number): boolean {
  return code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff;
}

/** Python `chr()` 的等价；越界返回 U+FFFD */
function codePointToString(code: number): string {
  if (code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
  return String.fromCodePoint(code);
}

/** 从源码 basename 派生稳定的 ID 前缀（Python `slug_for`） */
export function slugFor(fileName: string): string {
  const stem = fileName.replace(/\.[^.]*$/, "");
  const slug = stem.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new Error(`cannot derive an ID slug from '${fileName}'`);
  return /^[0-9]/.test(slug) ? `d-${slug}` : slug;
}

// ---------------------------------------------------------------------------
// 形如 Python Match 的轻量封装：调用方需要 start/end/分组/整段文本
// ---------------------------------------------------------------------------

export interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** 闭合标记 `/`（`</tag>`），无则空串 */
  readonly close: string;
  /** 标签名（注释/CDATA 为空串） */
  readonly rawTag: string;
  /** 标签名结束位置（无标签时为 -1） */
  readonly tagEnd: number;
}

function toToken(match: RegExpExecArray): Token {
  const rawTag = match[2] ?? "";
  const text = match[0];
  const start = match.index;
  const close = match[1] ?? "";
  let tagEnd = -1;
  if (rawTag) tagEnd = start + (text.indexOf(rawTag, close ? 1 : 0) === -1 ? 0 : text.indexOf(rawTag, close ? 1 : 0)) + rawTag.length;
  return { text, start, end: start + text.length, close, rawTag, tagEnd };
}

// ---------------------------------------------------------------------------
// HTML 分词：文本元素吃掉整个 body，SVG 上下文单独跟踪
// ---------------------------------------------------------------------------

const TEXT_ELEMENTS = new Set(["script", "style"]);
const HTML_ONLY_TEXT_ELEMENTS = new Set([
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
]);
const CONTEXT_ELEMENTS = new Set(["svg", "foreignobject", "desc", "title"]);

export interface HtmlToken {
  token: Token;
  inSvg: boolean;
  /** 文本元素 body 的结束位置（无文本 body 时等于 token.end） */
  bodyEnd: number;
  /** 整个 token（含文本 body 与其闭合标签）的结束位置 */
  end: number;
}

/**
 * 与 Python `html_tokens()` 一致：HTML 文本元素会贯穿到自己的闭合标签，
 * 其内容不再被当成标记解释；SVG 内的 title/desc 仍属于 HTML 集成点。
 */
export function* htmlTokens(source: string): Generator<HtmlToken> {
  const contexts: string[] = [];
  let pos = 0;
  while (pos <= source.length) {
    HTML_TOKEN_RE.lastIndex = pos;
    const match = HTML_TOKEN_RE.exec(source);
    if (!match) break;
    const token = toToken(match);
    const name = token.rawTag.toLowerCase();
    const inSvg = contexts.length > 0 && contexts[contexts.length - 1] === "svg";
    let bodyEnd = token.end;
    let end = token.end;
    const selfClosing = token.text.endsWith("/>");
    const textElement =
      TEXT_ELEMENTS.has(name) || (!inSvg && HTML_ONLY_TEXT_ELEMENTS.has(name));
    if (name && !token.close && textElement && !(inSvg && selfClosing)) {
      let closing: RegExpExecArray | null = null;
      if (name !== "plaintext") {
        const closingRe = new RegExp(`</${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, "gi");
        closingRe.lastIndex = end;
        closing = closingRe.exec(source);
      }
      bodyEnd = closing ? closing.index : source.length;
      end = closing ? closing.index + closing[0].length : source.length;
    } else if (CONTEXT_ELEMENTS.has(name)) {
      if (token.close) {
        for (let index = contexts.length - 1; index >= 0; index -= 1) {
          if (contexts[index] === name) {
            contexts.length = index;
            break;
          }
        }
      } else if (!selfClosing && (name === "svg" || inSvg)) {
        contexts.push(name);
      }
    }
    yield { token, inSvg, bodyEnd, end };
    pos = end;
  }
}

/**
 * 把不透明区（注释、CDATA、文本元素 body）替换成等长空格，
 * 保证后续正则不会看到其中的「假标记」，且**所有偏移保持不变**。
 */
export function maskOpaqueHtml(source: string, options: { styles?: boolean } = {}): string {
  const styles = options.styles === true;
  const out: string[] = [];
  let pos = 0;
  for (const { token, end } of htmlTokens(source)) {
    out.push(source.slice(pos, token.start));
    const name = token.rawTag.toLowerCase();
    if (!name || (end > token.end && (styles || name !== "style"))) {
      out.push(" ".repeat(end - token.start));
    } else {
      const suffix = token.text.endsWith("/>") ? "/>" : ">";
      const attrStart = token.tagEnd;
      out.push(source.slice(token.start, attrStart));
      out.push(" ".repeat(Math.max(0, token.end - suffix.length - attrStart)) + suffix);
      out.push(source.slice(token.end, end));
    }
    pos = end;
  }
  out.push(source.slice(pos));
  return out.join("");
}

/** 返回首个顶层 `<svg>`（含其内部嵌套的图标 `<svg>`）在**原 HTML**中的切片 */
export function extractFirstSvg(html: string): string {
  const masked = maskOpaqueHtml(html, { styles: true });
  let start: number | null = null;
  let depth = 0;
  for (const match of masked.matchAll(SVG_TAG_RE)) {
    const token = match[0];
    const at = match.index;
    if (token.startsWith("</")) {
      if (start === null) continue;
      depth -= 1;
      if (depth === 0) return html.slice(start, at + token.length);
    } else if (!token.endsWith("/>")) {
      if (start === null) start = at;
      depth += 1;
    }
  }
  throw new Error("no <svg> block found in source");
}

// ---------------------------------------------------------------------------
// 注释与开始标签重写
// ---------------------------------------------------------------------------

/**
 * 把 HTML 注释改写成合法 XML 注释（CDATA 原样保留）。
 * 浏览器会比下一个 `-->` 更早结束的注释（`<!-->`/`<!--->`/`--!>`）直接报错，
 * 因为重写会让其后的标记悄悄消失。
 */
export function xmlSafeComments(svg: string): string {
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    XML_OPAQUE_OPEN_RE.lastIndex = pos;
    const opener = XML_OPAQUE_OPEN_RE.exec(svg);
    if (!opener) {
      out.push(svg.slice(pos));
      break;
    }
    out.push(svg.slice(pos, opener.index));
    if (opener[0] === "<!--") {
      const closeAt = svg.indexOf("-->", opener.index + opener[0].length);
      if (closeAt === -1) {
        out.push(svg.slice(opener.index));
        break;
      }
      let body = svg.slice(opener.index + opener[0].length, closeAt);
      if (body.startsWith(">") || body.startsWith("->") || body.includes("--!>")) {
        throw new Error(
          "exported SVG has a comment a browser closes early (<!-->, <!--->, or --!>); fix the comment in the source",
        );
      }
      while (body.includes("--")) body = body.replace(/--/g, "- -");
      if (body.endsWith("-")) body += " ";
      out.push(`<!--${body}-->`);
      pos = closeAt + 3;
    } else {
      const closeAt = svg.indexOf("]]>", opener.index + opener[0].length);
      const stop = closeAt === -1 ? svg.length : closeAt + 3;
      out.push(svg.slice(opener.index, stop));
      pos = stop;
      if (closeAt === -1) break;
    }
  }
  return out.join("");
}

/** 只重写真正的开始标签，注释与 CDATA 原样保留（Python `_rewrite_start_tags`） */
export function rewriteStartTags(svg: string, transform: (match: RegExpExecArray) => string): string {
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    XML_OPAQUE_OPEN_RE.lastIndex = pos;
    const opener = XML_OPAQUE_OPEN_RE.exec(svg);
    const textEnd = opener ? opener.index : svg.length;
    const region = svg.slice(pos, textEnd);
    out.push(region.replace(START_TAG_RE, (...args) => transform(args as unknown as RegExpExecArray)));
    if (!opener) break;
    const closer = opener[0] === "<!--" ? "-->" : "]]>";
    const closeAt = svg.indexOf(closer, opener.index + opener[0].length);
    const stop = closeAt === -1 ? svg.length : closeAt + closer.length;
    out.push(svg.slice(opener.index, stop));
    pos = stop;
    if (closeAt === -1) break;
  }
  return out.join("");
}

function xmlStartTag(match: RegExpExecArray): string {
  const name = match[1];
  const attrs = match[2] ?? "";
  const end = match[3] ?? "";
  const rewritten = attrs.replace(TAG_ATTR_RE, (whole: string, space: string, attr: string, equals?: string, value?: string) => {
    if (value === undefined) return `${space}${attr}=""`;
    if (value.startsWith('"') || value.startsWith("'")) return whole;
    return `${space}${attr}${equals ?? ""}"${value}"`;
  });
  return `<${name}${rewritten}${end}>`;
}

/** 把 HTML 的空值属性 / 无引号属性改写成 XML 形式 */
export function xmlifyAttributes(svg: string): string {
  return rewriteStartTags(svg, xmlStartTag);
}

// ---------------------------------------------------------------------------
// 引用规范化
// ---------------------------------------------------------------------------

const XML_NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** 解码 XML 层（在 `normalizeHtmlEntities` 之后）剩下的引用 */
export function decodeXmlReferences(value: string): string {
  return value.replace(XML_REFERENCE_RE, (whole: string, name?: string) => {
    if (name) return XML_NAMED[name];
    if (whole.startsWith("&#x") || whole.startsWith("&#X")) {
      return decodeNumericReference(whole);
    }
    if (whole.startsWith("&#")) return decodeNumericReference(whole);
    return whole;
  });
}

function decodeNumericReference(reference: string): string {
  const body = reference.slice(2).replace(/;$/, "");
  const hex = body.startsWith("x") || body.startsWith("X");
  const digits = (hex ? body.slice(1) : body).replace(/^0+/, "") || "0";
  if (digits.length > 8) return "\ufffd";
  const code = Number.parseInt(digits, hex ? 16 : 10);
  if (!Number.isFinite(code) || isInvalidCodepoint(code)) return "\ufffd";
  return code >= 0x80 && code <= 0x9f ? (C1_REMAP[code] ?? codePointToString(code)) : codePointToString(code);
}

const OPAQUE_STYLE_SCRIPT_RE =
  /<!--.*?-->|<!\[CDATA\[.*?\]\]>|(<(style|script)\b(?:[^>"']|"[^"]*"|'[^']*')*>).*?<\/\2\s*>/gis;

const NAMED_OR_LEGACY_REF_RE = new RegExp(
  `&(?:(#[xX][0-9A-Fa-f]+;?|#[0-9]+;?)|[A-Za-z][A-Za-z0-9]+;|(${LEGACY_ALT}))`,
  "g",
);

/**
 * 把 HTML 引用转成 XML 安全文本，但不解码标记本身。
 * 数字引用按 HTML 语义解码（`&#128;` → `€`），随后重新按 XML 转义。
 */
export function normalizeHtmlEntities(svg: string): string {
  const normalizeRegion = (region: string): string => {
    const parts: string[] = [];
    let cursor = 0;
    for (const token of region.matchAll(XML_TAG_RE)) {
      const at = token.index;
      parts.push(region.slice(cursor, at).replace(NAMED_OR_LEGACY_REF_RE, (...args: unknown[]) => invokeReplaceEntity(args, false)));
      parts.push(token[0].replace(NAMED_OR_LEGACY_REF_RE, (...args: unknown[]) => invokeReplaceEntity(args, true)));
      cursor = at + token[0].length;
    }
    parts.push(region.slice(cursor).replace(NAMED_OR_LEGACY_REF_RE, (...args: unknown[]) => invokeReplaceEntity(args, false)));
    return parts.join("");
  };

  const out: string[] = [];
  let pos = 0;
  for (const match of svg.matchAll(OPAQUE_STYLE_SCRIPT_RE)) {
    const at = match.index;
    out.push(normalizeRegion(svg.slice(pos, at)));
    const opening = match[1];
    if (opening !== undefined) {
      const rewritten = opening.replace(NAMED_OR_LEGACY_REF_RE, (...args: unknown[]) =>
        invokeReplaceEntity(args, true),
      );
      out.push(rewritten + match[0].slice(opening.length));
    } else {
      out.push(match[0]);
    }
    pos = at + match[0].length;
  }
  out.push(normalizeRegion(svg.slice(pos)));
  return out.join("");
}

/** 把 `String.replace` 的回调参数适配成 `replaceEntity` 需要的形状 */
function invokeReplaceEntity(args: unknown[], inAttribute: boolean): string {
  const whole = String(args[0]);
  const numeric = typeof args[1] === "string" ? args[1] : undefined;
  const legacy = typeof args[2] === "string" ? args[2] : undefined;
  const offset = typeof args[3] === "number" ? args[3] : 0;
  const source = typeof args[4] === "string" ? args[4] : "";
  const following = source.slice(offset + whole.length, offset + whole.length + 1);
  return replaceEntity(whole, numeric, legacy, inAttribute, following);
}

function replaceEntity(
  whole: string,
  numeric: string | undefined,
  legacy: string | undefined,
  inAttribute: boolean,
  following: string,
): string {
  if (whole === "&amp;" || whole === "&lt;" || whole === "&gt;" || whole === "&apos;" || whole === "&quot;") {
    return whole;
  }
  let decoded: string | undefined;
  if (numeric !== undefined) {
    decoded = decodeNumericReference(`&${numeric}`);
  } else if (legacy !== undefined) {
    // HTML 在属性值里不会解码这些 legacy 名：`&not=1`、`&notx` 保持原样。
    if (inAttribute && (following === "=" || /[\p{L}\p{N}]/u.test(following))) return whole;
    decoded = HTML5_ENTITIES[legacy];
  } else {
    decoded = HTML5_ENTITIES[whole.slice(1)];
  }
  if (decoded === undefined) return whole;
  return escapeHtmlQuote(decoded).replace(/\t/g, "&#9;").replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
}

// ---------------------------------------------------------------------------
// 供上层复用的小工具
// ---------------------------------------------------------------------------

export { CDATA_SECTION_RE, NUMERIC_REF_RE, NAMED_TERMINATED_RE };

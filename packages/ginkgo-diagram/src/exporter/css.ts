/**
 * @ginkgolab/diagram - CSS 承载层（TypeScript 移植，零运行时依赖）
 *
 * 移植来源：上游 `diagram-design` v2.6.192 `scripts/export_svg.py` 的 CSS 段。
 * 上游 Python 版仅用于 parity 测试的参考实现，运行时永不调用。
 *
 * 职责：把页面 `<style>` 里的图表规则安全地搬进导出的 SVG——
 *   1. 选择器重新绑定到 SVG 根（`#<slug>-root`），页面 chrome 规则剔除，
 *      `body` 的 `color`/`font-family` 继承值迁移到根；
 *   2. `@keyframes` 名字加前缀，并把元素上的 `animation` 声明同步改名；
 *   3. `@media`/`@supports` 等条件组原样保留内部结构；
 *   4. `--system-fonts` 模式丢弃 `@font-face`，SVG 零网络请求。
 *
 * 已移植：`strip_css_comments` / `selector_list_parts` / `is_chrome_selector` /
 *   `css_escape` / `css_id_token` / `root_bound_compound` / `scope_selector` /
 *   `body_inherited_css` / `retarget_root_selector` / `_css_rule_tree` 系 /
 *   `_keyframe_names` / `_css_segments` / `_animation_*` /
 *   `namespace_inline_animations` / `_diagram_css_leaf|rules` / `_html_css_rules` /
 *   `diagram_css_from_html` / `leading_accessibility_end` / `merge_style_into_defs` /
 *   `ensure_viewbox` / `ensure_xmlns` / `set_root_id`。
 *
 * 尚未移植（第 3 段）：`normalize_rgba_presentation_attrs`、`assert_export_gate`、
 *   XML well-formedness 终检（需要 XML 树）。
 */

import {
  START_TAG_RE,
  TAG_ATTR_RE,
  decodeXmlReferences,
  htmlTokens,
  rewriteStartTags,
} from "./xml";
import { HTML5_ENTITIES } from "./htmlEntities";

// ---------------------------------------------------------------------------
// 常量与正则（与上游一一对应）
// ---------------------------------------------------------------------------

export const GOOGLE_FONTS_IMPORT =
  "@import url('https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1" +
  "&amp;family=Geist:wght@400;500;600" +
  "&amp;family=Geist+Mono:wght@400;500;600" +
  "&amp;family=Noto+Serif:ital@0;1" +
  "&amp;family=Noto+Sans+KR:wght@400;500;600" +
  "&amp;family=Noto+Serif+KR:wght@400" +
  "&amp;family=Noto+Sans+TC:wght@400;500;600" +
  "&amp;family=Noto+Serif+TC:wght@400" +
  "&amp;display=swap');";

const CHROME_SELECTOR_RE =
  /^(?:\*|html|body|main|header|footer|h1|h2|h3|p|\.frame|\.eyebrow|\.summary|\.cards?|\.card|\.footer|\.header)(?:\s|:|,|$)/i;
const SVG_TYPE_PREFIX_RE = /^svg(?![\w-])/i;
const BODY_INHERITED_RE = /(?:^|;)\s*(color|font-family)\s*:\s*([^;]+)/gi;
const CDATA_RE = /<!\[CDATA\[([\s\S]*?)\]\]>/g;

const CSS_COMMENT_OR_LITERAL_RE =
  /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\[\s\S]|\/\*[\s\S]*?\*\//g;

/** 与上游 `_animation_component` 的 token 正则一致（DOTALL） */
const ANIMATION_TOKEN_RE =
  /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?<![\w.\\-])[-_A-Za-z][\w-]*|[()]/g;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

/** 去掉 CSS 注释，但保留字符串与转义里的「注释样文本」 */
export function stripCssComments(css: string): string {
  return css.replace(CSS_COMMENT_OR_LITERAL_RE, (token: string) => (token.startsWith("/*") ? "" : token));
}

/** XML 内嵌 CSS 的转义（& 先于 <，避免二次转义） */
export function escapeCssForXml(css: string): string {
  return css.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/**
 * 读取一个 CSS 标识符转义（含可选的十六进制终止空白）。
 * 返回 `[解码值, 下一位置]`；反斜杠后是换行或结尾时返回 null（非法转义）。
 */
export function cssEscape(text: string, pos: number): [string, number] | null {
  const after = pos + 1;
  if (after >= text.length || "\n\r\f".includes(text[after])) return null;
  const start = after;
  let end = after;
  const hexLimit = Math.min(start + 6, text.length);
  while (end < hexLimit && /[0-9a-fA-F]/.test(text[end])) end += 1;
  if (end === start) return [text[end], end + 1];
  const code = Number.parseInt(text.slice(start, end), 16);
  const value =
    code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : "\ufffd";
  if (end < text.length && " \t\n\r\f".includes(text[end])) {
    end += text.startsWith("\r\n", end) ? 2 : 1;
  }
  return [value, end];
}

/** 在 `pos` 处按 Python `re.match` 语义锚定匹配（用 sticky 克隆，避免共享 lastIndex） */
export function matchAtStart(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  const sticky = new RegExp(re.source, re.flags.includes("y") ? re.flags : `${re.flags.replace(/[gy]/g, "")}y`);
  sticky.lastIndex = pos;
  return sticky.exec(text);
}

// ---------------------------------------------------------------------------
// 选择器处理
// ---------------------------------------------------------------------------

/** 只按选择器列表的逗号切分，保留引号、转义与函数/属性括号内的逗号 */
export function selectorListParts(selector: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  let pos = 0;
  while (pos < selector.length) {
    const char = selector[pos];
    if (char === "\\") {
      const escape = cssEscape(selector, pos);
      if (escape) {
        pos = escape[1];
        continue;
      }
    }
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(" || char === "[") {
      depth += 1;
    } else if (char === ")" || char === "]") {
      depth -= 1;
    } else if (char === "," && depth === 0) {
      parts.push(selector.slice(start, pos));
      start = pos + 1;
    }
    pos += 1;
  }
  parts.push(selector.slice(start));
  return parts;
}

/** 页面 chrome 选择器（body/h1/.card 等）不跟随图形片段导出 */
export function isChromeSelector(selector: string): boolean {
  const parts = selectorListParts(selector)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return true;
  return parts.every((part) => part.toLowerCase() === "svg" || CHROME_SELECTOR_RE.test(part));
}

/** 读 `#` 后的完整合法 CSS ID 选择器，解码标识符转义；非法返回 null */
export function cssIdToken(text: string, pos: number): [string, number] | null {
  const startsName = (index: number): boolean => {
    const char = text[index];
    if (char === undefined) return false;
    return (
      "_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ".includes(char) ||
      char.charCodeAt(0) >= 128 ||
      (char === "\\" && cssEscape(text, index) !== null)
    );
  };
  const validStart =
    startsName(pos) ||
    (text[pos] === "-" && (startsName(pos + 1) || text.slice(pos + 1, pos + 2) === "-"));
  if (!validStart) return null;
  const out: string[] = [];
  while (pos < text.length) {
    const char = text[pos];
    if (char === "\\") {
      const escaped = cssEscape(text, pos);
      if (!escaped) break;
      out.push(escaped[0]);
      pos = escaped[1];
    } else if (
      "_-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".includes(char) ||
      char.charCodeAt(0) >= 128
    ) {
      out.push(char);
      pos += 1;
    } else {
      break;
    }
  }
  return [out.join(""), pos];
}

/** 在比较前解码 CSS 转义（`url(\#arrow)` 与 `url(#arrow)` 视为同一 ID） */
export function decodedCssUrlFragment(fragment: string): string {
  const decoded: string[] = [];
  let pos = 0;
  while (pos < fragment.length) {
    if (fragment[pos] === "\\") {
      const escaped = cssEscape(fragment, pos);
      if (!escaped) return fragment;
      decoded.push(escaped[0]);
      pos = escaped[1];
    } else {
      decoded.push(fragment[pos]);
      pos += 1;
    }
  }
  return decoded.join("");
}

/** 首个 compound 是否直接点名该根 ID（属性/函数之外） */
export function rootBoundCompound(selector: string, rootId: string): boolean {
  let pos = 0;
  let depth = 0;
  let quote = "";
  while (pos < selector.length) {
    const char = selector[pos];
    if (char === "\\") {
      const escaped = cssEscape(selector, pos);
      pos = escaped ? escaped[1] : pos + 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "(") {
      depth += 1;
    } else if (char === "]" || char === ")") {
      depth -= 1;
    } else if (depth === 0 && (/\s/.test(char) || char === ">" || char === "+" || char === "~")) {
      break;
    } else if (depth === 0 && char === "#") {
      const token = cssIdToken(selector, pos + 1);
      if (token) {
        const [value, next] = token;
        if (value === rootId) return true;
        pos = next;
        continue;
      }
    }
    pos += 1;
  }
  return false;
}

/** 把选择器列表重新绑定到 SVG 根（Python `scope_selector`） */
export function scopeSelector(selector: string, rootId: string): string {
  const scoped: string[] = [];
  for (const rawPart of selectorListParts(selector)) {
    const part = rawPart.trim();
    if (!part) continue;
    if (part === ":root" || part.startsWith(":root")) {
      const remainder = part.slice(":root".length).trim();
      scoped.push(`#${rootId}${remainder ? ` ${remainder}` : ""}`);
    } else if (rootBoundCompound(part, rootId)) {
      scoped.push(part);
    } else if (part.startsWith("#")) {
      scoped.push(part);
    } else if (SVG_TYPE_PREFIX_RE.test(part)) {
      const rest = part.slice("svg".length);
      if (rest) scoped.push(`#${rootId}${rest}`);
    } else {
      scoped.push(`#${rootId} ${part}`);
    }
  }
  return scoped.join(", ");
}

/** 把被剔除的 `body` 规则里的 color/font-family 绑到根上 */
export function bodyInheritedCss(selector: string, body: string, rootId: string): string {
  const parts = selectorListParts(selector).map((part) => part.trim().toLowerCase());
  if (!parts.includes("body")) return "";
  const declarations: string[] = [];
  for (const match of body.matchAll(BODY_INHERITED_RE)) {
    declarations.push(`${match[1].toLowerCase()}: ${match[2].trim()}`);
  }
  if (declarations.length === 0) return "";
  return `#${rootId} { ${declarations.join("; ")}; }`;
}

/** 整体重命名 ID token（保留无关转义与字面量） */
export function retargetRootSelector(selector: string, originalId: string, rootId: string): string {
  const out: string[] = [];
  let quote = "";
  let pos = 0;
  while (pos < selector.length) {
    const char = selector[pos];
    if (char === "\\") {
      const escaped = cssEscape(selector, pos);
      const end = escaped ? escaped[1] : pos + 1;
      out.push(selector.slice(pos, end));
      pos = end;
      continue;
    }
    if (quote) {
      out.push(char);
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
      out.push(char);
    } else if (char === "#") {
      const token = cssIdToken(selector, pos + 1);
      if (token) {
        const [value, end] = token;
        out.push(value === originalId ? `#${rootId}` : selector.slice(pos, end));
        pos = end;
        continue;
      }
      out.push(char);
    } else {
      out.push(char);
    }
    pos += 1;
  }
  return out.join("");
}

// ---------------------------------------------------------------------------
// CSS 规则树
// ---------------------------------------------------------------------------

export interface CssRule {
  /** 完整源片段（该规则覆盖的原文） */
  css: string;
  selector: string;
  /** 声明体在 `css` 内的起止（`{` 后到 `}` 前；语句规则 end=分号位置） */
  start: number;
  end: number;
  children: CssRule[];
  /** @media/@supports 等条件组 */
  group: boolean;
  /** `@layer x;` 这类语句规则 */
  statement: boolean;
}

function createRule(css: string, selectorStart: number, opening: number): CssRule {
  return {
    css,
    selector: css.slice(selectorStart, opening).trim(),
    start: opening + 1,
    end: opening + 1,
    children: [],
    group: false,
    statement: false,
  };
}

const NESTING_LIMIT = 1024;

/** 扫一遍花括号建规则树（Python `_css_rule_tree`），引号/转义/括号感知 */
export function cssRuleTree(css: string): CssRule[] {
  const roots: CssRule[] = [];
  const stack: CssRule[] = [];
  const nodes: CssRule[] = [];
  const starts: number[] = [0];
  let quote = "";
  let escaped = false;
  let parentheses = 0;
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      parentheses += 1;
    } else if (char === ")") {
      parentheses = Math.max(0, parentheses - 1);
    } else if (char === "{" && parentheses === 0) {
      if (stack.length >= NESTING_LIMIT) {
        throw new Error("diagram CSS nesting exceeds the supported limit of 1024 blocks");
      }
      const rule = createRule(css, starts[starts.length - 1], index);
      (stack.length > 0 ? stack[stack.length - 1].children : roots).push(rule);
      nodes.push(rule);
      stack.push(rule);
      starts.push(index + 1);
    } else if (char === "}" && parentheses === 0) {
      if (stack.length > 0) {
        const closed = stack.pop();
        if (closed) closed.end = index;
        starts.pop();
      }
      starts[starts.length - 1] = index + 1;
    } else if (char === ";" && parentheses === 0) {
      const selector = css.slice(starts[starts.length - 1], index).trim();
      if (/^@layer\b/i.test(selector)) {
        const rule = createRule(css, starts[starts.length - 1], index);
        rule.statement = true;
        rule.end = index;
        (stack.length > 0 ? stack[stack.length - 1].children : roots).push(rule);
        nodes.push(rule);
      }
      starts[starts.length - 1] = index + 1;
    }
  }
  if (stack.length > 0 || quote) {
    throw new Error("diagram CSS has an unclosed rule or string");
  }
  const isKeyframesOrFontFace = (selector: string): boolean =>
    /^@(?:(?:-webkit-)?keyframes|font-face)\b/i.test(selector);
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const rule = nodes[index];
    const selector = rule.selector;
    if (!rule.statement && selector.startsWith("@") && !isKeyframesOrFontFace(selector)) {
      rule.group =
        /^@(?:media|supports|layer|container)\b/i.test(selector) ||
        rule.children.some(
          (child) =>
            !child.selector.startsWith("@") ||
            child.group ||
            child.statement ||
            isKeyframesOrFontFace(child.selector),
        );
    }
  }
  return roots;
}

/** 先序展开：条件组内层规则随后跟出（Python `_css_rule_nodes`） */
export function* cssRuleNodes(rules: readonly CssRule[]): Generator<CssRule> {
  const pending: CssRule[] = [...rules].reverse();
  while (pending.length > 0) {
    const rule = pending.pop();
    if (!rule) continue;
    yield rule;
    if (rule.group) pending.push(...[...rule.children].reverse());
  }
}

/** 收集 `@keyframes` 名字并给出前缀化新名 */
export function keyframeNames(rules: readonly CssRule[], rootId: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const rule of cssRuleNodes(rules)) {
    const match = rule.selector.match(/^@(?:-webkit-)?keyframes\s+([\s\S]+)$/i);
    if (!match) continue;
    let name = match[1].trim();
    if ((name.startsWith('"') || name.startsWith("'")) && name.length > 1 && name.endsWith(name[0])) {
      name = name.slice(1, -1);
    }
    if (!/^[A-Za-z_][\w-]*$/.test(name)) {
      throw new Error(`unsupported CSS keyframe name in SVG export: ${rule.selector}`);
    }
    names.set(name, `${rootId}-${name}`);
  }
  return names;
}

// ---------------------------------------------------------------------------
// 声明级工具
// ---------------------------------------------------------------------------

/** 按分隔符切分，跳过字符串/注释/函数/花括号块内的分隔符 */
export function cssSegments(text: string, separator: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  let parentheses = 0;
  let braces = 0;
  let quote = "";
  let escaped = false;
  let comment = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (comment) {
      if (text.startsWith("*/", index)) {
        comment = false;
        index += 1;
      }
    } else if (escaped) {
      escaped = false;
    } else if (char === "\\") {
      escaped = true;
    } else if (quote) {
      if (char === quote) quote = "";
    } else if (text.startsWith("/*", index)) {
      comment = true;
      index += 1;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      parentheses += 1;
    } else if (char === ")") {
      parentheses = Math.max(0, parentheses - 1);
    } else if (char === "{" && parentheses === 0) {
      braces += 1;
    } else if (char === "}" && parentheses === 0) {
      braces = Math.max(0, braces - 1);
    } else if (char === separator && parentheses === 0 && braces === 0) {
      pieces.push(text.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  pieces.push(text.slice(start));
  return pieces;
}

const ANIMATION_KEYWORDS = new Set([
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
  "infinite",
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
  "none",
  "forwards",
  "backwards",
  "both",
  "running",
  "paused",
]);

const CSS_WIDE_KEYWORDS = new Set(["none", "inherit", "initial", "unset", "revert", "revert-layer"]);

/** 把 `animation` 值里的 keyframe 名换成前缀化新名（Python `_animation_component`） */
export function animationComponent(value: string, names: Map<string, string>, shorthand: boolean): string {
  let depth = 0;
  const replacements: [number, number, string][] = [];
  let foundName = false;
  let variable = false;
  ANIMATION_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANIMATION_TOKEN_RE.exec(value)) !== null) {
    const token = match[0];
    const tokenStart = match.index;
    const tokenEnd = tokenStart + token.length;
    if (token === "(") depth += 1;
    else if (token === ")") depth -= 1;
    else if (depth === 0 && !token.startsWith("/*")) {
      const quote = token[0] === '"' || token[0] === "'" ? token[0] : "";
      const name = quote ? token.slice(1, -1) : token;
      const isFunction = !quote && /^\s*\(/.test(value.slice(tokenEnd));
      variable = variable || (isFunction && name.toLowerCase() === "var");
      if (isFunction || (!quote && name.toLowerCase() === "important" && /!\s*$/.test(value.slice(0, tokenStart)))) {
        continue;
      }
      if (!quote && CSS_WIDE_KEYWORDS.has(name.toLowerCase())) continue;
      if (names.has(name)) {
        if (shorthand && !quote && ANIMATION_KEYWORDS.has(name.toLowerCase())) {
          throw new Error("ambiguous CSS animation name in SVG export; use animation-name");
        }
        replacements.push([tokenStart, tokenEnd, `${quote}${names.get(name)}${quote}`]);
        foundName = true;
      }
    }
  }
  if (stripCssComments(value).includes("\\") || (variable && !foundName)) {
    throw new Error("unresolved CSS animation name in SVG export");
  }
  for (const [start, end, replacement] of replacements.reverse()) {
    value = value.slice(0, start) + replacement + value.slice(end);
  }
  return value;
}

/** 属性名比较用的小写化（保留原拼写输出） */
export function animationProperty(prop: string): string {
  const decoded = decodedCssUrlFragment(stripCssComments(prop).trim()).toLowerCase();
  return decoded.startsWith("-webkit-") ? decoded.slice("-webkit-".length) : decoded;
}

const ANIMATION_ESCAPE_SRC = String.raw`\\(?:[0-9a-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f])`;
const ANIMATION_PROPERTY_TOKENS_RE = new RegExp(
  `"(?:\\\\[\\s\\S]|[^"\\\\])*"|'(?:\\\\[\\s\\S]|[^'\\\\])*'|\\\\[\\s\\S]|\\/\\*[\\s\\S]*?\\*\\/|(?:^|[;{])\\s*(?<prop>(?:${ANIMATION_ESCAPE_SRC}|[\\w-])+)\\s*:`,
  "gs",
);

/** 样式块里是否直接写了 animation / animation-name 声明 */
export function hasAnimationProperty(css: string): boolean {
  let match: RegExpExecArray | null;
  ANIMATION_PROPERTY_TOKENS_RE.lastIndex = 0;
  while ((match = ANIMATION_PROPERTY_TOKENS_RE.exec(css)) !== null) {
    const prop = match.groups?.prop;
    if (prop !== undefined) {
      const key = animationProperty(prop);
      if (key === "animation" || key === "animation-name") return true;
    }
  }
  return false;
}

/** 只重写 animation / animation-name 的值（Python `_animation_declarations`） */
export function animationDeclarations(body: string, names: Map<string, string>): string {
  if (names.size === 0) return body;
  const segments = cssSegments(body, ";");
  for (let index = 0; index < segments.length; index += 1) {
    const parts = cssSegments(segments[index], ":");
    const prop = parts[0];
    const colon = parts.length > 1 ? ":" : "";
    const value = parts.slice(1).join(":");
    const key = animationProperty(prop);
    if (colon && (key === "animation" || key === "animation-name")) {
      const rewritten = cssSegments(value, ",")
        .map((part) => animationComponent(part, names, key === "animation"))
        .join(",");
      segments[index] = prop + colon + rewritten;
    }
  }
  return segments.join(";");
}

// ---------------------------------------------------------------------------
// SVG 内联 style 属性的动画改名
// ---------------------------------------------------------------------------

/** Python `html.unescape` 的受限版：仅处理终止的数字/命名引用 */
function decodeEntityReference(raw: string): string {
  if (raw.startsWith("&#")) {
    const body = raw.slice(2, -1);
    const hex = body.startsWith("x") || body.startsWith("X");
    const digits = (hex ? body.slice(1) : body).replace(/^0+/, "") || "0";
    if (digits.length > 8) return "\ufffd";
    const code = Number.parseInt(digits, hex ? 16 : 10);
    if (!Number.isFinite(code)) return "\ufffd";
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return "\ufffd";
    if (code >= 0x80 && code <= 0x9f) return C1_REMAP[code] ?? String.fromCodePoint(code);
    return String.fromCodePoint(code);
  }
  return HTML5_ENTITIES[raw.slice(1)] ?? raw;
}

/** Python `html.unescape` 对 C1 控制区的 windows-1252 重映射 */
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

const TERMINATED_REF_RE = /&(?:#(?:[xX][0-9A-Fa-f]+|[0-9]+)|[A-Za-z][A-Za-z0-9]+);/g;

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;");
}

/** 元素上的 `style="animation: …"` 同步改名（Python `namespace_inline_animations`） */
export function namespaceInlineAnimations(svg: string, names: Map<string, string>): string {
  if (names.size === 0) return svg;
  for (const block of matchStyleBlocks(svg)) {
    const stripped = stripCssComments(block);
    if (/@(?:-webkit-)?keyframes\b/i.test(stripped) || hasAnimationProperty(stripped)) {
      throw new Error("unsupported SVG-local animation stylesheet in SVG export");
    }
  }

  return rewriteStartTags(svg, (match) => {
    const tag = match[1];
    const attrs = match[2] ?? "";
    const end = match[3] ?? "";
    const rewritten = attrs.replace(TAG_ATTR_RE, (whole: string, space: string, key: string, equals?: string, value?: string) => {
      if (key !== "style" || value === undefined) return whole;
      const quote = value[0];
      if (quote !== '"' && quote !== "'") return whole;
      const decoded = value.slice(1, -1).replace(TERMINATED_REF_RE, decodeEntityReference);
      const declarations = animationDeclarations(decoded, names);
      const encoded = escapeXmlText(declarations);
      return `${space}${key}${equals ?? ""}${quote}${encoded}${quote}`;
    });
    return `<${tag}${rewritten}${end}>`;
  });
}

function matchStyleBlocks(svg: string): string[] {
  return [...svg.matchAll(/<style\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]);
}

// ---------------------------------------------------------------------------
// 叶子规则 → 作用域化 CSS 文本
// ---------------------------------------------------------------------------

function isCustomPropertySelector(selector: string): boolean {
  return /^--[\w-]+\s*:$/.test(stripCssComments(selector).trim());
}

interface DiagramLeafOptions {
  rootId: string;
  names: Map<string, string>;
  originalRootId: string;
  systemFonts: boolean;
  warnings?: string[];
}

function diagramCssLeaf(rule: CssRule, options: DiagramLeafOptions): string {
  const { rootId, names, originalRootId, systemFonts, warnings } = options;
  const kept: string[] = [];
  const selector = rule.selector.trim();
  if (rule.statement) return escapeCssForXml(`${selector};`);
  const body = rule.css.slice(rule.start, rule.end).trim();
  if (!selector || !body) return "";
  if (/^@(?:-webkit-)?keyframes\b/i.test(selector)) {
    const spaceAt = selector.lastIndexOf(" ");
    const prefix = selector.slice(0, spaceAt);
    const rawName = selector.slice(spaceAt + 1);
    const quote = rawName[0] === '"' || rawName[0] === "'" ? rawName[0] : "";
    const original = quote ? rawName.slice(1, -1) : rawName;
    const renamed = names.get(original);
    if (renamed === undefined) {
      throw new Error(`unresolved CSS animation name in SVG export: ${selector}`);
    }
    kept.push(escapeCssForXml(`${prefix} ${quote}${renamed}${quote} { ${body} }`));
    return kept.join("\n      ");
  }
  if (/^@font-face\b/i.test(selector)) {
    if (!systemFonts) kept.push(escapeCssForXml(`${selector} { ${body} }`));
    return kept.join("\n      ");
  }
  if (selector.startsWith("@")) {
    warnings?.push(`warning: dropping unsupported CSS block in SVG export: ${selector}`);
    return kept.join("\n      ");
  }
  let scoped = selector;
  if (originalRootId) scoped = retargetRootSelector(scoped, originalRootId, rootId);
  scoped = scoped.trim();
  // 嵌套 CSS 块作为文本携带，声明级改名覆盖不到 → 有动画时宁可拒绝
  if (names.size > 0) {
    const pendingNested: CssRule[] = [...rule.children];
    if (rule.children.some((child) => !isCustomPropertySelector(child.selector))) {
      pendingNested.push(rule);
    }
    while (pendingNested.length > 0) {
      const nested = pendingNested.pop();
      if (nested === undefined) continue;
      if (isCustomPropertySelector(nested.selector)) continue;
      pendingNested.push(...nested.children);
      const segments: string[] = [];
      const isSelf = nested === rule;
      let cursor = isSelf && nested.children.length > 0 ? nested.children[0].end + 1 : nested.start;
      const children = isSelf ? nested.children.slice(1) : nested.children;
      for (const child of children) {
        segments.push(...cssSegments(nested.css.slice(cursor, child.start - 1), ";").slice(0, -1));
        cursor = child.end + 1;
      }
      segments.push(...cssSegments(nested.css.slice(cursor, nested.end), ";"));
      for (const segment of segments) {
        const parts = cssSegments(segment, ":");
        const key = animationProperty(parts[0]);
        if (parts.length > 1 && (key === "animation" || key === "animation-name")) {
          throw new Error("unsupported nested CSS animation declaration in SVG export");
        }
      }
    }
  }
  const withAnimations = animationDeclarations(body, names);
  const inherited = bodyInheritedCss(scoped, withAnimations, rootId);
  if (inherited) kept.push(escapeCssForXml(inherited));
  if (isChromeSelector(scoped)) return kept.join("\n      ");
  kept.push(escapeCssForXml(`${scopeSelector(scoped, rootId)} { ${withAnimations} }`));
  return kept.join("\n      ");
}

/** 生成整棵树的 CSS 输出（Python `_diagram_css_rules`） */
export function diagramCssRules(
  rules: readonly CssRule[],
  rootId: string,
  names: Map<string, string>,
  originalRootId = "",
  systemFonts = false,
  warnings?: string[],
): string {
  const nodes = [...cssRuleNodes(rules)];
  const ordinary = new Map<CssRule, boolean>();
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const rule = nodes[index];
    ordinary.set(
      rule,
      rule.group
        ? rule.children.some((child) => ordinary.get(child) === true)
        : !rule.selector.startsWith("@"),
    );
  }
  for (const rule of nodes) {
    if (rule.group && ordinary.get(rule) === true && /^@scope\b/i.test(rule.selector)) {
      throw new Error("unsupported CSS scope with paint rules in SVG export; move paint outside @scope");
    }
  }
  const options: DiagramLeafOptions = { rootId, names, originalRootId, systemFonts, warnings };
  const leaves = new Map<CssRule, string>();
  for (const rule of nodes) {
    if (!rule.group) leaves.set(rule, diagramCssLeaf(rule, options));
  }
  const retained = new Map<CssRule, boolean>();
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const rule = nodes[index];
    retained.set(
      rule,
      rule.group
        ? rule.children.some((child) => retained.get(child) === true)
        : (leaves.get(rule) ?? "").length > 0,
    );
  }
  const output: string[] = [];

  const siblings = (items: readonly CssRule[]): [CssRule, string][] => {
    const keptRules = items.filter((rule) => retained.get(rule) === true);
    const listed: [CssRule, string][] = keptRules.map((rule, order) => [
      rule,
      order === 0 ? "" : "\n      ",
    ]);
    return listed.reverse();
  };

  const pending: ([CssRule, string] | string)[] = siblings(rules);
  while (pending.length > 0) {
    const item = pending.pop();
    if (item === undefined) continue;
    if (typeof item === "string") {
      output.push(item);
      continue;
    }
    const [rule, separator] = item;
    output.push(separator);
    if (rule.group) {
      output.push(`${escapeCssForXml(rule.selector)} {\n`);
      pending.push("\n}");
      pending.push(...siblings(rule.children));
    } else {
      output.push(leaves.get(rule) ?? "");
    }
  }
  return output.join("");
}

/** 从 HTML 收集并解析全部 <style> 块（SVG 内的先剥 CDATA） */
export function htmlCssRules(html: string): CssRule[] {
  const rules: CssRule[] = [];
  for (const { token, inSvg, bodyEnd } of htmlTokens(html)) {
    const name = token.rawTag.toLowerCase();
    if (name !== "style" || token.close) continue;
    let block = html.slice(token.end, bodyEnd);
    if (inSvg) block = block.replace(CDATA_RE, (_whole: string, inner: string) => inner);
    rules.push(...cssRuleTree(stripCssComments(block)));
  }
  return rules;
}

/** 一步到位：HTML 的图表 CSS → 作用域化文本（Python `diagram_css_from_html`） */
export function diagramCssFromHtml(
  html: string,
  rootId: string,
  originalRootId = "",
  systemFonts = false,
  warnings?: string[],
): string {
  const rules = htmlCssRules(html);
  return diagramCssRules(rules, rootId, keyframeNames(rules, rootId), originalRootId, systemFonts, warnings);
}

// ---------------------------------------------------------------------------
// 根标签处理（viewBox / xmlns / id）
// ---------------------------------------------------------------------------

function rootAttrs(svg: string): { name: string; attrs: string; end: string } | null {
  START_TAG_RE.lastIndex = 0;
  const match = START_TAG_RE.exec(svg);
  if (!match || match.index !== 0) return null;
  return { name: match[1], attrs: match[2] ?? "", end: match[3] ?? "" };
}

/** 校验 viewBox 存在且为四个有限数、宽高为正；缺失或非法直接抛错（不猜） */
export function ensureViewbox(svg: string): void {
  const root = rootAttrs(svg);
  let raw: string | null = null;
  if (root && root.name.toLowerCase() === "svg") {
    for (const attr of root.attrs.matchAll(TAG_ATTR_RE)) {
      if (attr[2] === "viewBox") {
        raw = attr[4] ?? null;
        break;
      }
    }
  }
  if (raw === null) throw new Error("SVG is missing a viewBox; refuse to guess");
  const value = decodeXmlReferences(
    raw.length > 1 && (raw[0] === '"' || raw[0] === "'") ? raw.slice(1, -1) : raw,
  ).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  const number = "[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?";
  const separator = "(?:[ \\t\\r\\n]*,[ \\t\\r\\n]*|[ \\t\\r\\n]+)";
  const parsed = new RegExp(`^(${number})${separator}(${number})${separator}(${number})${separator}(${number})$`).exec(value);
  if (!parsed) throw new Error("SVG viewBox must contain four finite numbers");
  const coordinates = [parsed[1], parsed[2], parsed[3], parsed[4]].map((token) => Number.parseFloat(token));
  if (coordinates.some((token) => !Number.isFinite(token)) || Math.min(coordinates[2], coordinates[3]) <= 0) {
    throw new Error("SVG viewBox must be finite with positive width and height");
  }
}

const SVG_XMLNS = "http://www.w3.org/2000/svg";

/** 校验/补写根 xmlns；存在但值不对时抛错 */
export function ensureXmlns(svg: string): string {
  const root = rootAttrs(svg);
  if (!root || root.name !== "svg") throw new Error("cannot identify SVG root namespace");
  for (const attr of root.attrs.matchAll(TAG_ATTR_RE)) {
    if (attr[2] === "xmlns") {
      const value = attr[4];
      if (value !== undefined && decodeXmlReferences(value.slice(1, -1)) === SVG_XMLNS) return svg;
      throw new Error("SVG root namespace must be http://www.w3.org/2000/svg");
    }
  }
  return svg.replace(/<svg\b/, `<svg xmlns="${SVG_XMLNS}"`);
}

/** 把作用域 ID 放到根的 id 属性上，保留其他属性与原引号风格 */
export function setRootId(svg: string, rootId: string): string {
  const root = rootAttrs(svg);
  if (!root) throw new Error("cannot identify SVG root namespace");
  const { name, attrs, end } = root;
  let replaced = false;
  const rewritten = attrs.replace(TAG_ATTR_RE, (whole: string, space: string, key: string) => {
    if (key !== "id") return whole;
    replaced = true;
    return `${space}id="${rootId}"`;
  });
  const finalAttrs = replaced ? rewritten : `${rewritten} id="${rootId}"`;
  const openLength = `<${name}${attrs}${end}>`.length;
  return `<${name}${finalAttrs}${end}>` + svg.slice(openLength);
}

// ---------------------------------------------------------------------------
// <defs> 注入
// ---------------------------------------------------------------------------

/** 跳过根内前导的注释与 title/desc，新 defs 插到它们之后 */
export function leadingAccessibilityEnd(svg: string, pos: number): number {
  const token = /<!--[\s\S]*?-->|<title\b[^>]*>|<desc\b[^>]*>/gi;
  let current = pos;
  for (;;) {
    const leading = /^\s*/.exec(svg.slice(current));
    const nextPos = current + (leading ? leading[0].length : 0);
    const opening = matchAtStart(token, svg, nextPos);
    if (!opening) return current;
    if (opening[0].startsWith("<!--")) {
      current = opening.index + opening[0].length;
      continue;
    }
    const isTitle = opening[0].toLowerCase().startsWith("<title");
    const name = isTitle ? "title" : "desc";
    const endings = new RegExp(`<!--[\\s\\S]*?-->|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|</${name}\\s*>`, "gi");
    let close: RegExpExecArray | null = null;
    let scan = opening.index + opening[0].length;
    for (;;) {
      endings.lastIndex = scan;
      const found = endings.exec(svg);
      if (!found) break;
      if (found[0].startsWith("</")) {
        close = found;
        break;
      }
      scan = found.index + found[0].length;
    }
    if (!close) return current;
    current = close.index + close[0].length;
  }
}

/** 保证恰好一个 <defs>，并把 字体 @import + 图表 CSS 的 <style> 放进去 */
export function mergeStyleIntoDefs(svg: string, styleCss: string, systemFonts = false): string {
  const parts: string[] = systemFonts ? [] : [GOOGLE_FONTS_IMPORT];
  if (styleCss.trim()) parts.push(styleCss.trim());
  if (parts.length === 0) return svg;
  const styleTag = `<style>${parts.join("\n      ")}</style>`;

  const defsMatch = /<defs\b[^>]*>/i.exec(svg);
  if (defsMatch) {
    const insertAt = defsMatch.index + defsMatch[0].length;
    return svg.slice(0, insertAt) + `\n      ${styleTag}` + svg.slice(insertAt);
  }
  const openMatch = /^<svg\b[^>]*>/i.exec(svg);
  if (!openMatch) throw new Error("cannot identify SVG root namespace");
  const insertAt = leadingAccessibilityEnd(svg, openMatch[0].length);
  return svg.slice(0, insertAt) + `\n  <defs>\n      ${styleTag}\n  </defs>` + svg.slice(insertAt);
}

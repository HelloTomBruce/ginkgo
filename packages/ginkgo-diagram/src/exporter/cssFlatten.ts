/**
 * @ginkgolab/diagram - CSS 展平器（兼容模式 / PNG 光栅化前置）
 *
 * 背景：sharp 的 SVG 渲染器是 librsvg——对 `<defs><style>` 内的 class 选择器
 * 支持不完整、完全不支持 CSS 变量（var()）与 @import 字体。本包导出的 SVG
 * 把全部颜色承载在 class 规则里（元素只有 class、没有 fill 属性），librsvg
 * 渲染即整图纯黑（实测：RGB 通道 mean=0 / stdev=0）。
 *
 * 展平：按浏览器级联语义把规则计算到每个元素的 inline style：
 *   - specificity 排序（ids, classes+attrs, tags 三元组，同分按源序）；
 *   - 选择器匹配（右到左）：tag / .class / #id / [attr] / [attr=v]，
 *     组合器支持后代（空格）与直接子级（>）；邻接/通用兄弟（+/~）保守跳过
 *     该条 selector（宁缺勿错——缺了回落默认黑，错了会错着色，两者都不理想，
 *     但图表 CSS 惯用法几乎不出 +/~）；
 *   - 继承：fill / stroke / stroke-width / fill-opacity / stroke-opacity /
 *     color / font-* / text-anchor / letter-spacing / word-spacing 按 SVG
 *     规范从父级 computed 传递（opacity 不继承）；
 *   - var() 展开：自定义属性沿祖先链解析（含根定义），最多 4 轮到不动点；
 *   - 丢弃：@keyframes / @font-face / animation* / transition*（PNG 静态帧
 *     无意义）、`prefers-color-scheme: dark` 组（默认取浅色基准；
 *     {@link CssFlattenOptions.preferDark} 可选深色基准）；
 *   - 跳过 `@import url(...)` / `@layer ns;` 等无块语句（分号即结尾，
 *     不得吞掉后续首个块规则的 `{`——否则 var() 定义丢失、librsvg 渲染黑块）。
 *
 * 展平后删除承载的 `<style>` 块（连同 @import 网络字体引用），
 * 产物即「兼容模式 SVG」：librsvg / Office 旧版 / 图片查看器均可正确着色。
 */

import { START_TAG_RE, TAG_ATTR_RE } from "./xml";
import { NESTING_LIMIT, cssSegments, matchAtStart, stripCssComments } from "./css";

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

type Declarations = [string, string][];

interface Compound {
  tag: string | null;
  classes: string[];
  ids: string[];
  /** [name, value | null（仅存在性）] */
  attrs: [string, string | null][];
}

// ---------------------------------------------------------------------------
// 选择器解析与匹配
// ---------------------------------------------------------------------------

const COMPOUND_RE =
  /^(\*|[A-Za-z][\w-]*|\*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/;

function parseCompound(text: string): Compound | null {
  const match = COMPOUND_RE.exec(text.trim());
  if (!match) return null;
  const tag = match[1] && match[1] !== "*" ? match[1] : null;
  const rest = match[2] ?? "";
  const compound: Compound = { tag, classes: [], ids: [], attrs: [] };
  const attrRe = /\[([^\]=]+)(?:="([^"]*)"|='([^']*)'|=([^\]]+))?\]/g;
  let withoutAttrs = rest.replace(attrRe, (_whole, name: string, dq?: string, sq?: string, bare?: string) => {
    compound.attrs.push([name.trim(), dq ?? sq ?? bare ?? null]);
    return "";
  });
  withoutAttrs = withoutAttrs.replace(/\\"/g, '"');
  for (const piece of withoutAttrs.split(/(?=[.#])/)) {
    if (!piece) continue;
    if (piece.startsWith(".")) compound.classes.push(piece.slice(1));
    else if (piece.startsWith("#")) compound.ids.push(piece.slice(1));
    else return null; // 不认识的片段，保守拒绝整个 compound
  }
  return compound;
}

/** 一条复选择器：parts 从左到右（祖先……目标），combinators 长度 = parts-1 */
interface ComplexSelector {
  parts: Compound[];
  combinators: ("descendant" | "child")[];
  specificity: [number, number, number];
  /** 含 +/~ 等不支持的组合器 → 整条放弃 */
  unsupported: boolean;
}

function specificityOf(compound: Compound): [number, number, number] {
  return [
    compound.ids.length,
    compound.classes.length + compound.attrs.length,
    compound.tag ? 1 : 0,
  ];
}

function parseComplexSelector(selector: string): ComplexSelector {
  // 拆组合器（保留引号内的空格——属性值里可能有空格，先摘除属性再拆）
  const parts: Compound[] = [];
  const combinators: ("descendant" | "child")[] = [];
  let unsupported = false;
  const spec: [number, number, number] = [0, 0, 0];

  // 属性选择器内的空格会干扰按空白拆分：先归一化（把 [..] 里的空白换成占位）
  const placeholder = "\u0000";
  const guarded = selector.replace(/\[[^\]]*\]/g, (attr) => attr.replace(/\s+/g, placeholder));
  const tokens = guarded.split(/\s*(>)\s*|\s+/).filter((t) => t !== "" && t !== undefined);
  let expectCompound = true;
  for (const token of tokens) {
    if (token === ">") {
      combinators.push("child");
      expectCompound = true;
      continue;
    }
    if (!expectCompound) combinators.push("descendant");
    const compound = parseCompound(token.replace(new RegExp(placeholder, "g"), " "));
    if (!compound) {
      unsupported = true;
      return { parts: [], combinators: [], specificity: [0, 0, 0], unsupported: true };
    }
    parts.push(compound);
    const sp = specificityOf(compound);
    spec[0] += sp[0];
    spec[1] += sp[1];
    spec[2] += sp[2];
    expectCompound = false;
  }
  if (parts.length === 0) unsupported = true;
  return { parts, combinators, specificity: spec, unsupported };
}

/** 元素信息（扫描时维护） */
interface ElementInfo {
  tag: string;
  classes: Set<string>;
  id: string | null;
  attrs: Map<string, string>;
  parent: ElementInfo | null;
  /** 自身 style 属性声明（内联优先级最高） */
  inline: Declarations;
  /** 可继承属性的有效计算值（含祖先继承） */
  inherited: Map<string, string>;
  /** 自定义变量（自身及祖先定义的并集） */
  vars: Map<string, string>;
}

function matchCompound(el: ElementInfo, compound: Compound): boolean {
  if (compound.tag !== null && compound.tag !== "*" && el.tag !== compound.tag) return false;
  for (const cls of compound.classes) {
    if (!el.classes.has(cls)) return false;
  }
  for (const id of compound.ids) {
    if (el.id !== id) return false;
  }
  for (const [name, expected] of compound.attrs) {
    const actual = el.attrs.get(name.toLowerCase());
    if (actual === undefined) return false;
    if (expected !== null && actual.trim() !== expected.trim()) return false;
  }
  return true;
}

/** 右到左匹配复选择器；+/~ 已在解析期标记 unsupported */
function matchComplex(el: ElementInfo, selector: ComplexSelector): boolean {
  if (selector.unsupported) return false;
  const { parts, combinators } = selector;
  let current: ElementInfo | null = el;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (current === null || !matchCompound(current, parts[i])) return false;
    if (i === 0) break;
    const comb = combinators[i - 1];
    if (comb === "child") {
      current = current.parent;
    } else {
      current = current.parent;
      // descendant：沿父链找任一匹配
      while (current !== null && !matchCompound(current, parts[i - 1])) {
        current = current.parent;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// 声明处理
// ---------------------------------------------------------------------------

const ANIMATION_DECL_RE = /^(animation|animation-name|transition)\b/i;

/** 允许做属性级 var() 展开的 SVG 呈现属性（href 等语义属性绝不替换） */
const PAINT_ATTRIBUTES = new Set([
  "fill",
  "stroke",
  "stop-color",
  "flood-color",
  "color",
  "stroke-width",
  "stroke-opacity",
  "fill-opacity",
  "opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
]);

function parseDeclarations(body: string): Declarations {
  const out: Declarations = [];
  for (const segment of cssSegments(body, ";")) {
    const parts = cssSegments(segment, ":");
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    const value = parts.slice(1).join(":").trim();
    if (name && value) out.push([name, value]);
  }
  return out;
}

const INHERITED_PROPERTIES = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "fill-opacity",
  "stroke-opacity",
  "color",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "text-anchor",
  "letter-spacing",
  "word-spacing",
  "white-space",
  "xml:space",
]);

/** var(--x, fallback) 展开：从元素 vars 表解析，最多 4 轮到不动点 */
function expandVars(value: string, vars: Map<string, string>): string {
  let current = value;
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    current = current.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g, (_whole, name: string, fallback?: string) => {
      changed = true;
      const resolved = vars.get(name);
      if (resolved !== undefined) return resolved;
      return fallback !== undefined ? fallback.trim() : "";
    });
    if (!changed) break;
  }
  return current;
}

/** 只保留 SVG 呈现属性与可继承文本属性（display 等布局属性保留原样输出亦可） */
function isRelevantDeclaration(name: string): boolean {
  if (ANIMATION_DECL_RE.test(name)) return false;
  if (name.startsWith("--")) return false; // 自定义属性不进 inline style
  return true;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

export interface CssFlattenOptions {
  /** `prefers-color-scheme` 条件组取深色基准（默认浅色） */
  preferDark?: boolean;
  /** 收集被丢弃的规则警告（诊断） */
  warnings?: string[];
}

interface ParsedRule {
  selector: ComplexSelector;
  rawSelector: string;
  declarations: Declarations;
  specificity: [number, number, number];
  order: number;
}

const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/** 从 style 块文本提取展平用规则集（跳过 @keyframes/@font-face；media 组按基准取舍） */
function collectRules(styleText: string, options: CssFlattenOptions, warnings?: string[]): ParsedRule[] {
  const rules: ParsedRule[] = [];
  let order = 0;
  const eatRules = (sheet: string, nesting = 0): void => {
    // @media/@supports 递归剥壳深度上限（与 cssRuleTree 共享 NESTING_LIMIT）
    if (nesting > NESTING_LIMIT) {
      throw new Error(`diagram CSS nesting exceeds the supported limit of ${NESTING_LIMIT} blocks`);
    }
    // 逐条扫 `selector { body }`；@media/@supports 整块剥壳（括号配对）
    let pos = 0;
    for (;;) {
      const open = sheet.indexOf("{", pos);
      if (open === -1) break;
      const selector = sheet.slice(pos, open).trim();
      if (selector.startsWith("@")) {
        // 无块语句（@import url(...); / @layer ns;）：分号即规则结尾。
        // 必须在碰到任何块规则前处理——否则首个 "{" 属于下一条规则，
        // 语句连同那条规则一起被吞（典型受害者为 #slug-root 自定义属性，
        // 丢失后 var() 展开为空、fill 被丢弃，librsvg 渲染成黑块）。
        const statementEnd = selector.lastIndexOf(";");
        if (statementEnd !== -1) {
          pos += statementEnd + 1;
          continue;
        }
        const at = selector.slice(1).split(/\s*\{/)[0].toLowerCase();
        const isMedia = at.startsWith("media");
        const isSupports = at.startsWith("supports");
        const isLayer = at.startsWith("layer");
        const isKeyframes = at.includes("keyframes");
        const isFontFace = at === "font-face";
        if (isKeyframes || isFontFace) {
          warnings?.push(`css-flatten: 丢弃 @${at} 块（静态渲染无意义）`);
          // 跳过配对块
          let depth = 1;
          let scan = open + 1;
          while (depth > 0 && scan < sheet.length) {
            if (sheet[scan] === "{") depth += 1;
            else if (sheet[scan] === "}") depth -= 1;
            scan += 1;
          }
          pos = scan;
          continue;
        }
        if (isMedia || isSupports || isLayer) {
          let depth = 1;
          let scan = open + 1;
          while (depth > 0 && scan < sheet.length) {
            if (sheet[scan] === "{") depth += 1;
            else if (sheet[scan] === "}") depth -= 1;
            scan += 1;
          }
          const inner = sheet.slice(open + 1, scan - 1);
          const darkQuery = /prefers-color-scheme\s*:\s*dark/i.test(selector);
          const lightQuery = /prefers-color-scheme\s*:\s*light/i.test(selector);
          const wantDark = options.preferDark === true;
          if (!isLayer && ((darkQuery && wantDark) || (lightQuery && !wantDark) || (!darkQuery && !lightQuery))) {
            eatRules(inner, nesting + 1);
          } else if (darkQuery || lightQuery) {
            warnings?.push(`css-flatten: 丢弃 @media ${selector.slice(1).trim()} 组（基准取${wantDark ? "深" : "浅"}色）`);
          }
          pos = scan;
          continue;
        }
        warnings?.push(`css-flatten: 丢弃不支持的 at 规则 ${selector.slice(0, 40)}`);
        pos = open + 1;
        continue;
      }
      // 普通规则：找配对 }
      let depth = 1;
      let scan = open + 1;
      while (depth > 0 && scan < sheet.length) {
        if (sheet[scan] === "{") depth += 1;
        else if (sheet[scan] === "}") depth -= 1;
        scan += 1;
      }
      const body = sheet.slice(open + 1, scan - 1);
      // 自定义属性（--x）必须保留：后续 rootVars / 元素 vars 收集依赖它们；
      // 注入 inline style 时才会被 isRelevantDeclaration 过滤
      const declarations = parseDeclarations(stripCssComments(body));
      for (const rawSelector of selector.split(",")) {
        const parsed = parseComplexSelector(rawSelector);
        if (parsed.unsupported) {
          warnings?.push(`css-flatten: 跳过不支持的选择器 ${rawSelector.trim().slice(0, 60)}`);
          continue;
        }
        rules.push({
          selector: parsed,
          rawSelector: rawSelector.trim(),
          declarations,
          specificity: parsed.specificity,
          order: order += 1,
        });
      }
      pos = scan;
    }
  };
  eatRules(styleText);
  return rules;
}

/**
 * 就地展平 SVG 的 `<style>` 规则为元素 inline style。
 * 输入是 {@link ./svg} `exportSvgDocument` 的产物（规则已 `#slug-root` 作用域化）。
 */
export function flattenSvgCss(svg: string, options: CssFlattenOptions = {}): string {
  const warnings = options.warnings;
  const styleBlocks = [...svg.matchAll(STYLE_BLOCK_RE)];
  if (styleBlocks.length === 0) return svg;
  const sheet = styleBlocks.map((match) => match[1]).join("\n");
  const rules = collectRules(stripCssComments(sheet), options, warnings);
  rules.sort((a, b) => {
    const sa = a.specificity;
    const sb = b.specificity;
    if (sa[0] !== sb[0]) return sa[0] - sb[0];
    if (sa[1] !== sb[1]) return sa[1] - sb[1];
    if (sa[2] !== sb[2]) return sa[2] - sb[2];
    return a.order - b.order;
  });

  // 根规则（#slug-root）的自定义属性 → 全局变量表
  const rootVars = new Map<string, string>();
  for (const rule of rules) {
    if (rule.selector.parts.length === 1 && rule.selector.parts[0].ids.length === 1) {
      for (const [name, value] of rule.declarations) {
        if (name.startsWith("--")) rootVars.set(name, value);
      }
    }
  }

  // 栈式扫描：对每个开始标签计算匹配声明并注入 style；结束后移除 style 块
  const out: string[] = [];
  const stack: ElementInfo[] = [];

  const scanText = (chunk: string): void => {
    out.push(chunk);
  };

  let cursor = 0;
  for (;;) {
    const lt = svg.indexOf("<", cursor);
    if (lt === -1) break;
    scanText(svg.slice(cursor, lt));
    cursor = lt;
    if (svg.startsWith("<!--", lt)) {
      const close = svg.indexOf("-->", lt);
      const stop = close === -1 ? svg.length : close + 3;
      scanText(svg.slice(lt, stop));
      cursor = stop;
      continue;
    }
    if (svg.startsWith("</", lt)) {
      const close = svg.indexOf(">", lt);
      const stop = close === -1 ? svg.length : close + 1;
      scanText(svg.slice(lt, stop));
      if (stack.length > 0) stack.pop();
      cursor = stop;
      continue;
    }
    const match = matchAtStart(START_TAG_RE, svg, lt);
    if (!match) {
      scanText("<");
      cursor = lt + 1;
      continue;
    }
    const tag = match[1];
    const attrsText = match[2] ?? "";
    const end = match[3] ?? "";
    const selfClosing = end.trim() === "/";
    const parent = stack[stack.length - 1] ?? null;

    const attrs = new Map<string, string>();
    let styleRaw = "";
    for (const attr of attrsText.matchAll(TAG_ATTR_RE)) {
      const name = (attr[2] ?? "").toLowerCase();
      const raw = attr[4];
      const value = raw === undefined ? "" : raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw;
      if (name === "style") styleRaw = value;
      else attrs.set(name, value);
    }

    const classes = new Set((attrs.get("class") ?? "").split(/\s+/).filter(Boolean));
    const el: ElementInfo = {
      tag,
      classes,
      id: attrs.get("id") ?? null,
      attrs,
      parent,
      inline: parseDeclarations(styleRaw),
      inherited: new Map(parent ? parent.inherited : []),
      vars: new Map(parent ? parent.vars : rootVars),
    };

    // 收集匹配声明（rules 已按 specificity 升序 → 后写胜）
    const applied: Declarations = [];
    for (const rule of rules) {
      if (!matchComplex(el, rule.selector)) continue;
      for (const [name, value] of rule.declarations) {
        if (name.startsWith("--")) {
          el.vars.set(name, value);
          continue;
        }
        applied.push([name, value]);
      }
    }
    // 继承起步 → 自身匹配 → 内联最高
    const merged: Declarations = [];
    for (const [name, value] of el.inherited) {
      if (INHERITED_PROPERTIES.has(name)) merged.push([name, value]);
    }
    merged.push(...applied);
    merged.push(...el.inline.map(([n, v]) => [n, v] as [string, string]));

    // 更新继承集（供子元素）
    el.inherited = new Map();
    for (const [name, value] of merged) {
      if (INHERITED_PROPERTIES.has(name)) el.inherited.set(name, value);
    }

    // 注入 inline style（var 展开）
    const flat: string[] = [];
    for (const [name, value] of merged) {
      if (!isRelevantDeclaration(name)) continue;
      const expanded = expandVars(value, el.vars).trim();
      if (expanded) flat.push(`${name}:${expanded}`);
    }
    // 属性值里的 var() 同样展开（模型可能写 stroke="var(--accent)"——librsvg 不支持）
    const attrOut = attrsText.replace(TAG_ATTR_RE, (whole, space: string, name: string, equals?: string, raw?: string) => {
      if (name.toLowerCase() === "style") return "";
      if (raw === undefined || !raw.includes("var(")) return whole;
      const attrName = name.toLowerCase();
      if (!PAINT_ATTRIBUTES.has(attrName)) {
        warnings?.push(`css-flatten: 属性 ${attrName} 含 var() 但不在呈现属性白名单，保持原样`);
        return whole;
      }
      const quote = raw[0];
      if (quote !== '"' && quote !== "'") return whole;
      const expanded = expandVars(raw.slice(1, -1), el.vars).trim();
      if (!expanded) return whole;
      return `${space}${name}${equals ?? ""}${quote}${expanded}${quote}`;
    });
    if (flat.length > 0) {
      out.push(`<${tag}${attrOut} style="${flat.join(";").replace(/"/g, "&quot;")}"${end}>`);
    } else {
      out.push(`<${tag}${attrOut}${end}>`);
    }
    cursor = match.index + match[0].length;
    if (!selfClosing) stack.push(el);
  }
  scanText(svg.slice(cursor));
  let flattened = out.join("");

  // 删除承载的 <style> 块（含 @import）；若 defs 因此为空且无其它内容则保留空 defs（无害）
  flattened = flattened.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "");
  return flattened;
}

// style 块内多段 var 引用的边界：cssSegments 已处理引号，属性值经 XML 转义——展平前的值可能含 &quot;，
// expandVars 不受影响；注入时统一 & 转义在 escapeCssForXml 已做过、此处仅补引号转义。

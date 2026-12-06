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
  matchAtStart,
  mergeStyleIntoDefs,
  namespaceInlineAnimations,
  selectorListParts,
  setRootId,
  stripCssComments,
} from "./css";
import { htmlUnescape } from "../entities";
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

// `htmlUnescape` 已收敛到顶层 `../entities`（单一事实来源）；此处保持 re-export，
// 供 parity 测试与既有导入面继续从 `./svg` 取用。
export { htmlUnescape };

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

  // <style> 块规则只取决于 svg 原文（第一趟 rewrite 是恒等计数趟，不改串），
  // 预提取一次；原实现会在每个带 rgba 的元素回调里重复整表扫描。
  const paintRules = styleBlocksOf(svg).flatMap((style) =>
    [...stripCssComments(style).matchAll(RULE_RE_ALL)].map((rule) => ({
      selector: rule[1],
      declaresFill: declaresProperty(decodedCssPropertyText(rule[2]), "fill"),
      declaresStroke: declaresProperty(decodedCssPropertyText(rule[2]), "stroke"),
    })),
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
      const stylesheetPaint = paintRules.some(
        (rule) =>
          (prop === "fill" ? rule.declaresFill : rule.declaresStroke) &&
          cssPaintMayTargetDescendants(rule.selector, [element, ...descendants]),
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
  // 用 sticky 局部克隆定位根标签：START_TAG_RE 是跨文件共享的 g 旗标正则，
  // 手动管理共享 lastIndex 极易在其他调用点漂移
  const opening = matchAtStart(START_TAG_RE, svg, 0);
  // sticky 克隆只在 pos=0 命中，非空即 index===0，无需再比对
  if (!opening) {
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

// ---------------------------------------------------------------------------
// 活动内容剥离（Stored-XSS 防线）
//
// 产物 SVG 会被应用内联进 deck.html 交付物，交付物会被用户下载后脱离 iframe
// 沙箱直接打开——平台红线（见 client/primitives 头注）是「工作区内容不落地
// 执行」。上游收尾层不做安全剥离，这里补齐三经典执行向量：
//   1. `<script>` 元素（含内容整体移除，无闭合时吞至文档尾）；
//   2. `on*` 事件属性（含 SMIL 的 onbegin/onend 等动画事件）；
//   3. href/xlink:href/src 上的 javascript: / vbscript: / data:text/html URI。
// 引号感知的栈式扫描只作用于标签属性区，注释与文本内容不改写（避免误伤正文
// 里出现的同名串）。PPTX 端（sharp/librsvg）本不执行脚本，剥离对双端同向无害。
// ---------------------------------------------------------------------------

/** link 类 URI 属性（仅这些承载可导航/可加载语义） */
const URI_ATTRS = new Set(["href", "xlink:href", "src"]);
const DANGEROUS_URI_RE = /^\s*(?:javascript|vbscript|data:text\/html)\b/i;

export function stripActiveContent(svg: string): string {
  const lowerSvg = svg.toLowerCase();
  const out: string[] = [];
  let cursor = 0;
  // `<script>` 开标签命中后置位：吞掉其后直至 `</script…>`（含）的全部内容
  let inScript = false;

  for (;;) {
    const lt = svg.indexOf("<", cursor);
    if (lt === -1) break;

    // script 丢弃态：开标签后的内容一并吞掉（pending 文本不落 out），
    // 直至 </script…>（含）；无闭合则吞至文档尾（残文不成元素）
    if (inScript) {
      const close = lowerSvg.indexOf("</script", lt);
      if (close === -1) {
        cursor = svg.length;
      } else {
        const gt = svg.indexOf(">", close);
        cursor = gt === -1 ? svg.length : gt + 1;
        inScript = false;
      }
      continue;
    }

    out.push(svg.slice(cursor, lt));
    cursor = lt;

    if (svg.startsWith("<!--", lt)) {
      const close = svg.indexOf("-->", lt);
      const stop = close === -1 ? svg.length : close + 3;
      out.push(svg.slice(lt, stop));
      cursor = stop;
      continue;
    }
    if (svg.startsWith("</", lt)) {
      const close = svg.indexOf(">", lt);
      const stop = close === -1 ? svg.length : close + 1;
      out.push(svg.slice(lt, stop));
      cursor = stop;
      continue;
    }

    const match = matchAtStart(START_TAG_RE, svg, lt);
    if (!match) {
      out.push("<");
      cursor = lt + 1;
      continue;
    }
    const tag = match[1].toLowerCase();
    const attrsText = match[2] ?? "";
    const end = match[3] ?? "";

    if (tag === "script") {
      // 自闭合 `<script/>` 无内容；普通开标签进入丢弃态
      if (end.trim() !== "/") inScript = true;
      cursor = lt + match[0].length;
      continue;
    }

    const cleanAttrs = attrsText.replace(
      TAG_ATTR_RE,
      (whole: string, _space: string, name: string, equals?: string, raw?: string) => {
        const lower = name.toLowerCase();
        // on* 事件属性：一律剥离
        if (lower.startsWith("on") && lower.length > 2) return "";
        // link 类属性的危险 scheme：剥离整个属性
        if (URI_ATTRS.has(lower) && equals !== undefined && raw !== undefined) {
          const value = raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw;
          if (DANGEROUS_URI_RE.test(value)) return "";
        }
        return whole;
      }
    );
    out.push(`<${tag}${cleanAttrs}${end}>`);
    cursor = lt + match[0].length;
  }
  out.push(svg.slice(cursor));
  return out.join("");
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
  // 活动内容剥离（Stored-XSS 防线，见上方说明）——展平之后、落盘前保证输出纯净
  svg = stripActiveContent(svg);
  const document = `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`;
  try {
    assertWellFormedXml(document);
  } catch (error) {
    throw new Error(`exported SVG is not well-formed XML: ${(error as Error).message}`);
  }
  return document;
}

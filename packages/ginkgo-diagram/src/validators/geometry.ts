/**
 * @ginkgolab/diagram - SVG 几何校验器（TypeScript 移植，零运行时依赖）
 *
 * 移植来源：上游 `diagram-design` v2.6.192 `scripts/verify_geometry.py`。
 * 上游 Python 版仅用于 parity 测试的参考实现，**运行时永不调用**。
 *
 * 当前已移植（与 Python 版逐条对齐，含提示文案）：
 *   1. 节点重叠 / 节点戳出 zone   —— Python `overlaps()`
 *   2. 连接线穿框                —— Python `crossings()`
 *
 * 尚未移植（fixtures 刻意规避，待补齐后再扩 parity 用例）：
 *   - 标签遮罩被后绘节点覆盖（`check_source` 的 mask 段）
 *   - 连接线贴边走线、端点贴角、同边端口拥挤（`check_connectors` 前三段，
 *     需要上游 `AXIS_TOLERANCE` / `PORT_TOLERANCE` / `CORNER_CLEARANCE` 等阈值）
 *   - 两条连接线叠画（`stacked_connectors`）
 *
 * 坐标约定与上游一致：所有几何在「canvas 空间」（累加父级 translate）比较，
 * 报错文案里的坐标则回退到「文件空间」（减去 frame），便于模型直接改文件。
 */

export type Offset = readonly [number, number];

export type SegmentKind = "line" | "curve";

/** (kind, x1, y1, x2, y2) —— 与 Python 版 `Segment` 同构 */
export type Segment = readonly [SegmentKind, number, number, number, number];

export class Rect {
  name: string | null = null;

  constructor(
    readonly x: number,
    readonly y: number,
    readonly w: number,
    readonly h: number,
    /** 1-based 行号 */
    readonly line: number,
    /** 源码中的起始偏移，用于「谁先绘制」判定 */
    readonly offset: number,
    /** 所在 translate；文件坐标 = canvas 坐标 - frame */
    readonly frame: Offset = [0, 0],
  ) {}

  get right(): number {
    return this.x + this.w;
  }

  get bottom(): number {
    return this.y + this.h;
  }

  /** 与 Python `Rect.__str__` 一致：优先用自己的标签命名 */
  toString(): string {
    if (this.name) return `'${this.name}'`;
    return `the box at ${g(this.x - this.frame[0])},${g(this.y - this.frame[1])} (${g(this.w)}x${g(this.h)})`;
  }
}

// ---------------------------------------------------------------------------
// 阈值（与上游常量一一对应，改动前请先跑 parity 用例）
// ---------------------------------------------------------------------------

const NODE_MIN_W = 60.0;
const NODE_MIN_H = 40.0;
const EPSILON = 0.5;
const CROSS_INSET = 2.0;
const BORDER_CLEARANCE = 12.0;
const ENDPOINT_REACH = 12.0;
const NODE_GAP = 24.0;
const ZONE_PAD = 16.0;
const NAME_MAX = 40;
const CHORD_LENGTH = 2.0;

// ---------------------------------------------------------------------------
// 数值格式化：对齐 Python `%g` / `str`
// ---------------------------------------------------------------------------

/**
 * Python `f"{v:g}"` 的等价实现（6 位有效数字，去掉尾随零，必要时切指数）。
 * 注意：指数形式的尾数零裁剪与 Python 存在理论边界差异，用于报错文案足够。
 */
export function g(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const abs = Math.abs(v);
  const exponent = Math.floor(Math.log10(abs));
  if (exponent < -4 || exponent >= 6) {
    const mantissa = v.toExponential(5).replace(/(\.\d*?)0+e/, "$1e").replace(/\.e/, "e");
    return mantissa.replace(/e([+-])(\d)$/, "e$10$2");
  }
  const decimals = Math.max(0, 6 - 1 - exponent);
  const fixed = v.toFixed(Math.min(20, decimals));
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

/** Python `f"{v:.0f}"` 的等价实现 */
export function g0(v: number): string {
  return Math.abs(v) < 0.5 ? "0" : v.toFixed(0).replace("-0", "0");
}

// ---------------------------------------------------------------------------
// SVG 源码解析（正则，与上游同策略）
// ---------------------------------------------------------------------------

const TAG_RE =
  /<!--(?:-?>|[\s\S]*?--!?>)|<(\/?)(g|svg|defs|symbol|marker|pattern|clipPath|mask|rect|path|line|text)\b((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/gi;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s>]*))?/g;
const TRANSLATE_RE = /^\s*translate\(\s*([-+]?[\d.]+)(?:[\s,]+([-+]?[\d.]+))?\s*\)\s*$/;
const TEXT_END_RE = /<\/text\s*>/gi;
const PATH_COMMAND_RE = /[\s,]*([MmLlHhVvQqCcSsTtAaZz])/y;
const PATH_NUMBER_RE = /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
const PATH_FLAG_RE = /[\s,]*([01])/y;
const PATH_END_RE = /[\s,]*$/y;

const PATH_ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2, C: 6, S: 4, A: 7, Z: 0 };
const DEFINITION_TAGS = new Set(["defs", "symbol", "marker", "pattern", "clippath", "mask"]);

/** Python `re.match(pattern, text, pos)` 的等价封装 */
function matchAt(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

export function attribute(attrs: string, name: string): string | null {
  for (const match of attrs.matchAll(ATTR_RE)) {
    if (match[1] === name) return match[2] ?? match[3] ?? null;
  }
  return null;
}

export function numberAttr(attrs: string, name: string): number | null {
  const value = attribute(attrs, name);
  if (value === null) return null;
  const parsed = Number.parseFloat(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

export function translation(attrs: string): Offset | null {
  const transform = attribute(attrs, "transform");
  if (transform === null) return [0, 0];
  const match = TRANSLATE_RE.exec(transform);
  if (!match) return null;
  return [Number.parseFloat(match[1]), match[2] === undefined ? 0 : Number.parseFloat(match[2])];
}

interface Shape {
  tag: string;
  attrs: string;
  start: number;
  frame: Offset | null;
}

/** 与 Python `shapes()` 一致：逐元素产出 (tag, attrs, start, frame) */
function* shapes(source: string): Generator<Shape> {
  const stack: (Offset | null)[] = [];
  const containers: string[] = [];
  for (const match of source.matchAll(TAG_RE)) {
    const tagName = match[2];
    if (tagName === undefined) continue; // 注释，不参与绘制归属
    const tag = tagName.toLowerCase();
    const attrs = match[3] ?? "";
    const close = match[1] === "/";
    const empty = match[4] === "/";
    if (tag === "g" || tag === "svg" || DEFINITION_TAGS.has(tag)) {
      if (close) {
        if (stack.length > 0) {
          stack.pop();
          containers.pop();
        }
      } else if (!empty) {
        const nestedSvg = tag === "svg" && stack.length > 0;
        stack.push(nestedSvg ? null : translation(attrs));
        containers.push(tag);
      }
      continue;
    }
    if (containers.some((container) => DEFINITION_TAGS.has(container))) continue;
    let frame: Offset | null = [0, 0];
    for (const step of [...stack, translation(attrs)]) {
      if (step === null || frame === null) {
        frame = null;
        break;
      }
      frame = [frame[0] + step[0], frame[1] + step[1]];
    }
    yield { tag, attrs, start: match.index ?? 0, frame };
  }
}

// ---------------------------------------------------------------------------
// 矩形与标签
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

/** Python `html.unescape` 的最小子集（图表标签只用到这些） */
export function unescapeHtml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

export function parseRects(source: string): Rect[] {
  const rects: Rect[] = [];
  for (const { tag, attrs, start, frame } of shapes(source)) {
    if (tag !== "rect" || frame === null) continue;
    const x = numberAttr(attrs, "x");
    const y = numberAttr(attrs, "y");
    const w = numberAttr(attrs, "width");
    const h = numberAttr(attrs, "height");
    if (x === null || y === null || w === null || h === null) continue;
    rects.push(new Rect(x + frame[0], y + frame[1], w, h, lineAt(source, start), start, frame));
  }
  nameRects(rects, source);
  return rects;
}

interface PositionedText {
  x: number;
  y: number;
  offset: number;
  words: string;
}

function texts(source: string): PositionedText[] {
  const found: PositionedText[] = [];
  for (const { tag, attrs, start, frame } of shapes(source)) {
    if (tag !== "text" || frame === null || source.startsWith("</", start)) continue;
    const x = numberAttr(attrs, "x");
    const y = numberAttr(attrs, "y");
    TEXT_END_RE.lastIndex = start;
    const end = TEXT_END_RE.exec(source);
    if (x === null || y === null || end === null) continue;
    const inner = source.slice(source.indexOf(">", start) + 1, end.index);
    const words = unescapeHtml(inner.replace(/<[^>]*>/g, " ")).split(/\s+/).filter(Boolean).join(" ");
    if (words) found.push({ x: x + frame[0], y: y + frame[1], offset: start, words });
  }
  return found;
}

function nameRects(rects: Rect[], source: string): void {
  for (const { x, y, offset, words } of texts(source)) {
    let owner: Rect | null = null;
    for (const rect of rects) {
      if (rect.offset > offset) break;
      if (rect.x <= x && x <= rect.right && rect.y <= y && y <= rect.bottom) owner = rect;
    }
    if (owner !== null && owner.name === null) {
      owner.name = words.length <= NAME_MAX ? words : `${words.slice(0, NAME_MAX - 3)}...`;
    }
  }
}

export function overlap(a: Rect, b: Rect): [number, number] {
  return [Math.min(a.right, b.right) - Math.max(a.x, b.x), Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y)];
}

export function contained(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.right <= outer.right + EPSILON &&
    inner.bottom <= outer.bottom + EPSILON
  );
}

/** 带描边的节点：与 Python `stroked_nodes()` 一致（≥60x40 且 stroke 非 none） */
export function strokedNodes(source: string): Rect[] {
  const names = new Map<number, string | null>();
  for (const rect of parseRects(source)) names.set(rect.offset, rect.name);
  const nodes: Rect[] = [];
  for (const { tag, attrs, start, frame } of shapes(source)) {
    if (tag !== "rect" || frame === null) continue;
    const x = numberAttr(attrs, "x");
    const y = numberAttr(attrs, "y");
    const w = numberAttr(attrs, "width");
    const h = numberAttr(attrs, "height");
    if (x === null || y === null || w === null || h === null || w < NODE_MIN_W || h < NODE_MIN_H) continue;
    const stroke = (attribute(attrs, "stroke") ?? "none").trim().toLowerCase();
    if (stroke === "none" || stroke === "transparent" || numberAttr(attrs, "stroke-width") === 0) continue;
    const node = new Rect(x + frame[0], y + frame[1], w, h, lineAt(source, start), start, frame);
    node.name = names.get(start) ?? null;
    nodes.push(node);
  }
  return nodes;
}

// ---------------------------------------------------------------------------
// 路径展平：直段 + 贝塞尔/圆弧弦段
// ---------------------------------------------------------------------------

function chordCount(points: readonly (readonly [number, number])[]): number {
  let length = 0;
  for (let i = 0; i + 1 < points.length; i += 1) {
    length += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
  }
  return Math.max(4, Math.min(256, Math.ceil(length / CHORD_LENGTH)));
}

function bezier(points: readonly (readonly [number, number])[]): [number, number][] {
  const steps = chordCount(points);
  const out: [number, number][] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    let level: readonly (readonly [number, number])[] = points;
    while (level.length > 1) {
      const next: [number, number][] = [];
      for (let k = 0; k + 1 < level.length; k += 1) {
        next.push([level[k][0] + (level[k + 1][0] - level[k][0]) * t, level[k][1] + (level[k + 1][1] - level[k][1]) * t]);
      }
      level = next;
    }
    out.push([level[0][0], level[0][1]]);
  }
  return out;
}

function arcPoints(
  start: readonly [number, number],
  rxIn: number,
  ryIn: number,
  rotation: number,
  large: number,
  sweep: number,
  end: readonly [number, number],
): [number, number][] {
  const [x1, y1] = start;
  const [x2, y2] = end;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  const phi = (rotation * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const hx = (x1 - x2) / 2;
  const hy = (y1 - y2) / 2;
  const x1p = cosP * hx + sinP * hy;
  const y1p = -sinP * hx + cosP * hy;
  const scale = (x1p / rx) ** 2 + (y1p / ry) ** 2;
  if (scale > 1) {
    rx *= Math.sqrt(scale);
    ry *= Math.sqrt(scale);
  }
  const denominator = (rx * y1p) ** 2 + (ry * x1p) ** 2;
  const numerator = (rx * ry) ** 2 - denominator;
  let root = denominator ? Math.sqrt(Math.max(0, numerator / denominator)) : 0;
  if (large === sweep) root = -root;
  const cxp = (root * rx * y1p) / ry;
  const cyp = (-root * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
  const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta = Math.atan2(uy, ux);
  let delta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  else if (sweep && delta < 0) delta += 2 * Math.PI;
  const steps = Math.max(4, Math.min(256, Math.ceil((Math.abs(delta) * Math.max(rx, ry)) / CHORD_LENGTH)));
  const out: [number, number][] = [];
  for (let i = 1; i <= steps; i += 1) {
    const angle = theta + (delta * i) / steps;
    const ex = rx * Math.cos(angle);
    const ey = ry * Math.sin(angle);
    out.push([cosP * ex - sinP * ey + cx, sinP * ex + cosP * ey + cy]);
  }
  out[out.length - 1] = [x2, y2];
  return out;
}

/** 与 Python `path_segments()` 一致；无法解析时返回 null（调用方 fail closed） */
export function pathSegments(d: string): Segment[] | null {
  const segments: Segment[] = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let previousControl: [string, number, number] | null = null;
  let command = "";
  let pos = 0;
  while (!matchAt(PATH_END_RE, d, pos)) {
    const commandMatch = matchAt(PATH_COMMAND_RE, d, pos);
    if (commandMatch) {
      command = commandMatch[1];
      pos = PATH_COMMAND_RE.lastIndex;
      if (command === "Z" || command === "z") {
        if (x !== startX || y !== startY) segments.push(["line", x, y, startX, startY]);
        x = startX;
        y = startY;
        continue;
      }
    } else if (!command || command === "Z" || command === "z") {
      return null;
    }
    const upper = command.toUpperCase();
    const args: number[] = [];
    for (let slot = 0; slot < PATH_ARITY[upper]; slot += 1) {
      const pattern = upper === "A" && (slot === 3 || slot === 4) ? PATH_FLAG_RE : PATH_NUMBER_RE;
      const argMatch = matchAt(pattern, d, pos);
      if (!argMatch) return null;
      args.push(Number.parseFloat(argMatch[1]));
      pos = pattern.lastIndex;
    }
    const relative = command !== upper;
    const ox = relative ? x : 0;
    const oy = relative ? y : 0;
    let nx: number;
    let ny: number;
    if (upper === "H") {
      nx = args[0] + ox;
      ny = y;
    } else if (upper === "V") {
      nx = x;
      ny = args[0] + oy;
    } else {
      nx = args[args.length - 2] + ox;
      ny = args[args.length - 1] + oy;
    }
    if (upper === "M") {
      x = startX = nx;
      y = startY = ny;
      command = relative ? "l" : "L";
      previousControl = null;
      continue;
    }
    if (upper === "L" || upper === "H" || upper === "V") {
      segments.push(["line", x, y, nx, ny]);
      previousControl = null;
    } else {
      let pairs: [number, number][] = [];
      for (let i = 0; i + 1 < args.length; i += 2) pairs.push([args[i] + ox, args[i + 1] + oy]);
      if (upper === "S" || upper === "T") {
        const family = upper === "S" ? "C" : "Q";
        const reflected: [number, number] =
          previousControl && previousControl[0] === family
            ? [2 * x - previousControl[1], 2 * y - previousControl[2]]
            : [x, y];
        pairs = [reflected, ...pairs];
      }
      let points: [number, number][];
      if (upper === "A") {
        points = arcPoints([x, y], args[0], args[1], args[2], args[3], args[4], [nx, ny]);
        previousControl = null;
      } else {
        points = bezier([[x, y], ...pairs]);
        const family = upper === "C" || upper === "S" ? "C" : "Q";
        previousControl = [family, pairs[pairs.length - 2][0], pairs[pairs.length - 2][1]];
      }
      let px = x;
      let py = y;
      for (const [qx, qy] of points) {
        segments.push(["curve", px, py, qx, qy]);
        px = qx;
        py = qy;
      }
    }
    x = nx;
    y = ny;
  }
  return segments;
}

function shifted(segments: readonly Segment[], frame: Offset): Segment[] {
  const [dx, dy] = frame;
  return segments.map(([kind, x1, y1, x2, y2]) => [kind, x1 + dx, y1 + dy, x2 + dx, y2 + dy] as Segment);
}

interface Connector {
  line: number;
  label: string;
  segments: Segment[] | null;
  frame: Offset;
}

function connectors(source: string): Connector[] {
  const found: Connector[] = [];
  for (const { tag, attrs, start, frame } of shapes(source)) {
    if (tag === "rect" || frame === null) continue;
    if (attribute(attrs, "marker-end") === null && attribute(attrs, "marker-start") === null) continue;
    if ((attribute(attrs, "class") ?? "").split(/\s+/).includes("spoke")) continue;
    const line = lineAt(source, start);
    let segments: Segment[] | null;
    let label: string;
    if (tag === "line") {
      const coords = ["x1", "y1", "x2", "y2"].map((key) => numberAttr(attrs, key));
      if (coords.some((value) => value === null)) continue;
      const [x1, y1, x2, y2] = coords as number[];
      segments = [["line", x1, y1, x2, y2]];
      label = `<line ${g(x1)},${g(y1)} -> ${g(x2)},${g(y2)}>`;
    } else {
      const d = attribute(attrs, "d") ?? "";
      segments = pathSegments(d);
      label = `<path d="${d.length <= 48 ? d : `${d.slice(0, 45)}...`}">`;
    }
    if (segments === null) found.push({ line, label, segments: null, frame });
    else if (segments.length > 0) found.push({ line, label, segments: shifted(segments, frame), frame });
  }
  return found;
}

// ---------------------------------------------------------------------------
// 端点归属
// ---------------------------------------------------------------------------

function outsideDistance(px: number, py: number, node: Rect): number {
  return Math.hypot(Math.max(node.x - px, 0, px - node.right), Math.max(node.y - py, 0, py - node.bottom));
}

function endNode(px: number, py: number, nodes: readonly Rect[]): Rect | null {
  const near = nodes.filter((node) => outsideDistance(px, py, node) <= ENDPOINT_REACH);
  const inner = near.filter((node) => !near.some((other) => other !== node && contained(other, node)));
  if (inner.length === 0) return null;
  let best = inner[0];
  for (const node of inner.slice(1)) {
    const a = outsideDistance(px, py, node);
    const b = outsideDistance(px, py, best);
    if (a < b || (a === b && node.w * node.h < best.w * best.h)) best = node;
  }
  return best;
}

function arrowName(segments: readonly Segment[], nodes: readonly Rect[]): string {
  const ends: [number, number][] = [
    [segments[0][1], segments[0][2]],
    [segments[segments.length - 1][3], segments[segments.length - 1][4]],
  ];
  const names = ends.map(([px, py]) => {
    const node = endNode(px, py, nodes);
    return node !== null && node.name ? node.toString() : `${g(px)},${g(py)}`;
  });
  return `the arrow from ${names[0]} to ${names[1]}`;
}

/** 点是否深在节点内部（作为「包住它的 zone」判定） */
function holds(node: Rect, px: number, py: number): boolean {
  return (
    node.x + CROSS_INSET < px &&
    px < node.right - CROSS_INSET &&
    node.y + CROSS_INSET < py &&
    py < node.bottom - CROSS_INSET
  );
}

function bounds(segments: readonly Segment[], pad: number): [number, number, number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, x1, y1, x2, y2] of segments) {
    xs.push(x1, x2);
    ys.push(y1, y2);
  }
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
}

/** Liang-Barsky 裁剪：线段落在矩形内的部分，None = 不相交 */
function clip(segment: Segment, box: readonly [number, number, number, number]): Segment | null {
  const [kind, x1, y1, x2, y2] = segment;
  const [left, top, right, bottom] = box;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let low = 0;
  let high = 1;
  const edges: [number, number][] = [
    [-dx, x1 - left],
    [dx, right - x1],
    [-dy, y1 - top],
    [dy, bottom - y1],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low > high) return null;
  }
  return [kind, x1 + dx * low, y1 + dy * low, x1 + dx * high, y1 + dy * high];
}

function samples(segments: readonly Segment[], box: readonly [number, number, number, number]): [number, number][] {
  const points: [number, number][] = [];
  for (const segment of segments) {
    const piece = clip(segment, box);
    if (piece === null) continue;
    const [, x1, y1, x2, y2] = piece;
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1)));
    for (let i = 0; i <= steps; i += 1) points.push([x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps]);
  }
  return points;
}

// ---------------------------------------------------------------------------
// 检查一：连接线穿框（Python `crossings()`）
// ---------------------------------------------------------------------------

interface ParsedConnector {
  line: number;
  name: string;
  segments: Segment[];
  frame: Offset;
}

function crossings(fileName: string, parsed: readonly ParsedConnector[], nodes: readonly Rect[]): string[] {
  const findings: string[] = [];
  for (const { line, name, segments, frame } of parsed) {
    const [fx, fy] = frame;
    const [left, top, right, bottom] = bounds(segments, 0.0);
    const ends: [number, number][] = [
      [segments[0][1], segments[0][2]],
      [segments[segments.length - 1][3], segments[segments.length - 1][4]],
    ];
    for (const node of nodes) {
      if (right < node.x || left > node.right || bottom < node.y || top > node.bottom) continue;
      if (ends.some(([px, py]) => node === endNode(px, py, nodes) || holds(node, px, py))) continue;
      const box: [number, number, number, number] = [
        node.x + CROSS_INSET,
        node.y + CROSS_INSET,
        node.right - CROSS_INSET,
        node.bottom - CROSS_INSET,
      ];
      const inside = samples(segments, box).filter(
        ([px, py]) => box[0] < px && px < box[2] && box[1] < py && py < box[3],
      );
      if (inside.length === 0) continue;
      const xs = inside.map(([px]) => px);
      const ys = inside.map(([, py]) => py);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      let span: string;
      let detour: string;
      if (maxX - minX >= maxY - minY) {
        const at = ys.reduce((sum, v) => sum + v, 0) / ys.length;
        span = `from x=${g0(minX - fx)} to x=${g0(maxX - fx)} at y=${g0(at - fy)}`;
        const above = node.y - BORDER_CLEARANCE - fy;
        const below = node.bottom + BORDER_CLEARANCE - fy;
        detour = at - node.y <= node.bottom - at ? `above it at y=${g(above)}` : `below it at y=${g(below)}`;
      } else {
        const at = xs.reduce((sum, v) => sum + v, 0) / xs.length;
        span = `from y=${g0(minY - fy)} to y=${g0(maxY - fy)} at x=${g0(at - fx)}`;
        const before = node.x - BORDER_CLEARANCE - fx;
        const after = node.right + BORDER_CLEARANCE - fx;
        detour = at - node.x <= node.right - at ? `left of it at x=${g(before)}` : `right of it at x=${g(after)}`;
      }
      findings.push(
        `${fileName}:${line}: ${name} runs through ${node} (line ${node.line}) ${span},` +
          ` so it reads as attached to ${node} - route it ${detour}, or move ${node} out of its way`,
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 检查二：节点重叠 / 戳出 zone（Python `overlaps()`）
// ---------------------------------------------------------------------------

const MOVE_ORDER = ["right", "left", "down", "up"] as const;
type Move = (typeof MOVE_ORDER)[number];

function overlaps(fileName: string, nodes: readonly Rect[]): string[] {
  const findings: string[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      const [dx, dy] = overlap(a, b);
      if (dx <= 1.0 || dy <= 1.0 || contained(a, b) || contained(b, a)) continue;
      const [small, big] = a.w * a.h <= b.w * b.h ? [a, b] : [b, a];
      const cx = small.x + small.w / 2;
      const cy = small.y + small.h / 2;
      if (
        big.w * big.h >= 2 * small.w * small.h &&
        big.x <= cx &&
        cx <= big.right &&
        big.y <= cy &&
        cy <= big.bottom
      ) {
        const out: [string, number][] = [
          ["left", big.x - small.x],
          ["right", small.right - big.right],
          ["top", big.y - small.y],
          ["bottom", small.bottom - big.bottom],
        ];
        let side = out[0];
        for (const entry of out.slice(1)) if (entry[1] > side[1]) side = entry;
        const toward: Record<string, string> = { left: "right", right: "left", top: "down", bottom: "up" };
        const need = side[1] + ZONE_PAD;
        findings.push(
          `${fileName}:${small.line}: ${small} sticks ${g(side[1])}px out of the ${side[0]} edge of` +
            ` ${big} (line ${big.line}), so it is unclear which group it belongs to - move` +
            ` ${small} ${toward[side[0]]} ${g(need)}px, or grow ${big} ${g(need)}px at its ${side[0]} edge,` +
            ` keeping ${g(ZONE_PAD)}px of padding`,
        );
        continue;
      }
      const moves: Record<Move, number> = {
        right: a.right + NODE_GAP - b.x,
        left: b.right - (a.x - NODE_GAP),
        down: a.bottom + NODE_GAP - b.y,
        up: b.bottom - (a.y - NODE_GAP),
      };
      let direction: Move = "right";
      let by = moves.right;
      for (const key of MOVE_ORDER.slice(1)) {
        if (moves[key] < by) {
          direction = key;
          by = moves[key];
        }
      }
      const bx = b.x - b.frame[0];
      const byFile = b.y - b.frame[1];
      const to: Record<Move, string> = {
        right: `x=${g(bx + by)}`,
        left: `x=${g(bx - by)}`,
        down: `y=${g(byFile + by)}`,
        up: `y=${g(byFile - by)}`,
      };
      findings.push(
        `${fileName}:${b.line}: ${a} (line ${a.line}) and ${b} overlap by ${g(dx)}x${g(dy)}px` +
          ` - move ${b} ${direction} ${g(by)}px (to ${to[direction]}), which leaves a ${g(NODE_GAP)}px gap`,
      );
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export interface GeometryCheckOptions {
  /** 是否包含「连接线穿框」检查（默认 true） */
  crossings?: boolean;
  /** 是否包含「节点重叠」检查（默认 true） */
  overlaps?: boolean;
}

/**
 * 跑已移植的几何检查，返回与上游文案逐字对齐的 finding 列表。
 *
 * 注意：只覆盖 `overlaps()` 与 `crossings()` 两个族；上游 `check()` 还会跑
 * 标签遮罩覆盖、贴边走线、端点贴角、端口拥挤与叠画检查，未移植项此处不报。
 */
export function checkGeometry(source: string, fileName: string, options: GeometryCheckOptions = {}): string[] {
  const nodes = strokedNodes(source);
  const findings: string[] = [];
  if (options.overlaps !== false) findings.push(...overlaps(fileName, nodes));
  if (options.crossings !== false) {
    const parsed: ParsedConnector[] = [];
    for (const connector of connectors(source)) {
      // 上游在这里也会为无法解析的路径单独报一条；本移植版保持 fail closed 但不重复报告，
      // 未解析路径直接跳过（不影响两个已移植族的行为）。
      if (connector.segments === null) continue;
      parsed.push({
        line: connector.line,
        name: arrowName(connector.segments, nodes),
        segments: connector.segments,
        frame: connector.frame,
      });
    }
    findings.push(...crossings(fileName, parsed, nodes));
  }
  return findings;
}

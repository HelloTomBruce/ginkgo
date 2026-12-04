import type { ComposeColor, ComposeElement } from "../pptSpec";
import { COMPOSE_COLORS } from "../pptSpec";
import type { TypeScale } from "../server/deckStyles";

/**
 * compose 渲染内核（同构模块：纯 TS，零 Node / React 依赖）。
 *
 * 单一事实来源——服务端编译器（deckHtml 全页产物）与客户端版式预览组件
 * （SlideThumbnails 对话内缩略画布）共用同一份渲染代码，从结构上保证
 * 「预览 = 产物」，而不是靠 prompt 纪律约束模型不抄错。
 *
 * 色值策略：元素色一律引用 CSS 变量 var(--deck-*)——deck 产物由 :root 主题块定义，
 * 预览组件由容器内联 style 定义；同一份 markup 在两种宿主中各自取色，永不漂移。
 *
 * 图片策略：经 opts.resolveImage 注入资产解析（server 传 imgClassBySrc 查表，
 * 预览传 undefined → 一律占位框），内核本身不触碰文件系统。
 *
 * 安全策略（注入面收口）：本内核的双消费者中，编译产物通道有 spec 校验
 * （数值/枚举/非空文本），但预览通道直接消费**未经校验**的模型 DSL
 * （草稿 + 流式中间态，slides 在 Schema 面为 z.any() 宽进）——所有进入
 * style 属性的字段必须经 num() 数值收敛与枚举白名单，杜绝属性闭合注入。
 */

/** HTML 转义（内核自持，供 deckHtml 复用——同一份转义实现） */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 数值字段收敛：非有限数回落缺省。产出只作为 px 数值插值进 style，
 * 任何字符串（含引号/分号注入载荷）都被 Number() 吃掉或回落，无法闭合属性。
 */
function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 正数数值收敛（lineHeight 等必须 > 0 的字段） */
function posNum(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 枚举白名单：非白名单值回落缺省 */
function enumOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

const ALIGN_VALUES = ["left", "center", "right"] as const;
const FIT_VALUES = ["cover", "contain"] as const;

/**
 * compose 色键 → CSS 变量名（on-image 由 slide 级 token 切换自动生效，无需特判）。
 * 调色板 CSS 变量为 kebab-case（--deck-brand-soft），色键为 camelCase（brandSoft）——
 * 不在此映射则 var() 引用悬空（大小写敏感），色键静默失效。
 * 色键必须白名单命中（否则回落 fallback）——防止键名携带注入载荷进入 var()。
 */
const CSS_VAR_NAME: Record<string, string> = { brandSoft: "brand-soft" };

/** 色键 → CSS 变量名（camelCase 色键 → kebab 变量段的唯一映射） */
export function composeCssVarName(key: string): string {
  return `--deck-${CSS_VAR_NAME[key] ?? key}`;
}

/**
 * palette（camelCase 键 → hex）→ CSS 变量表（kebab 名）。
 * slideAttrs（deck 页级覆盖）与预览组件容器共用同一份映射——定义侧与
 * 引用侧（composeColorVar）同源，brandSoft 类键不再驼峰/烤串断裂。
 * 非字符串值跳过（模型 DSL 宽进，防御性收敛）。
 */
export function paletteToCssVars(palette: object): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(palette)) {
    if (typeof v !== "string") continue;
    vars[composeCssVarName(k)] = v;
  }
  return vars;
}

function composeColorVar(color: unknown, fallback: string): string {
  const key =
    typeof color === "string" && COMPOSE_COLORS.includes(color as ComposeColor)
      ? color
      : fallback;
  return `var(${composeCssVarName(key)})`;
}

/** compose 文本缺省高度估算（px） */
function composeTextHeight(text: string, w: number, fontSize: number, lineHeight: number): number {
  const perLine = Math.max(Math.floor(w / fontSize), 1);
  const lines = Math.max(Math.ceil(text.length / perLine), 1);
  return lines * fontSize * lineHeight;
}

/**
 * 图片资产解析：src → 挂 background-image 的 CSS class 名；
 * 返回空串表示资产缺失（内核渲染占位虚线框）。
 */
export type ComposeImageResolver = (src: string) => string;

/** 渲染单个 compose 元素为绝对定位 HTML 片段 */
export function renderComposeElement(
  el: ComposeElement,
  ts: TypeScale,
  resolveImage?: ComposeImageResolver
): string {
  switch (el.type) {
    case "text": {
      // 元素级容错：预览通道消费未经 spec 校验的模型 DSL（草稿/流式中间态），
      // 元素可能缺 text/scale——按缺省降级渲染，绝不抛错（产物通道有编译校验，
      // 不会走到这些分支；对合法输入行为逐字节不变）
      const text = typeof el.text === "string" ? el.text : "";
      // 字阶经内核查表 + 正数收敛——typeScale 来自模型 DSL（宽进），字符串值不得进入 style
      const fs = posNum(ts[el.scale] ?? ts.body, 18);
      const lh = posNum(el.lineHeight, 1.4);
      const h = num(el.h, composeTextHeight(text, num(el.w), fs, lh));
      const ls = el.letterSpacing && Number.isFinite(Number(el.letterSpacing)) ? Number(el.letterSpacing) : NaN;
      const align = typeof el.align === "string" && ALIGN_VALUES.includes(el.align) ? el.align : "";
      const style = [
        `left:${num(el.x)}px`, `top:${num(el.y)}px`, `width:${num(el.w)}px`, `height:${h}px`,
        `font-size:${fs}px`, `color:${composeColorVar(el.color, "fg")}`,
        `line-height:${lh}`,
        el.weight ? `font-weight:${el.weight === "bold" ? 700 : 400}` : "",
        Number.isFinite(ls) ? `letter-spacing:${ls}px` : "",
        align ? `text-align:${align}` : "",
      ].filter(Boolean).join(";");
      return `<div class="c-text" style="${style}">${escapeHtml(text)}</div>`;
    }
    case "divider": {
      const style = [
        `left:${num(el.x)}px`, `top:${num(el.y)}px`, `width:${num(el.w)}px`,
        `height:${num(el.thickness, 1)}px`,
        `background:${composeColorVar(el.color, "border")}`,
      ].join(";");
      return `<div class="c-divider" style="${style}"></div>`;
    }
    case "image": {
      const src = typeof el.src === "string" ? el.src : "";
      const cls = resolveImage?.(src) ?? "";
      // 资产缺失（版式预览期的占位图）：给占位框而非不可见空 div
      const placeholder = cls
        ? ""
        : "background:var(--deck-muted);border:1px dashed var(--deck-border);border-radius:8px;";
      const style = [
        `left:${num(el.x)}px`, `top:${num(el.y)}px`, `width:${num(el.w)}px`, `height:${num(el.h)}px`,
        `background-size:${enumOf(el.fit, FIT_VALUES, "cover")}`,
        placeholder,
      ].filter(Boolean).join(";");
      return `<div class="deckimg c-image ${cls}" style="${style}" role="img" aria-label="${escapeHtml(typeof el.caption === "string" ? el.caption : "配图")}"></div>`;
    }
    case "chip": {
      const h = num(el.h, 56);
      const text = typeof el.text === "string" ? el.text : "";
      const style = [
        `left:${num(el.x)}px`, `top:${num(el.y)}px`, `width:${num(el.w)}px`, `height:${h}px`,
        `border-color:${composeColorVar(el.color, "brand")}`,
        `color:${composeColorVar(el.color, "fg")}`,
      ].join(";");
      return `<div class="c-chip" style="${style}">${escapeHtml(text)}</div>`;
    }
    case "card": {
      // 玻璃卡片（容器原语）：绝对定位圆角矩形，z 序 = DOM 顺序（卡片须置于其上文字之前）
      const o = el.opacity === undefined ? 1 : Number(el.opacity);
      const opacity = Number.isFinite(o) ? Math.min(Math.max(o, 0), 1) : 1;
      const radius = num(el.radius, 16);
      const border = el.border
        ? `border:1px solid ${composeColorVar(el.borderColor, "border")};box-sizing:border-box;`
        : "";
      const style = [
        `left:${num(el.x)}px`, `top:${num(el.y)}px`, `width:${num(el.w)}px`, `height:${num(el.h)}px`,
        `border-radius:${Math.min(Math.max(radius, 0), 200)}px`,
        `background:${composeColorVar(el.fill, "card")}`,
        `opacity:${opacity}`,
        border,
      ].filter(Boolean).join(";");
      return `<div class="c-card" style="${style}" aria-hidden="true"></div>`;
    }
    default:
      return "";
  }
}

/** 渲染整页 compose 元素数组为 HTML 片段（调用方套 section 容器） */
export function renderComposeHtml(
  elements: ComposeElement[] | undefined,
  ts: TypeScale,
  resolveImage?: ComposeImageResolver
): string {
  return (elements ?? []).map((el) => renderComposeElement(el, ts, resolveImage)).join("");
}

/**
 * compose 布局层 CSS（deck 样式表与预览组件 <style> 共用同一份文本）。
 * 注意：deckHtml 将本段插在原「compose 构图层」注释位，deckimg 基座样式
 * 单独为 COMPOSE_IMAGE_CSS（保持在 .layout-image 覆盖规则之前的级联位）。
 */
export const COMPOSE_LAYOUT_CSS = `.layout-compose { padding: 0; }
.c-card { position: absolute; }
.c-text { position: absolute; white-space: pre-wrap; }
.c-divider { position: absolute; }
.c-chip { position: absolute; display: flex; align-items: center; justify-content: center; background: var(--deck-card); border: 1px solid; border-radius: 8px; font-size: 20px; letter-spacing: 1px; }`;

/** deckimg 基座样式（compose image 与 image 布局共用；级联位须先于 .layout-image 覆盖） */
export const COMPOSE_IMAGE_CSS = `.deckimg { width: 100%; height: 100%; min-height: 320px; background-repeat: no-repeat; background-position: center; background-size: contain; border-radius: 10px; border: 1px solid var(--deck-border); background-color: var(--deck-card); }
.c-image { position: absolute; min-height: 0; }`;

/** 预览组件一次性注入的完整 compose CSS（布局层 + deckimg 基座） */
export const COMPOSE_CSS = `${COMPOSE_LAYOUT_CSS}
${COMPOSE_IMAGE_CSS}`;

/** 风格档字体栈单一事实来源（同构导出，deckStyles / deckHtml / SlideThumbnails 共用） */
export const EDITORIAL_SERIF_FONT = 'Georgia, "Songti SC", "Noto Serif SC", serif';
export const DARK_TECH_MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

export const STYLE_PREVIEW_FONTS: Record<string, string> = {
  classic: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif',
  swiss: '"Helvetica Neue", Helvetica, "PingFang SC", "Noto Sans SC", sans-serif',
  editorial: EDITORIAL_SERIF_FONT,
  "dark-tech": '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif',
};

/** 风格档预览结构覆盖 CSS（与 deckStyles.cssOverrides 视觉语义同源，作用域到 .layout-compose） */
export const COMPOSE_PREVIEW_STYLE_CSS = `
.layout-compose[data-style="swiss"] .c-chip { border-radius: 0; }
.layout-compose[data-style="editorial"] .c-text { font-family: ${EDITORIAL_SERIF_FONT}; }
.layout-compose[data-style="dark-tech"] .c-chip { font-family: ${DARK_TECH_MONO_FONT}; letter-spacing: .08em; }`;

import type {
  SlideChartSpec,
  SlidePage,
  SlideSpec,
} from "../pptSpec";

/** 配图资产表：spec 声明的 src → base64 dataURI（编译器解析沙箱图片后注入） */
export type DeckAssetMap = Record<string, string>;
import {
  resolveStyleProfile,
  STYLE_PROFILES,
  type DeckPalette,
  type TypeScale,
} from "./deckStyles";
import type { ComposeColor, ComposeElement } from "../pptSpec";

/**
 * 幻灯片 HTML 渲染器：spec → 单文件横向翻页 HTML。
 * 确定性输出（固定画布 / 风格档变量 / 亮暗双主题），供工作台 iframe 预览
 * 与新窗口放映；产物为离线自包含文件，设计语言收敛于 deckStyles.ts 的
 * STYLE_PROFILES 一张表（4 档：classic / swiss / editorial / dark-tech）。
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// HTML 编译
// ---------------------------------------------------------------------------

function renderChartSvg(chart: SlideChartSpec, T: DeckPalette): string {
  const W = 640;
  const H = 360;
  const pad = 40;
  const maxV = Math.max(...chart.values, 0.000001);
  const minV = Math.min(...chart.values, 0);
  const n = chart.values.length;

  if (chart.type === "pie") {
    const total = chart.values.reduce((s, v) => s + Math.max(v, 0), 0) || 1;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(W, H) / 2 - pad;
    const colors = [T.brand, T.gold, T.subtle, T.brandSoft, T.border, T.muted];
    let angle = -Math.PI / 2;
    const slices = chart.values
      .map((v, i) => ({ v: Math.max(v, 0), i }))
      .filter((s) => s.v > 0)
      .map((s) => {
        const sweep = (s.v / total) * Math.PI * 2;
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        angle += sweep;
        const x2 = cx + r * Math.cos(angle);
        const y2 = cy + r * Math.sin(angle);
        const large = sweep > Math.PI ? 1 : 0;
        const color = colors[s.i % colors.length];
        return `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" stroke="${T.bg}" stroke-width="2"><title>${escapeHtml(chart.labels[s.i])}: ${s.v}</title></path>`;
      });
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${slices.join("")}</svg>`;
  }

  if (chart.type === "line") {
    const span = maxV - minV || 1;
    const px = (i: number) => pad + (i * (W - pad * 2)) / Math.max(n - 1, 1);
    const py = (v: number) => H - pad - ((v - minV) / span) * (H - pad * 2);
    const pts = chart.values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
    const dots = chart.values
      .map(
        (v, i) =>
          `<circle cx="${px(i).toFixed(1)}" cy="${py(v).toFixed(1)}" r="5" fill="${T.brand}"><title>${escapeHtml(chart.labels[i])}: ${v}</title></circle>`
      )
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img"><polyline points="${pts.join(" ")}" fill="none" stroke="${T.brand}" stroke-width="3" stroke-linejoin="round"/>${dots}</svg>`;
  }

  // bar
  const span = maxV - minV || 1;
  const slot = (W - pad * 2) / n;
  const bw = Math.min(slot * 0.62, 72);
  const bars = chart.values
    .map((v, i) => {
      const h = ((v - minV) / span) * (H - pad * 2);
      const x = pad + i * slot + (slot - bw) / 2;
      const y = H - pad - h;
      const color = v === Math.max(...chart.values) ? T.gold : T.brand;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 2).toFixed(1)}" rx="4" fill="${color}"><title>${escapeHtml(chart.labels[i])}: ${v}</title></rect><text x="${(x + bw / 2).toFixed(1)}" y="${H - pad + 22}" text-anchor="middle" font-size="13" fill="${T.subtle}">${escapeHtml(chart.labels[i])}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${bars}</svg>`;
}

/** 页级设计参数 → section 开标签属性（风格覆盖 / 强调色 / 对齐 / 切页动效） */
function slideAttrs(page: SlidePage): string {
  let out = "";
  const styleVars: string[] = [];
  if (page.style) {
    const p = STYLE_PROFILES[page.style];
    const v = p.forceDark ? p.dark : p.light;
    styleVars.push(
      ...Object.entries(v).map(([k, c]) => `--deck-${k}:${c}`)
    );
  }
  // 纯色背景并入 --deck-bg（与风格覆盖共存时后者被背景色覆盖——背景优先级更高）
  if (page.background?.color && !page.background.src) {
    styleVars.push(`--deck-bg:${page.background.color}`);
  }
  if (styleVars.length > 0) {
    out += ` style="${styleVars.join(";")}"`;
  }
  if (page.accent) out += ` data-accent="${page.accent}"`;
  if (page.align) out += ` data-align="${page.align}"`;
  if (page.transition) out += ` data-transition="${page.transition}"`;
  return out;
}

/**
 * 背景层注入：src → slide-bg（z-0 cover）+ slide-scrim（遮罩）；scrim ≥ 0.3 时
 * 追加 on-image class（该页文字自动切白）。内容层 z-1，布局零干扰。
 */
function withBackgroundLayers(
  page: SlidePage,
  imgClassBySrc: Record<string, string>,
  html: string
): string {
  const bg = page.background;
  if (!bg) return html;
  let layers = "";
  let onImage = false;
  if (bg.src) {
    const scrim = typeof bg.scrim === "number" ? bg.scrim : 0.45;
    layers += `<div class="slide-bg deckimg ${imgClassBySrc[bg.src] ?? ""}"></div>`;
    if (scrim > 0) {
      layers += `<div class="slide-scrim" style="opacity:${scrim}"></div>`;
    }
    onImage = scrim >= 0.3;
  }
  // 插入式追加 class（保留原 layout-* 类），层插入到 section 开标签结束处
  const insert = onImage ? "has-bg on-image " : "has-bg ";
  const replaced = html.replace(/class="slide /, `class="slide ${insert}`);
  const gt = replaced.indexOf(">");
  return replaced.slice(0, gt + 1) + layers + replaced.slice(gt + 1);
}

/** compose 色键 → CSS（on-image 由 slide 级 token 切换自动生效，无需特判） */
function composeColorVar(color: ComposeColor | undefined, fallback: string): string {
  return `var(--deck-${color ?? fallback})`;
}

/** compose 文本缺省高度估算（px） */
function composeTextHeight(text: string, w: number, fontSize: number, lineHeight: number): number {
  const perLine = Math.max(Math.floor(w / fontSize), 1);
  const lines = Math.max(Math.ceil(text.length / perLine), 1);
  return lines * fontSize * lineHeight;
}

function renderComposeElement(
  el: ComposeElement,
  ts: TypeScale,
  imgClassBySrc: Record<string, string>
): string {
  switch (el.type) {
    case "text": {
      const fs = ts[el.scale];
      const lh = el.lineHeight ?? 1.4;
      const h = el.h ?? composeTextHeight(el.text, el.w, fs, lh);
      const style = [
        `left:${el.x}px`, `top:${el.y}px`, `width:${el.w}px`, `height:${h}px`,
        `font-size:${fs}px`, `color:${composeColorVar(el.color, "fg")}`,
        `line-height:${lh}`,
        el.weight ? `font-weight:${el.weight === "bold" ? 700 : 400}` : "",
        el.letterSpacing ? `letter-spacing:${el.letterSpacing}px` : "",
        el.align ? `text-align:${el.align}` : "",
      ].filter(Boolean).join(";");
      return `<div class="c-text" style="${style}">${escapeHtml(el.text)}</div>`;
    }
    case "divider": {
      const style = [
        `left:${el.x}px`, `top:${el.y}px`, `width:${el.w}px`,
        `height:${el.thickness ?? 1}px`,
        `background:${composeColorVar(el.color, "border")}`,
      ].join(";");
      return `<div class="c-divider" style="${style}"></div>`;
    }
    case "image": {
      const cls = imgClassBySrc[el.src] ?? "";
      const style = [
        `left:${el.x}px`, `top:${el.y}px`, `width:${el.w}px`, `height:${el.h}px`,
        `background-size:${el.fit ?? "cover"}`,
      ].join(";");
      return `<div class="deckimg ${cls}" style="${style}" role="img" aria-label="${escapeHtml(el.caption ?? "配图")}"></div>`;
    }
    case "chip": {
      const h = el.h ?? 56;
      const style = [
        `left:${el.x}px`, `top:${el.y}px`, `width:${el.w}px`, `height:${h}px`,
        `border-color:${composeColorVar(el.color, "brand")}`,
        `color:${composeColorVar(el.color, "fg")}`,
      ].join(";");
      return `<div class="c-chip" style="${style}">${escapeHtml(el.text)}</div>`;
    }
    default:
      return "";
  }
}

function renderPage(
  page: SlidePage,
  T: DeckPalette,
  assets: DeckAssetMap,
  imgClassBySrc: Record<string, string>,
  ts: TypeScale
): string {
  const notes = escapeHtml(page.notes ?? "");
  const notesAttr = `data-notes="${notes}"`;
  // 声明了元素动效（或缺省自动编排）的页面：子元素在激活时交错入场
  const animAttr =
    page.animations === undefined || page.animations.length > 0
      ? ' data-anim="1"'
      : "";
  const pageAttrs = slideAttrs(page);
  const header = page.title
    ? `<header class="decor-${page.decor ?? "tick"}"><i class="tick"></i><h2>${escapeHtml(page.title)}</h2>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</header>`
    : "";

  switch (page.layout) {
    case "title":
      return `<section class="slide layout-title" ${notesAttr}${animAttr}${pageAttrs}><div class="title-wrap"><div class="brand-mark"></div><h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</div></section>`;
    case "section":
      return `<section class="slide layout-section" ${notesAttr}${animAttr}${pageAttrs}><div class="title-wrap">${page.kicker ? `<p class="kicker">${escapeHtml(page.kicker)}</p>` : ""}<h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</div></section>`;
    case "compose": {
      // 构图层：元素绝对定位自管画布，页面无默认内边距
      const els = (page.compose ?? [])
        .map((el) => renderComposeElement(el, ts, imgClassBySrc))
        .join("");
      return `<section class="slide layout-compose" ${notesAttr}${pageAttrs}>${els}</section>`;
    }
    case "image": {
      // 同一图片跨页复用时只内联一次（deckimg-N class 挂 background-image）
      const imgCls = page.image ? (imgClassBySrc[page.image.src] ?? "") : "";
      const cap = page.image?.caption ? `<p class="img-caption">${escapeHtml(page.image.caption)}</p>` : "";
      if (page.image?.position === "full") {
        return `<section class="slide layout-image-full" ${notesAttr}${animAttr}${pageAttrs}>${page.title ? `<h2 class="img-title">${escapeHtml(page.title)}</h2>` : ""}<div class="img-full"><div class="deckimg ${imgCls}" role="img" aria-label="${escapeHtml(page.image?.caption ?? page.title ?? "")}"></div>${cap}</div></section>`;
      }
      return `<section class="slide layout-image" ${notesAttr}${animAttr}${pageAttrs}><div class="img-text">${page.title ? `<h2>${escapeHtml(page.title)}</h2>` : ""}${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}${page.bullets?.length ? `<ul>${page.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>` : ""}${cap}</div><div class="img-pane"><div class="deckimg ${imgCls}" role="img" aria-label="配图"></div></div></section>`;
    }
    case "bullets":
      return `<section class="slide layout-bullets" ${notesAttr}${animAttr}${pageAttrs}>${header}<ul>${(page.bullets ?? []).map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul></section>`;
    case "two-col": {
      const [left, right] = page.columns ?? [{}, {}];
      const col = (c: { heading?: string; bullets?: string[] }) =>
        `<div class="col">${c.heading ? `<h3>${escapeHtml(c.heading)}</h3>` : ""}${c.bullets?.length ? `<ul>${c.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>` : ""}</div>`;
      return `<section class="slide layout-two-col" ${notesAttr}${animAttr}${pageAttrs}>${header}<div class="cols">${col(left)}${col(right)}</div></section>`;
    }
    case "quote":
      return `<section class="slide layout-quote" ${notesAttr}${animAttr}${pageAttrs}><blockquote><span class="qmark">“</span>${escapeHtml(page.quote ?? "")}</blockquote>${page.attribution ? `<p class="attribution">—— ${escapeHtml(page.attribution)}</p>` : ""}</section>`;
    case "big-number":
      return `<section class="slide layout-big-number" ${notesAttr}${animAttr}${pageAttrs}><div class="num-wrap"><p class="num">${escapeHtml(page.number ?? "")}</p>${page.caption ? `<p class="caption">${escapeHtml(page.caption)}</p>` : ""}</div></section>`;
    case "stat-grid": {
      const stats = (page.stats ?? []).map(
        (s) =>
          `<div class="stat"><p class="v">${escapeHtml(s.value)}</p><p class="l">${escapeHtml(s.label)}</p></div>`
      );
      return `<section class="slide layout-stat-grid" ${notesAttr}${animAttr}${pageAttrs}>${page.title ? header : ""}<div class="stats-grid">${stats.join("")}</div></section>`;
    }
    case "chart": {
      const chart = page.chart!;
      return `<section class="slide layout-chart" ${notesAttr}${animAttr}${pageAttrs}>${header}<div class="chart-wrap">${renderChartSvg(chart, T)}<div class="legend">${chart.labels.map((l, i) => `<span><i style="background:${chart.type === "pie" ? "var(--deck-pie-" + (i % 6) + ")" : "var(--deck-brand)"}"></i>${escapeHtml(l)}</span>`).join("")}</div>${chart.caption ? `<p class="caption">${escapeHtml(chart.caption)}</p>` : ""}</div></section>`;
    }
    case "closing":
      return `<section class="slide layout-closing" ${notesAttr}${animAttr}${pageAttrs}><div class="title-wrap"><div class="brand-mark"></div><h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}${page.cta?.length ? `<div class="cta">${page.cta.map((c) => `<p>${escapeHtml(c)}</p>`).join("")}</div>` : ""}</div></section>`;
    default:
      return `<section class="slide" ${notesAttr}><p>未知布局</p></section>`;
  }
}

/** 渲染单页（含背景层注入） */
function renderSlide(
  page: SlidePage,
  T: DeckPalette,
  assets: DeckAssetMap,
  imgClassBySrc: Record<string, string>,
  ts: TypeScale
): string {
  return withBackgroundLayers(
    page,
    imgClassBySrc,
    renderPage(page, T, assets, imgClassBySrc, ts)
  );
}

/** spec → 单文件横向翻页 HTML（自包含：配图内联为 dataURI、无外链、风格档化） */
export function renderDeckHtml(spec: SlideSpec, assets: DeckAssetMap = {}): string {
  const deckStyleKey = spec.style ?? "classic";
  const profile = STYLE_PROFILES[deckStyleKey];
  const dark = profile.forceDark ?? false;
  const T = profile.light;
  const TD = profile.dark;
  // 配图去重：每张唯一图片只内联一次（CSS class 挂 dataURI，跨页复用零重复）
  const imgClassBySrc: Record<string, string> = {};
  const imgCssRules: string[] = [];
  for (const [src, dataUri] of Object.entries(assets)) {
    const cls = `deckimg-${imgCssRules.length}`;
    imgClassBySrc[src] = cls;
    imgCssRules.push(`.${cls} { background-image: url("${dataUri}"); }`);
  }
  const pages = spec.pages
    .map((p) => {
      // 页级风格覆盖：该页调色板（含恒暗档切 dark）
      const pp = resolveStyleProfile(deckStyleKey, p.style);
      return renderSlide(p, pp.forceDark ? pp.dark : pp.light, assets, imgClassBySrc, pp.typeScale);
    })
    .join("\n");
  const pieVars = [T.brand, T.gold, T.subtle, T.brandSoft, T.border, T.muted]
    .map((c, i) => `--deck-pie-${i}: ${c};`)
    .join(" ");
  const pieVarsDark = [TD.brand, TD.gold, TD.subtle, TD.brandSoft, TD.border, TD.muted]
    .map((c, i) => `--deck-pie-${i}: ${c};`)
    .join(" ");
  const title = escapeHtml(spec.meta.title);
  const author = spec.meta.author ? ` · ${escapeHtml(spec.meta.author)}` : "";
  const fonts = profile.fonts
    ? `${profile.fonts}`
    : `"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif`;
  // 恒暗风格：根变量直接取暗色，无亮色定义与媒体查询
  const rootLight = dark
    ? ""
    : `:root {
  --deck-bg: ${T.bg}; --deck-card: ${T.card}; --deck-fg: ${T.fg}; --deck-subtle: ${T.subtle};
  --deck-brand: ${T.brand}; --deck-brand-soft: ${T.brandSoft}; --deck-gold: ${T.gold};
  --deck-border: ${T.border}; --deck-muted: ${T.muted}; ${pieVars}
}`;
  const rootDark = `@media (prefers-color-scheme: dark) {
  :root {
    --deck-bg: ${TD.bg}; --deck-card: ${TD.card}; --deck-fg: ${TD.fg}; --deck-subtle: ${TD.subtle};
    --deck-brand: ${TD.brand}; --deck-brand-soft: ${TD.brandSoft}; --deck-gold: ${TD.gold};
    --deck-border: ${TD.border}; --deck-muted: ${TD.muted}; ${pieVarsDark}
  }
}`;
  const styleBlocks = [rootLight, dark ? "" : rootDark].filter(Boolean).join("\n");

  return `<!doctype html>
<html lang="zh-CN" data-style="${deckStyleKey}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${styleBlocks}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--deck-bg); color: var(--deck-fg);
  font-family: ${fonts}; }
#stage { position: fixed; inset: 0; overflow: hidden; }
#canvas { width: 1280px; height: 720px; position: absolute; left: 50%; top: 50%;
  box-shadow: 0 24px 80px rgba(0,0,0,.18); border-radius: 12px; overflow: hidden; background: var(--deck-bg); }
.slide { position: absolute; inset: 0; padding: 72px 84px; display: flex; flex-direction: column;
  opacity: 0; visibility: hidden; transition: opacity 280ms ease; background: var(--deck-bg); }
.slide.active { opacity: 1; visibility: visible; }
.slide[data-transition="push"].active { animation: deckPush 320ms ease; }
.slide[data-transition="wipe"].active { animation: deckWipe 320ms ease; }
@keyframes deckPush { from { opacity: 0; transform: translateX(56px); } to { opacity: 1; transform: none; } }
@keyframes deckWipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
header { display: flex; flex-direction: column; gap: 6px; margin-bottom: 30px; }
header .tick { width: 42px; height: 5px; border-radius: 3px; background: var(--deck-accent, var(--deck-brand)); display: block; }
header.decor-bar .tick { width: 100%; height: 2px; border-radius: 0; }
header.decor-none .tick { display: none; }
.slide[data-accent="gold"] { --deck-accent: var(--deck-gold); }
.slide[data-accent="brand"], .slide { --deck-accent: var(--deck-brand); }
.slide[data-align="center"] { align-items: center; text-align: center; }
h2 { margin: 0; font-size: 36px; line-height: 1.25; }
.subtitle { margin: 0; color: var(--deck-subtle); font-size: 18px; }
/* title / section / closing 共通的居中大字骨架 */
.layout-title, .layout-section, .layout-closing { justify-content: center; align-items: center; text-align: center; }
.title-wrap { max-width: 980px; }
.layout-title h1, .layout-section h1, .layout-closing h1 { font-size: 56px; margin: 18px 0 0; line-height: 1.2; }
.layout-title .subtitle, .layout-section .subtitle, .layout-closing .subtitle { margin-top: 16px; font-size: 22px; }
.layout-section { background: var(--deck-brand-soft); }
.layout-section .kicker { margin: 0 0 20px; font-size: 15px; letter-spacing: .35em; text-transform: uppercase; color: var(--deck-subtle); }
.brand-mark { width: 56px; height: 6px; border-radius: 3px; margin: 0 auto;
  background: linear-gradient(90deg, var(--deck-brand), var(--deck-gold)); }
.layout-closing .cta { margin-top: 34px; display: flex; flex-direction: column; gap: 8px; }
.layout-closing .cta p { margin: 0; font-size: 18px; color: var(--deck-fg); background: var(--deck-card);
  border: 1px solid var(--deck-border); border-radius: 10px; padding: 8px 22px; display: inline-block; }
/* bullets / two-col */
.slide > ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 22px; font-size: 23px; line-height: 1.5; }
.slide > ul li { padding-left: 26px; position: relative; }
.slide > ul li::before { content: ""; position: absolute; left: 0; top: .62em; width: 10px; height: 10px;
  border-radius: 3px; background: var(--deck-accent, var(--deck-brand)); }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; flex: 1; }
.col { background: var(--deck-card); border: 1px solid var(--deck-border); border-radius: 14px; padding: 30px 34px; }
.col h3 { margin: 0 0 16px; font-size: 24px; color: var(--deck-brand); }
.col ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 14px; font-size: 19px; }
.col ul li { padding-left: 22px; position: relative; }
.col ul li::before { content: ""; position: absolute; left: 0; top: .6em; width: 8px; height: 8px; border-radius: 2px; background: var(--deck-gold); }
/* quote */
.layout-quote { justify-content: center; }
.layout-quote blockquote { margin: 0; font-size: 38px; line-height: 1.5; font-weight: 500; max-width: 1000px; }
.layout-quote .qmark { color: var(--deck-gold); font-size: 64px; vertical-align: -.3em; margin-right: 10px; }
.attribution { color: var(--deck-subtle); font-size: 20px; text-align: right; margin: 34px 0 0; }
/* image 布局 */
.layout-image { flex-direction: row; gap: 40px; align-items: stretch; }
.layout-image .img-text { flex: 1.1; display: flex; flex-direction: column; justify-content: center; min-width: 0; }
.layout-image .img-text ul { margin: 18px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 14px; font-size: 20px; }
.layout-image .img-text ul li { padding-left: 22px; position: relative; }
.layout-image .img-text ul li::before { content: ""; position: absolute; left: 0; top: .55em; width: 8px; height: 8px; border-radius: 2px; background: var(--deck-accent, var(--deck-brand)); }
.layout-image .img-pane { flex: 1.3; display: flex; flex-direction: column; justify-content: center; min-width: 0; }
/* compose 构图层 */
.layout-compose { padding: 0; }
.c-text { position: absolute; white-space: pre-wrap; }
.c-divider { position: absolute; }
.c-chip { position: absolute; display: flex; align-items: center; justify-content: center; border: 1px solid; border-radius: 8px; font-size: 20px; letter-spacing: 1px; }

/* 页面背景层（z-0）与遮罩；内容层 z-1 —— 布局零干扰 */
.slide-bg { background-size: cover; background-position: center; }
.slide.has-bg > .slide-bg, .slide.has-bg > .slide-scrim { position: absolute; inset: 0; z-index: 0; }
.slide.has-bg > .slide-bg { background-size: cover; background-position: center; }
.slide.has-bg > .slide-scrim { background: #000; }
.slide.has-bg.on-image > *:not(.slide-bg):not(.slide-scrim) { position: relative; z-index: 1; }
.slide.on-image { --deck-fg: #ffffff; --deck-subtle: rgba(255, 255, 255, 0.75); --deck-card: rgba(255, 255, 255, 0.12); --deck-border: rgba(255, 255, 255, 0.25); --deck-muted: rgba(255, 255, 255, 0.08); }
.deckimg { width: 100%; height: 100%; min-height: 320px; background-repeat: no-repeat; background-position: center; background-size: contain; border-radius: 10px; border: 1px solid var(--deck-border); background-color: var(--deck-card); }
.layout-image .img-pane .deckimg { max-height: 560px; }
.img-caption { margin: 10px 0 0; font-size: 15px; color: var(--deck-subtle); text-align: center; }
.layout-image-full { padding: 56px 64px; }
.layout-image-full .img-title { margin: 0 0 18px; font-size: 32px; }
.layout-image-full .img-full { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.layout-image-full .img-full .deckimg { flex: 1; min-height: 0; height: auto; }
.layout-image-full .img-caption { color: var(--deck-subtle); font-size: 16px; margin: 12px 0 0; text-align: center; }
/* big-number */
.layout-big-number { justify-content: center; align-items: center; text-align: center; }
.layout-big-number .num { margin: 0; font-size: 130px; font-weight: 700; letter-spacing: -2px; color: var(--deck-brand); }
.layout-big-number .caption { margin: 18px 0 0; font-size: 24px; color: var(--deck-subtle); }
/* stat-grid */
.stats-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 28px; flex: 1; align-content: center; }
.stat { background: var(--deck-card); border: 1px solid var(--deck-border); border-radius: 14px; padding: 30px 34px; text-align: center; }
.stat .v { margin: 0; font-size: 64px; font-weight: 700; letter-spacing: -1px; color: var(--deck-brand); }
.stat .l { margin: 10px 0 0; font-size: 18px; color: var(--deck-subtle); }
/* chart */
.chart-wrap { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.chart-wrap svg { flex: 1; min-height: 0; width: 100%; }
.legend { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 14px; font-size: 15px; color: var(--deck-subtle); }
.legend span { display: inline-flex; align-items: center; gap: 7px; }
.legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
.chart-wrap .caption { color: var(--deck-subtle); font-size: 16px; margin: 8px 0 0; }
/* HUD */
#hud { position: fixed; right: 18px; bottom: 14px; font-size: 13px; color: var(--deck-subtle);
  background: var(--deck-card); border: 1px solid var(--deck-border); border-radius: 999px; padding: 4px 12px; }
#bar { position: fixed; top: 0; left: 0; right: 0; height: 3px; background: var(--deck-muted); }
#bar i { display: block; height: 100%; width: 0; background: var(--deck-brand); transition: width 280ms ease; }
#deckmark { position: fixed; left: 18px; bottom: 14px; font-size: 12px; color: var(--deck-subtle); }
#notes { position: fixed; inset: auto 0 0 0; max-height: 34vh; overflow: auto; background: var(--deck-card);
  border-top: 2px solid var(--deck-gold); padding: 16px 28px; font-size: 16px; line-height: 1.6;
  color: var(--deck-fg); white-space: pre-wrap; }
#notes[hidden] { display: none; }
#notes b { color: var(--deck-gold); }
${imgCssRules.join("\n")}
${profile.cssOverrides ?? ""}
</style>
</head>
<body>
<div id="bar"><i></i></div>
<div id="stage"><div id="canvas">
${pages}
</div></div>
<div id="deckmark">${title}${author}</div>
<div id="hud">1 / ${spec.pages.length}</div>
<div id="notes" hidden></div>
<script>
(function () {
  var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
  var cur = 0, N = slides.length;
  var hud = document.getElementById("hud");
  var bar = document.querySelector("#bar i");
  var notes = document.getElementById("notes");
  function show(i) {
    cur = Math.max(0, Math.min(N - 1, i));
    slides.forEach(function (s, k) { s.classList.toggle("active", k === cur); });
    hud.textContent = (cur + 1) + " / " + N;
    bar.style.width = (((cur + 1) / N) * 100) + "%";
    notes.innerHTML = "<b>第 " + (cur + 1) + " 页备注</b>\\n" + (slides[cur].getAttribute("data-notes") || "（无）");
  }
  function fit() {
    var s = Math.min(window.innerWidth / 1280, window.innerHeight / 720) * 0.94;
    document.getElementById("canvas").style.transform =
      "translate(-50%, -50%) scale(" + s + ")";
  }
  window.addEventListener("resize", fit); fit(); show(0);
  document.addEventListener("keydown", function (e) {
    if (["ArrowRight", "ArrowDown", "PageDown", " "].indexOf(e.key) >= 0) { e.preventDefault(); show(cur + 1); }
    else if (["ArrowLeft", "ArrowUp", "PageUp"].indexOf(e.key) >= 0) { e.preventDefault(); show(cur - 1); }
    else if (e.key === "Home") { show(0); }
    else if (e.key === "End") { show(N - 1); }
    else if (e.key === "s" || e.key === "S") { notes.hidden = !notes.hidden; }
    else if (e.key === "f" || e.key === "F") {
      if (document.fullscreenElement) { document.exitFullscreen(); } else { document.documentElement.requestFullscreen(); }
    }
  });
  document.getElementById("stage").addEventListener("click", function (e) {
    if (e.clientX < window.innerWidth * 0.3) { show(cur - 1); } else { show(cur + 1); }
  });
  var tx = null;
  document.addEventListener("touchstart", function (e) { tx = e.touches[0].clientX; }, { passive: true });
  document.addEventListener("touchend", function (e) {
    if (tx === null) return;
    var dx = e.changedTouches[0].clientX - tx; tx = null;
    if (dx < -40) show(cur + 1); else if (dx > 40) show(cur - 1);
  }, { passive: true });
})();
</script>
</body>
</html>
`;
}

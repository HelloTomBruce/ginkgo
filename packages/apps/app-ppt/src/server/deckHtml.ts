import { chartSeriesOf, type SlideChartSpec } from "../chartSpec";
import type {
  SlidePage,
  SlideSpec,
} from "../pptSpec";

/** 配图资产表：spec 声明的 src → base64 dataURI（编译器解析沙箱图片后注入） */
export type DeckAssetMap = Record<string, string>;

/**
 * diagram 页素材表：src → 双端渲染素材（编译器经 @ginkgolab/diagram 的
 * exportSvgDocument 解析自包含 .html 后注入）。同源 SVG：HTML 端矢量内联、
 * PPTX 端消费 pngDataUri 光栅化位图。
 */
export interface DeckDiagramAsset {
  /** 展平后的独立 SVG 字符串（deckHtml 内联，缩放不失真） */
  svg: string;
  /** SVG 光栅化 PNG dataURI（deckPptx addImage 嵌图，3× 密度投影/打印够用） */
  pngDataUri: string;
}

export type DeckDiagramMap = Record<string, DeckDiagramAsset>;
import {
  applyDeckOverrides,
  resolveStyleProfile,
  STYLE_PROFILES,
  type DeckPalette,
  type TypeScale,
} from "./deckStyles";
import {
  COMPOSE_IMAGE_CSS,
  COMPOSE_LAYOUT_CSS,
  escapeHtml,
  paletteToCssVars,
  renderComposeHtml,
  STYLE_PREVIEW_FONTS,
} from "../compose/renderHtml";

/**
 * 幻灯片 HTML 渲染器：spec → 单文件横向翻页 HTML。
 * 确定性输出（固定画布 / 风格档变量 / 亮暗双主题），供工作台 iframe 预览
 * 与新窗口放映；产物为离线自包含文件，设计语言收敛于 deckStyles.ts 的
 * STYLE_PROFILES 一张表（4 档：classic / swiss / editorial / dark-tech）。
 *
 * compose 渲染经同构内核（../compose/renderHtml）——与客户端版式预览
 * 组件共用同一实现（预览 = 产物结构保障），本文件只注入资产解析。
 */

// ---------------------------------------------------------------------------
// HTML 编译
// ---------------------------------------------------------------------------

/** 图例项：饼/环逐扇区取色；多序列逐系列取色；单序列类目族沿用类目清单 */
function chartLegendItems(
  chart: SlideChartSpec
): Array<{ label: string; colorVar: string }> {
  if (chart.type === "pie" || chart.type === "donut") {
    return (chart.labels ?? []).map((l, i) => ({
      label: l,
      colorVar: `var(--deck-pie-${i % 6})`,
    }));
  }
  const series = chartSeriesOf(chart);
  if (series.length > 1) {
    return series.map((s, i) => ({
      label: s.name,
      colorVar: `var(--deck-pie-${i % 6})`,
    }));
  }
  if (chart.type === "bar" || chart.type === "line" || chart.type === "area") {
    return (chart.labels ?? []).map((l) => ({ label: l, colorVar: "var(--deck-brand)" }));
  }
  return [];
}

/** heatmap 离散色阶（与 PPTX 侧同映射）：值归一化 → 4 档 muted→brandSoft→brand→gold */
function heatBin(v: number, min: number, max: number): number {
  const t = (v - min) / (max - min || 1);
  return t < 0.25 ? 0 : t < 0.5 ? 1 : t < 0.75 ? 2 : 3;
}

function renderChartSvg(chart: SlideChartSpec, T: DeckPalette): string {
  const W = 640;
  const H = 360;
  const pad = 40;
  const series = chartSeriesOf(chart);
  const palette = [T.brand, T.gold, T.subtle, T.brandSoft, T.border, T.muted];

  // —— 饼 / 环 ——（donut 为带内半径的弧段）
  if (chart.type === "pie" || chart.type === "donut") {
    const values = series[0]?.values ?? [];
    const total = values.reduce((s, v) => s + Math.max(v, 0), 0) || 1;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(W, H) / 2 - pad;
    const rInner = chart.type === "donut" ? r * 0.58 : 0;
    let angle = -Math.PI / 2;
    const slices = values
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
        const color = palette[s.i % palette.length];
        const path =
          rInner > 0
            ? `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L ${(cx + rInner * Math.cos(angle)).toFixed(1)} ${(cy + rInner * Math.sin(angle)).toFixed(1)} A ${rInner} ${rInner} 0 ${large} 0 ${(cx + rInner * Math.cos(angle - sweep)).toFixed(1)} ${(cy + rInner * Math.sin(angle - sweep)).toFixed(1)} Z`
            : `M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
        return `<path d="${path}" fill="${color}" stroke="${T.bg}" stroke-width="2"><title>${escapeHtml(chart.labels?.[s.i] ?? "")}: ${s.v}</title></path>`;
      });
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${slices.join("")}</svg>`;
  }

  // —— 仪表盘：进度环（与 PPTX doughnut 双扇区同语义）+ 中心数值 ——
  if (chart.type === "gauge") {
    const min = typeof chart.min === "number" ? chart.min : 0;
    const max = typeof chart.max === "number" ? chart.max : 100;
    const pct = Math.max(
      0,
      Math.min(100, (((chart.value ?? min) - min) / (max - min || 1)) * 100)
    );
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(W, H) / 2 - pad;
    return `<svg viewBox="0 0 ${W} ${H}" role="img">
<circle cx="${cx}" cy="${cy}" r="${r - 18}" fill="none" stroke="${T.border}" stroke-width="22"/>
<circle cx="${cx}" cy="${cy}" r="${r - 18}" fill="none" stroke="${T.brand}" stroke-width="22" pathLength="100" stroke-dasharray="${pct.toFixed(1)} ${(100 - pct).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>
<text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="52" font-weight="700" fill="${T.fg}">${chart.value ?? ""}</text>
<text x="${cx}" y="${cy + 44}" text-anchor="middle" font-size="14" fill="${T.subtle}">区间 ${min} – ${max}</text>
</svg>`;
  }

  // —— 散点：坐标轴 + 圆点 ——
  if (chart.type === "scatter") {
    const points = chart.points ?? [];
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const xMin = Math.min(...xs, 0);
    const xMax = Math.max(...xs, 1);
    const yMin = Math.min(...ys, 0);
    const yMax = Math.max(...ys, 1);
    const px = (x: number) => pad + ((x - xMin) / (xMax - xMin || 1)) * (W - pad * 2);
    const py = (y: number) => H - pad - ((y - yMin) / (yMax - yMin || 1)) * (H - pad * 2);
    const dots = points
      .map(
        (p, i) =>
          `<circle cx="${px(p.x).toFixed(1)}" cy="${py(p.y).toFixed(1)}" r="6" fill="${palette[i % palette.length]}"><title>${escapeHtml(p.name ?? `点 ${i + 1}`)}: (${p.x}, ${p.y})</title></circle>`
      )
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img">
<line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="${T.border}" stroke-width="1.5"/>
<line x1="${pad}" y1="${pad - 10}" x2="${pad}" y2="${H - pad}" stroke="${T.border}" stroke-width="1.5"/>
${dots}</svg>`;
  }

  // —— heatmap：着色表格（HTML 片段，与 PPTX 着色表格同映射） ——
  if (chart.type === "heatmap") {
    const rows = chart.rows ?? [];
    const columns = chart.columns ?? [];
    const matrix = chart.matrix ?? [];
    const flat = matrix.flat();
    const vMin = Math.min(...flat, 0);
    const vMax = Math.max(...flat, 1);
    const fills = [T.muted, T.brandSoft, T.brand, T.gold];
    const headCells = columns
      .map((c) => `<th scope="col">${escapeHtml(c)}</th>`)
      .join("");
    const bodyRows = rows
      .map((rowName, ri) => {
        const cells = (matrix[ri] ?? [])
          .map((v) => {
            const bin = heatBin(v, vMin, vMax);
            const fg = bin >= 2 ? "#ffffff" : T.fg;
            return `<td style="background:${fills[bin]};color:${fg}">${v}</td>`;
          })
          .join("");
        return `<tr><th scope="row">${escapeHtml(rowName)}</th>${cells}</tr>`;
      })
      .join("");
    return `<table class="chart-heatmap"><thead><tr><th></th>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  }

  // —— table：明细分表 ——
  if (chart.type === "table") {
    const columns = chart.tableColumns ?? [];
    const rows = chart.tableRows ?? [];
    const headCells = columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join("");
    const bodyRows = rows
      .map(
        (row, ri) =>
          `<tr${ri % 2 === 1 ? ' class="zebra"' : ""}>${row
            .map((cell) => `<td>${escapeHtml(cell)}</td>`)
            .join("")}</tr>`
      )
      .join("");
    return `<table class="chart-table"><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  }

  // —— 直角坐标族（bar / stacked-bar / line / area）——
  // combo 双轴语义在独立出口：deckHtml 与 deckPptx 共用同一视觉实现（见 renderComboChartSvg）
  if (chart.type === "combo" && series.length >= 2) {
    return renderComboChartSvg(chart, T);
  }

  const allValues = series.flatMap((s) => s.values);
  const maxV = Math.max(...allValues, 0.000001);
  const minV = Math.min(...allValues, 0);
  const span = maxV - minV || 1;
  const n = Math.max(chart.labels?.length ?? series[0]?.values.length ?? 1, 1);
  const px = (i: number) => pad + (i * (W - pad * 2)) / Math.max(n - 1, 1);
  const py = (v: number) => H - pad - ((v - minV) / span) * (H - pad * 2);
  const labelTags = (i: number) =>
    `<text x="${px(i).toFixed(1)}" y="${H - pad + 22}" text-anchor="middle" font-size="13" fill="${T.subtle}">${escapeHtml(chart.labels?.[i] ?? "")}</text>`;

  // stacked-bar：逐段堆叠
  if (chart.type === "stacked-bar") {
    const slot = (W - pad * 2) / n;
    const bw = Math.min(slot * 0.62, 72);
    const totals = chart.labels?.map((_l, i) => series.reduce((s, ser) => s + (ser.values[i] ?? 0), 0)) ?? [];
    const stackMax = Math.max(...totals, 0.000001);
    const stackSpan = stackMax - Math.min(0, ...totals) || 1;
    const y0 = H - pad;
    const scale = (H - pad * 2) / stackSpan;
    const segments = chart.labels
      ?.map((_l, i) => {
        let acc = 0;
        const rects = series
          .map((ser, si) => {
            const v = ser.values[i] ?? 0;
            const h = Math.abs(v) * scale;
            const y = v >= 0 ? y0 - acc - h : y0 - acc;
            acc += v >= 0 ? h : 0;
            return `<rect x="${(pad + i * slot + (slot - bw) / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 1.5).toFixed(1)}" fill="${palette[si % palette.length]}"><title>${escapeHtml(ser.name)} · ${escapeHtml(chart.labels?.[i] ?? "")}: ${v}</title></rect>`;
          })
          .join("");
        return rects + labelTags(i);
      })
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${segments ?? ""}</svg>`;
  }

  // area：折线带半透明填充（多序列重叠绘制）
  if (chart.type === "area") {
    const shapes = series
      .map((ser, si) => {
        const pts = ser.values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(" ");
        const color = series.length > 1 ? palette[si % palette.length] : T.brand;
        return `<polygon points="${pad},${H - pad} ${pts} ${(pad + ((ser.values.length - 1) * (W - pad * 2)) / Math.max(ser.values.length - 1, 1)).toFixed(1)},${H - pad}" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="3" stroke-linejoin="round"/>`;
      })
      .join("");
    const labelEls = (chart.labels ?? []).map((_l, i) => labelTags(i)).join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${shapes}${labelEls}</svg>`;
  }

  // line：单序列保留原视觉（点标注）；多序列多条 polyline
  if (chart.type === "line") {
    if (series.length > 1) {
      const lines = series
        .map((ser, si) => {
          const pts = ser.values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(" ");
          return `<polyline points="${pts}" fill="none" stroke="${palette[si % palette.length]}" stroke-width="3" stroke-linejoin="round"/>`;
        })
        .join("");
      const labelEls = (chart.labels ?? []).map((_l, i) => labelTags(i)).join("");
      return `<svg viewBox="0 0 ${W} ${H}" role="img">${lines}${labelEls}</svg>`;
    }
    const values = series[0]?.values ?? [];
    const pts = values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
    const dots = values
      .map(
        (v, i) =>
          `<circle cx="${px(i).toFixed(1)}" cy="${py(v).toFixed(1)}" r="5" fill="${T.brand}"><title>${escapeHtml(chart.labels?.[i] ?? "")}: ${v}</title></circle>`
      )
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img"><polyline points="${pts.join(" ")}" fill="none" stroke="${T.brand}" stroke-width="3" stroke-linejoin="round"/>${dots}</svg>`;
  }

  // bar：单序列保留原视觉（最大值柱 gold）；多序列分组并列
  const slot = (W - pad * 2) / n;
  if (series.length > 1) {
    const groupWidth = slot * 0.72;
    const bw = Math.min(groupWidth / series.length, 48);
    const bars = chart.labels
      ?.map((_l, i) => {
        const groupLeft = pad + i * slot + (slot - groupWidth) / 2;
        const rects = series
          .map((ser, si) => {
            const v = ser.values[i] ?? 0;
            const h = ((v - minV) / span) * (H - pad * 2);
            const x = groupLeft + si * bw;
            const y = H - pad - h;
            return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${Math.max(h, 2).toFixed(1)}" rx="3" fill="${palette[si % palette.length]}"><title>${escapeHtml(ser.name)} · ${escapeHtml(chart.labels?.[i] ?? "")}: ${v}</title></rect>`;
          })
          .join("");
        return rects + labelTags(i);
      })
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${bars ?? ""}</svg>`;
  }
  const values = series[0]?.values ?? [];
  const bw = Math.min(slot * 0.62, 72);
  const bars = values
    .map((v, i) => {
      const h = ((v - minV) / span) * (H - pad * 2);
      const x = pad + i * slot + (slot - bw) / 2;
      const y = H - pad - h;
      const color = v === Math.max(...values) ? T.gold : T.brand;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 2).toFixed(1)}" rx="4" fill="${color}"><title>${escapeHtml(chart.labels?.[i] ?? "")}: ${v}</title></rect><text x="${(x + bw / 2).toFixed(1)}" y="${H - pad + 22}" text-anchor="middle" font-size="13" fill="${T.subtle}">${escapeHtml(chart.labels?.[i] ?? "")}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${bars}</svg>`;
}

/**
 * combo（柱线组合）的独立渲染出口——deckHtml 与 deckPptx 共用同一视觉实现
 * （pptxgenjs 4.0.1 原生 combo（IChartMulti 双轴）存在内部缺陷，PPTX 侧经
 * 本函数 + sharp 光栅化嵌图）。双轴语义：柱=series[0] 按柱区间取标尺、
 * 线=series[1] 按线区间取标尺——跨量纲数据（如销量 × 增速%）各自满幅展开，
 * 右侧次轴标注线系列刻度。
 */
export function renderComboChartSvg(chart: SlideChartSpec, T: DeckPalette): string {
  const W = 640;
  const H = 360;
  const pad = 40;
  const padR = 52; // 右侧次轴（线系列）刻度留白
  const series = chartSeriesOf(chart);
  const barValues = series[0]?.values ?? [];
  const lineValues = series[1]?.values ?? [];
  const labels = chart.labels ?? [];
  const n = Math.max(labels.length, 1);

  const barMax = Math.max(...barValues, 0.000001);
  const barMin = Math.min(...barValues, 0);
  const barSpan = barMax - barMin || 1;
  const lineMax = Math.max(...lineValues, 0.000001);
  const lineMin = Math.min(...lineValues, 0);
  const lineSpan = lineMax - lineMin || 1;

  const plotW = W - pad - padR;
  const px = (i: number) => pad + (i * plotW) / Math.max(n - 1, 1);
  const pyBar = (v: number) => H - pad - ((v - barMin) / barSpan) * (H - pad * 2);
  const pyLine = (v: number) => H - pad - ((v - lineMin) / lineSpan) * (H - pad * 2);
  const slot = plotW / n;
  const bw = Math.min(slot * 0.62, 64);
  const fmtAxis = (v: number) => String(Math.round(v * 100) / 100);

  const bars = labels
    .map((_l, i) => {
      const v = barValues[i] ?? 0;
      const h = ((v - barMin) / barSpan) * (H - pad * 2);
      const x = px(i) - bw / 2;
      const y = pyBar(v);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 2).toFixed(1)}" rx="3" fill="${T.brand}"><title>${escapeHtml(labels[i])}: ${v}</title></rect><text x="${px(i).toFixed(1)}" y="${H - pad + 22}" text-anchor="middle" font-size="13" fill="${T.subtle}">${escapeHtml(labels[i])}</text>`;
    })
    .join("");

  // 右轴：线系列区间三档刻度（顶/中/底），轴线与刻度文字沿用 border/subtle
  const axisRight =
    `<line x1="${W - padR}" y1="${pad - 10}" x2="${W - padR}" y2="${H - pad}" stroke="${T.border}" stroke-width="1.5"/>` +
    [0, 0.5, 1]
      .map((t) => {
        const y = H - pad - t * (H - pad * 2);
        return `<text x="${W - padR + 8}" y="${(y + 4).toFixed(1)}" font-size="11" fill="${T.subtle}">${fmtAxis(lineMin + t * lineSpan)}</text>`;
      })
      .join("");

  const linePts = lineValues
    .map((v, i) => `${px(i).toFixed(1)},${pyLine(v).toFixed(1)}`)
    .join(" ");
  const lineDots = lineValues
    .map(
      (v, i) =>
        `<circle cx="${px(i).toFixed(1)}" cy="${pyLine(v).toFixed(1)}" r="4.5" fill="${T.gold}" stroke="${T.bg}" stroke-width="1.5"><title>${escapeHtml(series[1]?.name ?? "")} · ${escapeHtml(labels[i] ?? "")}: ${v}</title></circle>`
    )
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${bars}${axisRight}<polyline points="${linePts}" fill="none" stroke="${T.gold}" stroke-width="3" stroke-linejoin="round"/>${lineDots}</svg>`;
}

/** 页级设计参数 → section 开标签属性（风格覆盖 / 强调色 / 对齐 / 切页动效） */
function slideAttrs(
  page: SlidePage,
  mergedProfile?: import("./deckStyles").StyleProfile,
  deckThemeDark?: boolean
): string {
  let out = "";
  const styleVars: string[] = [];
  if (page.style) {
    // 优先吃已合并 deck 级 token 覆盖的 profile（调用方传入）；缺省回退风格档原表
    const p = mergedProfile ?? STYLE_PROFILES[page.style];
    // 主题判定与 deck 根变量同规则：页级恒暗档或 deck 声明 dark → 页内变量取暗底稿
    const v = (p.forceDark ?? false) || deckThemeDark ? p.dark : p.light;
    // 经共享映射产出 kebab 变量名（--deck-brand-soft），与内核引用侧同源
    styleVars.push(
      ...Object.entries(paletteToCssVars(v)).map(([name, c]) => `${name}:${c}`)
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

// compose 渲染内核已同构化（../compose/renderHtml）——服务端产物与客户端预览
// 共用同一份实现；本文件只注入图片资产表（imgClassBySrc → class 查表）。

function renderPage(
  page: SlidePage,
  T: DeckPalette,
  assets: DeckAssetMap,
  imgClassBySrc: Record<string, string>,
  diagrams: DeckDiagramMap,
  ts: TypeScale,
  mergedProfile?: import("./deckStyles").StyleProfile,
  deckThemeDark?: boolean
): string {
  const notes = escapeHtml(page.notes ?? "");
  const notesAttr = `data-notes="${notes}"`;
  // 声明了元素动效（或缺省自动编排）的页面：子元素在激活时交错入场
  const animAttr =
    page.animations === undefined || page.animations.length > 0
      ? ' data-anim="1"'
      : "";
  const pageAttrs = slideAttrs(page, mergedProfile, deckThemeDark);
  const header = page.title
    ? `<header class="decor-${page.decor ?? "tick"}"><i class="tick"></i><h2>${escapeHtml(page.title)}</h2>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</header>`
    : "";

  switch (page.layout) {
    case "title":
      return `<section class="slide layout-title" ${notesAttr}${animAttr}${pageAttrs}><div class="title-wrap"><div class="brand-mark"></div><h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</div></section>`;
    case "section":
      return `<section class="slide layout-section" ${notesAttr}${animAttr}${pageAttrs}><div class="title-wrap">${page.kicker ? `<p class="kicker">${escapeHtml(page.kicker)}</p>` : ""}<h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</div></section>`;
    case "compose": {
      // 构图层：元素绝对定位自管画布，页面无默认内边距（渲染走同构内核）
      const els = renderComposeHtml(page.compose, ts, (src) => imgClassBySrc[src] ?? "");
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
      const legend = chartLegendItems(chart)
        .map(
          (item) =>
            `<span><i style="background:${item.colorVar}"></i>${escapeHtml(item.label)}</span>`
        )
        .join("");
      const legendHtml = legend ? `<div class="legend">${legend}</div>` : "";
      return `<section class="slide layout-chart" ${notesAttr}${animAttr}${pageAttrs}>${header}<div class="chart-wrap">${renderChartSvg(chart, T)}${legendHtml}${chart.caption ? `<p class="caption">${escapeHtml(chart.caption)}</p>` : ""}</div></section>`;
    }
    case "diagram": {
      // diagram 页：编译器已把沙箱 .html 解析为展平 SVG 内联（活动内容已剥离）。
      // 编译是唯一渲染入口——缺失文件在 resolveDiagramAssets 即抛错，不会走到这里；
      // 占位分支仅作防御兜底（diagrams 表直构场景如测试）。SVG 以 CSS 尺寸约束
      // contain 适配内容区
      const asset = page.diagram ? diagrams[page.diagram.src] : undefined;
      const body = asset
        ? `<div class="diagram-wrap">${asset.svg}</div>`
        : `<div class="diagram-wrap diagram-placeholder"><p>示意图未就绪：${escapeHtml(page.diagram?.src ?? "")}</p><p class="ph-hint">在沙箱创建该文件并通过 diagram_check 后重新编译</p></div>`;
      const cap = page.diagram?.caption
        ? `<p class="caption">${escapeHtml(page.diagram.caption)}</p>`
        : "";
      return `<section class="slide layout-diagram" ${notesAttr}${animAttr}${pageAttrs}>${header}${body}${cap}</section>`;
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
  diagrams: DeckDiagramMap,
  ts: TypeScale,
  mergedProfile?: import("./deckStyles").StyleProfile,
  deckThemeDark?: boolean
): string {
  return withBackgroundLayers(
    page,
    imgClassBySrc,
    renderPage(page, T, assets, imgClassBySrc, diagrams, ts, mergedProfile, deckThemeDark)
  );
}

/** spec → 单文件横向翻页 HTML（自包含：配图内联为 dataURI、diagram 内联 SVG、无外链、风格档化） */
export function renderDeckHtml(
  spec: SlideSpec,
  assets: DeckAssetMap = {},
  diagrams: DeckDiagramMap = {}
): string {
  const deckStyleKey = spec.style ?? "classic";
  // deck 级 palette/typeScale 覆盖合并进风格档（预览确认的设计 token 固化处）
  const profile = applyDeckOverrides(STYLE_PROFILES[deckStyleKey], spec);
  // 主题判定与 PPTX/previewDsl 同规则：恒暗档或 deck 声明 dark → 强制暗色根变量；
  // theme: light 不输出暗色媒体查询（仅 auto 且非暗色才跟随系统）——三面（HTML/PPTX/预览）一致
  const theme = spec.theme ?? "auto";
  const dark = (profile.forceDark ?? false) || theme === "dark";
  const darkMq = !dark && theme === "auto";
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
      // 页级风格覆盖：该页调色板（含恒暗档切 dark）；deck 级 token 覆盖在页级档之上仍生效
      const pp = applyDeckOverrides(resolveStyleProfile(deckStyleKey, p.style), spec);
      return renderSlide(p, pp.forceDark ? pp.dark : pp.light, assets, imgClassBySrc, diagrams, pp.typeScale, pp, dark);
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
  const fonts =
    profile.fonts ?? STYLE_PREVIEW_FONTS[deckStyleKey] ?? STYLE_PREVIEW_FONTS.classic;
  // 恒暗风格：根变量直接取暗底稿（无亮色定义与媒体查询）；否则亮底稿 + 暗色媒体查询
  const rootMain = dark
    ? `:root {
  --deck-bg: ${TD.bg}; --deck-card: ${TD.card}; --deck-fg: ${TD.fg}; --deck-subtle: ${TD.subtle};
  --deck-brand: ${TD.brand}; --deck-brand-soft: ${TD.brandSoft}; --deck-gold: ${TD.gold};
  --deck-border: ${TD.border}; --deck-muted: ${TD.muted}; ${pieVarsDark}
}`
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
  const styleBlocks = [rootMain, darkMq ? rootDark : ""].filter(Boolean).join("\n");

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
/* compose 构图层（CSS 与渲染内核同源，勿在此单独改） */
${COMPOSE_LAYOUT_CSS}

/* 页面背景层（z-0）与遮罩；内容层 z-1 —— 布局零干扰 */
.slide-bg { background-size: cover; background-position: center; }
.slide.has-bg > .slide-bg, .slide.has-bg > .slide-scrim { position: absolute; inset: 0; z-index: 0; }
.slide.has-bg > .slide-bg { background-size: cover; background-position: center; }
.slide.has-bg > .slide-scrim { background: #000; }
.slide.has-bg.on-image > *:not(.slide-bg):not(.slide-scrim) { position: relative; z-index: 1; }
.slide.on-image { --deck-fg: #ffffff; --deck-subtle: rgba(255, 255, 255, 0.75); --deck-card: rgba(255, 255, 255, 0.12); --deck-border: rgba(255, 255, 255, 0.25); --deck-muted: rgba(255, 255, 255, 0.08); }
${COMPOSE_IMAGE_CSS}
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
/* diagram（@ginkgolab/diagram 产出的展平 SVG 内联；contain 适配内容区） */
.diagram-wrap { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
.diagram-wrap svg { width: 100%; height: 100%; max-width: 100%; max-height: 100%; }
.diagram-wrap.diagram-placeholder { border: 1px dashed var(--deck-border); border-radius: 12px; flex-direction: column; gap: 6px; color: var(--deck-subtle); font-size: 16px; }
.diagram-wrap.diagram-placeholder p { margin: 0; }
.diagram-wrap.diagram-placeholder .ph-hint { font-size: 13px; opacity: .8; }
.layout-diagram .caption { color: var(--deck-subtle); font-size: 16px; margin: 8px 0 0; text-align: center; }
.legend { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 14px; font-size: 15px; color: var(--deck-subtle); }
.legend span { display: inline-flex; align-items: center; gap: 7px; }
.legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
.chart-wrap .caption { color: var(--deck-subtle); font-size: 16px; margin: 8px 0 0; }
/* chart: heatmap / table（HTML 表格片段与 SVG 同容器） */
.chart-wrap table { width: 100%; border-collapse: collapse; font-size: 18px; background: var(--deck-card);
  border: 1px solid var(--deck-border); border-radius: 12px; overflow: hidden; }
.chart-wrap th, .chart-wrap td { padding: 10px 14px; text-align: center; border: 1px solid var(--deck-border); }
.chart-wrap thead th { background: var(--deck-brand); color: #ffffff; font-weight: 600; }
.chart-wrap tbody th[scope="row"] { background: var(--deck-brand-soft); color: var(--deck-fg); font-weight: 500; }
.chart-wrap table.chart-table tbody tr.zebra { background: var(--deck-bg); }
.chart-wrap td { color: inherit; }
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
    notes.textContent = "";
    var nb = document.createElement("b");
    nb.textContent = "第 " + (cur + 1) + " 页备注";
    notes.appendChild(nb);
    notes.appendChild(document.createTextNode("\\n" + (slides[cur].getAttribute("data-notes") || "（无）")));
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

import PptxGenJS from "pptxgenjs";
import { loadSharp } from "./sharpRuntime";
import type { DeckPalette, TypeScale } from "./deckStyles";
import { applyDeckOverrides, STYLE_PROFILES } from "./deckStyles";
import { applySlideTransitions, applySlideAnimations } from "./slideMotion";
import type {
  ComposeColor,
  ComposeElement,
  SlidePage,
  SlideSpec,
} from "../pptSpec";
import { chartSeriesOf, type SlideChartSpec } from "../chartSpec";
import type { DeckAssetMap, DeckDiagramMap } from "./deckHtml";
import { renderComboChartSvg } from "./deckHtml";

/**
 * PPTX 构建（pptxgenjs）：spec → 原生可编辑演示文稿。
 * 风格档提供几何参数（边距/标题位/装饰）与同源调色板；
 * 切页/元素动效由 slideMotion 后处理注入（pptxgenjs 无动效 API）。
 */

type PptxTheme = Record<keyof DeckPalette, string>;

const toPptxColor = (hex: string): string => hex.replace("#", "").toUpperCase();

function paletteToTheme(p: DeckPalette): PptxTheme {
  return {
    bg: toPptxColor(p.bg),
    card: toPptxColor(p.card),
    fg: toPptxColor(p.fg),
    subtle: toPptxColor(p.subtle),
    brand: toPptxColor(p.brand),
    brandSoft: toPptxColor(p.brandSoft),
    gold: toPptxColor(p.gold),
    border: toPptxColor(p.border),
    muted: toPptxColor(p.muted),
  };
}

/** heatmap 离散色阶（与 HTML 侧 heatBin 同映射）：值归一化 → 4 档 muted→brandSoft→brand→gold */
function heatBinPptx(v: number, min: number, max: number): number {
  const t = (v - min) / (max - min || 1);
  return t < 0.25 ? 0 : t < 0.5 ? 1 : t < 0.75 ? 2 : 3;
}

interface ChartTheme {
  ST: PptxTheme;
  SUB: string;
  geom: { padX: number; bodyTop: number };
  title: string;
}

/** 表格单元格工厂（返回类型注解收窄 align/valign 字面量，规避 TableCell 宽 string 报错） */
const tableCell = (
  text: string,
  opts: { fill: string; color: string; bold?: boolean; fontSize?: number }
): PptxGenJS.TableCell => ({
  text,
  options: {
    fill: { color: opts.fill },
    color: opts.color,
    ...(opts.bold ? { bold: true } : {}),
    align: "center",
    valign: "middle",
    fontSize: opts.fontSize ?? 12,
  },
});

/**
 * chart 布局的 PPTX 渲染（11 类型）：
 * - 原生图表：bar / stacked-bar（barGrouping）/ line / area / combo（IChartMulti 双轴）/
 *   pie / donut（holeSize）/ scatter（首数组为 X 轴取值的 pptxgenjs 契约）；
 * - 确定性降级：gauge → 双扇区 doughnut 进度环 + 中心数值叠层；
 *   heatmap → 着色表格（4 档离散色阶，与 HTML 侧同映射）；table → 原生 addTable。
 */
async function renderChartPptx(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  chart: SlideChartSpec,
  theme: ChartTheme
): Promise<void> {
  const { ST, SUB, geom, title } = theme;
  const box = { x: geom.padX + 0.3, y: geom.bodyTop, w: 13.33 - (geom.padX + 0.3) * 2, h: 4.6 };
  const series =
    Array.isArray(chart.series) && chart.series.length > 0
      ? // 多序列缺省名经共享 chartSeriesOf（「系列 N」）——与 HTML 图例同源，预览与产物一致
        chartSeriesOf(chart).map((s) => ({
          name: s.name,
          labels: chart.labels ?? [],
          values: s.values,
        }))
      : [{ name: title, labels: chart.labels ?? [], values: chart.values ?? [] }];
  const baseOpts = {
    ...box,
    chartColors: [ST.brand, ST.gold, ST.subtle, ST.brandSoft],
    legendPos: "b" as const,
    catAxisLabelColor: ST.subtle,
    valAxisLabelColor: ST.subtle,
    dataLabelColor: ST.fg,
  };

  switch (chart.type) {
    case "pie":
    case "donut":
      slide.addChart(
        chart.type === "donut" ? pptx.ChartType.doughnut : pptx.ChartType.pie,
        series.slice(0, 1),
        {
          ...baseOpts,
          showLegend: true,
          ...(chart.type === "donut" ? { holeSize: 60 } : {}),
        }
      );
      break;
    case "area":
      slide.addChart(pptx.ChartType.area, series, {
        ...baseOpts,
        showLegend: series.length > 1,
      });
      break;
    case "line":
      slide.addChart(pptx.ChartType.line, series, {
        ...baseOpts,
        showLegend: series.length > 1,
      });
      break;
    case "bar":
      slide.addChart(pptx.ChartType.bar, series, {
        ...baseOpts,
        showLegend: series.length > 1,
      });
      break;
    case "stacked-bar":
      slide.addChart(pptx.ChartType.bar, series, {
        ...baseOpts,
        barGrouping: "stacked",
        showLegend: true,
      });
      break;
    case "combo": {
      // pptxgenjs 4.0.1 原生 combo（IChartMulti 双轴/同轴各形态）存在内部缺陷：
      // plotArea.fill.color 被合并成对象 → genXmlColorSelection 抛 TypeError。
      // 降级（方案内既定路径）：复用 HTML 侧 combo SVG 渲染（与 deck 预览逐像素同源，
      // 双轴语义一致——柱/线各按自身区间标尺，见 renderComboChartSvg）
      // → sharp 光栅化 PNG 嵌页；代价是该页图表非原生可编辑，语义无损。
      const svg = renderComboChartSvg(chart, {
        bg: `#${ST.bg}`,
        card: `#${ST.card}`,
        fg: `#${ST.fg}`,
        subtle: `#${ST.subtle}`,
        brand: `#${ST.brand}`,
        brandSoft: `#${ST.brandSoft}`,
        gold: `#${ST.gold}`,
        border: `#${ST.border}`,
        muted: `#${ST.muted}`,
      });
      const png = await (await loadSharp())(Buffer.from(svg, "utf8")).png().toBuffer();
      slide.addImage({
        data: `data:image/png;base64,${png.toString("base64")}`,
        ...box,
      });
      break;
    }
    case "scatter": {
      // pptxgenjs 散点契约：首数组为 X 轴取值，其后各数组为 Y 序列
      const xs = (chart.points ?? []).map((p) => p.x);
      const ys = (chart.points ?? []).map((p) => p.y);
      slide.addChart(
        pptx.ChartType.scatter,
        [
          { name: "X", values: xs },
          { name: title, values: ys },
        ],
        {
          ...box,
          chartColors: [ST.brand],
          lineSize: 0,
          catAxisLabelColor: ST.subtle,
          valAxisLabelColor: ST.subtle,
        }
      );
      break;
    }
    case "gauge": {
      const min = typeof chart.min === "number" ? chart.min : 0;
      const max = typeof chart.max === "number" ? chart.max : 100;
      const pct = Math.max(
        0,
        Math.min(100, (((chart.value ?? min) - min) / (max - min || 1)) * 100)
      );
      slide.addChart(
        pptx.ChartType.doughnut,
        [{ name: "gauge", labels: ["达成", "剩余"], values: [pct, 100 - pct] }],
        {
          ...box,
          chartColors: [ST.brand, ST.border],
          holeSize: 70,
          showLegend: false,
          showValue: false,
          showLabel: false,
          dataBorder: { pt: 1, color: ST.bg },
        }
      );
      // doughnut 无原生中心文本：数值/区间叠层居中放置
      slide.addText(
        [
          {
            text: String(chart.value ?? ""),
            options: { fontSize: 40, bold: true, color: ST.fg, breakLine: true },
          },
          { text: `区间 ${min} – ${max}`, options: { fontSize: 12, color: SUB } },
        ],
        {
          x: box.x + box.w / 2 - 1.5,
          y: box.y + box.h / 2 - 0.9,
          w: 3.0,
          h: 1.8,
          align: "center",
          valign: "middle",
        }
      );
      break;
    }
    case "heatmap": {
      const rows = chart.rows ?? [];
      const columns = chart.columns ?? [];
      const matrix = chart.matrix ?? [];
      const flat = matrix.flat();
      const vMin = Math.min(...flat, 0);
      const vMax = Math.max(...flat, 1);
      const fills = [ST.muted, ST.brandSoft, ST.brand, ST.gold];
      const tableRows: PptxGenJS.TableRow[] = [
        [
          tableCell("", { fill: ST.brand, color: "FFFFFF" }),
          ...columns.map((c) => tableCell(c, { fill: ST.brand, color: "FFFFFF", bold: true })),
        ],
        ...rows.map((rowName, ri) => [
          tableCell(rowName, { fill: ST.brandSoft, color: ST.fg }),
          ...(matrix[ri] ?? []).map((v) => {
            const bin = heatBinPptx(v, vMin, vMax);
            return tableCell(String(v), {
              fill: fills[bin],
              color: bin >= 2 ? "FFFFFF" : ST.fg,
            });
          }),
        ]),
      ];
      const colW = box.w / (columns.length + 1);
      slide.addTable(tableRows, {
        x: box.x,
        y: box.y,
        w: box.w,
        colW: [colW, ...Array<number>(columns.length).fill(colW)],
        border: { type: "solid", pt: 0.5, color: ST.border },
        rowH: Math.min(0.5, box.h / (rows.length + 1)),
      });
      break;
    }
    case "table": {
      const columns = chart.tableColumns ?? [];
      const rows = chart.tableRows ?? [];
      const tableRows: PptxGenJS.TableRow[] = [
        columns.map((c) =>
          tableCell(c, { fill: ST.brand, color: "FFFFFF", bold: true, fontSize: 13 })
        ),
        ...rows.map((row, ri) =>
          row.map((cell) =>
            tableCell(cell, {
              fill: ri % 2 === 1 ? ST.bg : ST.card,
              color: ST.fg,
            })
          )
        ),
      ];
      const colW = box.w / Math.max(columns.length, 1);
      slide.addTable(tableRows, {
        x: box.x,
        y: box.y,
        w: box.w,
        colW: Array<number>(columns.length).fill(colW),
        border: { type: "solid", pt: 0.5, color: ST.border },
        rowH: Math.min(0.5, box.h / (rows.length + 1)),
      });
      break;
    }
  }

  if (chart.caption) {
    slide.addText(chart.caption, {
      x: geom.padX + 0.3,
      y: 6.4,
      w: 13.33 - (geom.padX + 0.3) * 2,
      h: 0.5,
      fontSize: 13,
      color: SUB,
    });
  }
}

async function addPptxSlide(
  pptx: PptxGenJS,
  page: SlidePage,
  T: PptxTheme,
  assets: DeckAssetMap,
  diagrams: DeckDiagramMap,
  deckStyleKey: keyof typeof STYLE_PROFILES,
  deckSpec?: SlideSpec
): Promise<void> {
  const slide = pptx.addSlide();
  // 页级风格覆盖（deck 级 token 覆盖在页级档之上仍生效）
  const styleKey = page.style ?? deckStyleKey;
  const styleProfile = deckSpec
    ? applyDeckOverrides(STYLE_PROFILES[styleKey], deckSpec)
    : STYLE_PROFILES[styleKey];
  // compose 字阶与 HTML 端对齐：吃页级 style 覆盖合并后的字阶表（非仅 deck 级）
  const ts: TypeScale = styleProfile.typeScale;
  const geom = styleProfile.pptx;
  const slideTheme = styleProfile.forceDark
    ? paletteToTheme(styleProfile.dark)
    : T;
  const ST = slideTheme;
  slide.background = { color: ST.bg };

  // 页面背景（独立层）：src → 原生 slide.background（预裁剪 16:9 铺满不失真）
  // + scrim 半透明遮罩；scrim ≥ 0.3 时该页文字自动切白（与 HTML on-image 同规则）
  const bg = page.background;
  let onImage = false;
  if (bg?.src) {
    const dataUri = assets[bg.src] ?? "";
    if (dataUri) {
      slide.background = { data: dataUri };
      const scrim = typeof bg.scrim === "number" ? bg.scrim : 0.45;
      if (scrim > 0) {
        slide.addShape(pptx.ShapeType.rect, {
          x: 0, y: 0, w: 13.33, h: 7.5,
          fill: { color: "000000", transparency: Math.round((1 - scrim) * 100) },
        });
      }
      onImage = scrim >= 0.3;
    }
  } else if (bg?.color) {
    slide.background = { color: toPptxColor(bg.color) };
  }
  const FG = onImage ? "FFFFFF" : ST.fg;
  const SUB = onImage ? "D9D9D9" : ST.subtle;

  const align = page.align === "center" ? "center" : "left";
  const accentColor = page.accent === "gold" ? ST.gold : ST.brand;

  const addTitle = () => {
    if (!page.title) return;
    // 页眉装饰（风格档决定形状；页级 decor 可覆盖）
    const decor = page.decor ?? geom.decor;
    if (decor === "tick") {
      slide.addShape(pptx.ShapeType.rect, {
        x: geom.padX, y: geom.titleY - 0.08, w: 0.5, h: 0.07,
        fill: { color: accentColor },
      });
    } else if (decor === "bar") {
      slide.addShape(pptx.ShapeType.rect, {
        x: 0, y: 0, w: 13.33, h: 0.05,
        fill: { color: ST.fg },
      });
    }
    slide.addText(page.title, {
      x: geom.padX, y: geom.titleY, w: 13.33 - geom.padX * 2, h: 0.9,
      fontSize: geom.titleSize, bold: true, color: FG, align,
    });
  };

  switch (page.layout) {
    case "title":
      slide.addText(page.title ?? "", {
        x: 1.2, y: 2.5, w: 10.9, h: 1.6, fontSize: 44, bold: true,
        color: FG, align: "center",
      });
      if (page.subtitle) {
        slide.addText(page.subtitle, {
          x: 1.2, y: 4.2, w: 10.9, h: 0.8, fontSize: 20, color: SUB, align: "center",
        });
      }
      break;
    case "section": {
      if (page.kicker) {
        slide.addText(page.kicker, {
          x: 1.2, y: 2.0, w: 10.9, h: 0.5, fontSize: 14,
          color: ST.subtle, align: "center", charSpacing: 12,
        });
      }
      slide.addText(page.title ?? "", {
        x: 1.2, y: 2.6, w: 10.9, h: 1.5, fontSize: 40, bold: true,
        color: FG, align: "center",
      });
      if (page.subtitle) {
        slide.addText(page.subtitle, {
          x: 1.2, y: 4.2, w: 10.9, h: 0.8, fontSize: 18, color: SUB, align: "center",
        });
      }
      break;
    }
    case "bullets":
      addTitle();
      slide.addText(
        (page.bullets ?? []).map((b) => ({
          text: b,
          options: { bullet: { characterCode: "25AA", indent: 14 }, breakLine: true },
        })),
        {
          x: geom.padX + 0.3, y: geom.bodyTop, w: 13.33 - (geom.padX + 0.3) * 2, h: 5.0,
          fontSize: 18, color: FG, lineSpacingMultiple: 1.4, align,
        }
      );
      break;
    case "two-col": {
      addTitle();
      const [left, right] = page.columns ?? [{}, {}];
      const colW = (13.33 - geom.padX * 2 - 0.4) / 2;
      const renderCol = (c: { heading?: string; bullets?: string[] }) =>
        [
          c.heading ? { text: c.heading, options: { fontSize: 20, bold: true, color: ST.brand, breakLine: true } } : null,
          ...(c.bullets ?? []).map((b) => ({ text: b, options: { bullet: { characterCode: "25A0" }, breakLine: true } })),
        ].filter(Boolean);
      slide.addText(renderCol(left) as never, {
        x: geom.padX, y: geom.bodyTop, w: colW, h: 5.0, fontSize: 16, color: FG,
      });
      slide.addText(renderCol(right) as never, {
        x: geom.padX + colW + 0.4, y: geom.bodyTop, w: colW, h: 5.0, fontSize: 16, color: FG,
      });
      break;
    }
    case "quote":
      slide.addText(page.quote ?? "", {
        x: 1.0, y: 2.2, w: 11.3, h: 2.6, fontSize: 30, italic: true, color: FG, align,
      });
      if (page.attribution) {
        slide.addText(`—— ${page.attribution}`, {
          x: 6.0, y: 5.3, w: 6.3, h: 0.6, fontSize: 16, color: SUB, align: "right",
        });
      }
      break;
    case "big-number":
      slide.addText(page.number ?? "", {
        x: 1.2, y: 2.0, w: 10.9, h: 2.4, fontSize: 96, bold: true,
        color: accentColor, align: "center",
      });
      if (page.caption) {
        slide.addText(page.caption, {
          x: 1.2, y: 4.6, w: 10.9, h: 0.8, fontSize: 20, color: SUB, align: "center",
        });
      }
      break;
    case "stat-grid": {
      addTitle();
      const stats = page.stats ?? [];
      const cols = stats.length <= 2 ? stats.length || 1 : 2;
      const rows = Math.ceil(stats.length / cols) || 1;
      const cellW = (13.33 - geom.padX * 2 - 0.4 * (cols - 1)) / cols;
      const cellH = Math.min((7.5 - geom.bodyTop - 0.5) / rows, 2.6);
      stats.forEach((s, i) => {
        const cx = geom.padX + (i % cols) * (cellW + 0.4);
        const cy = geom.bodyTop + Math.floor(i / cols) * (cellH + 0.3);
        slide.addText(
          [
            { text: s.value, options: { fontSize: 44, bold: true, color: ST.brand, breakLine: true } },
            { text: s.label, options: { fontSize: 15, color: SUB } },
          ],
          { x: cx, y: cy, w: cellW, h: cellH, align: "center", valign: "middle" }
        );
      });
      break;
    }
    case "image": {
      addTitle();
      const src = page.image ? (assets[page.image.src] ?? "") : "";
      if (!src) break;
      const full = page.image?.position === "full";
      const imgOpts = full
        ? { x: 0.6, y: 1.3, w: 12.1, h: 5.3 }
        : { x: 6.3, y: geom.bodyTop, w: 6.4, h: 4.8 };
      // sizing cover/contain：按比例填充/适配，杜绝强行拉伸失真
      slide.addImage({
        data: src,
        ...imgOpts,
        sizing: { type: full ? "cover" : "contain", w: imgOpts.w, h: imgOpts.h },
      });
      if (page.image?.caption) {
        slide.addText(page.image.caption, {
          x: imgOpts.x, y: full ? 6.7 : 6.35, w: imgOpts.w, h: 0.4,
          fontSize: 13, color: SUB, align: "center",
        });
      }
      break;
    }
    case "chart": {
      addTitle();
      await renderChartPptx(pptx, slide, page.chart!, { ST, SUB, geom, title: page.title ?? "series" });
      break;
    }
    case "diagram": {
      // diagram 页：@ginkgolab/diagram 产出的自由排版 SVG 无法映射 pptx 原生
      // chart/shape，SVG 直嵌对 WPS 兼容不可靠 → 编译器已光栅化的高清 PNG 嵌页
      // （与 combo 降级同款先例）。可整体选中/移动/缩放；改图回沙箱改源后重编译。
      addTitle();
      const asset = page.diagram ? diagrams[page.diagram.src] : undefined;
      const box = { x: geom.padX + 0.3, y: geom.bodyTop, w: 13.33 - (geom.padX + 0.3) * 2, h: 4.6 };
      if (asset) {
        slide.addImage({
          data: asset.pngDataUri,
          ...box,
          sizing: { type: "contain", w: box.w, h: box.h },
        });
      } else {
        // 防御兜底（编译主链路缺失即在 resolveDiagramAssets 抛错，不会走到这里）：
        // 与 HTML 端占位框同语义——不留静默空白页
        slide.addText(
          [
            { text: "示意图未就绪", options: { fontSize: 16, color: SUB, breakLine: true } },
            { text: page.diagram?.src ?? "", options: { fontSize: 12, color: SUB } },
          ],
          {
            ...box,
            align: "center",
            valign: "middle",
            fill: { color: ST.card },
            line: { color: ST.border, width: 1, dashType: "dash" },
          }
        );
      }
      if (page.diagram?.caption) {
        slide.addText(page.diagram.caption, {
          x: geom.padX + 0.3,
          y: 6.4,
          w: 13.33 - (geom.padX + 0.3) * 2,
          h: 0.5,
          fontSize: 13,
          color: SUB,
        });
      }
      break;
    }
    case "closing":
      slide.addText(page.title ?? "", {
        x: 1.2, y: 2.3, w: 10.9, h: 1.4, fontSize: 44, bold: true,
        color: FG, align: "center",
      });
      if (page.subtitle) {
        slide.addText(page.subtitle, {
          x: 1.2, y: 3.9, w: 10.9, h: 0.8, fontSize: 20, color: SUB, align: "center",
        });
      }
      if (page.cta?.length) {
        slide.addText(
          page.cta.map((c) => ({ text: c, options: { breakLine: true } })),
          {
            x: 3.0, y: 4.9, w: 7.33, h: 1.6, fontSize: 16, color: FG,
            align: "center", lineSpacingMultiple: 1.5,
          }
        );
      }
      break;
  }

  if (page.layout === "compose" && page.compose?.length) {
    renderComposePptx(pptx, slide, page.compose, ts, ST, onImage, assets);
  }

  if (page.notes?.trim()) slide.addNotes(page.notes);
}


/** compose 坐标/尺寸：px → inch（÷96，LAYOUT_WIDE @96dpi 与 HTML 画布 1:1） */
const px2in = (px: number): number => Math.round((px / 96) * 10000) / 10000;
/** compose 字号：px → pt（×0.75） */
const px2pt = (px: number): number => Math.round(px * 0.75 * 10) / 10;

function renderComposePptx(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  els: ComposeElement[],
  ts: TypeScale,
  ST: PptxTheme,
  onImage: boolean,
  assets: DeckAssetMap
): void {
  // on-image 时正文/次要色切换白系（与 HTML on-image token 同规则）
  const C = (color: ComposeColor | undefined, fallback: keyof PptxTheme): string => {
    const key = (color ?? fallback) as keyof PptxTheme;
    if (onImage && key === "fg") return "FFFFFF";
    if (onImage && key === "subtle") return "D9D9D9";
    return ST[key];
  };
  for (const el of els) {
    switch (el.type) {
      case "text": {
        const fs = ts[el.scale];
        const lh = el.lineHeight ?? 1.4;
        const h = el.h ?? (fs * lh * Math.max(Math.ceil(el.text.length / Math.max(Math.floor(el.w / fs), 1)), 1));
        slide.addText(el.text, {
          x: px2in(el.x), y: px2in(el.y), w: px2in(el.w), h: px2in(h),
          fontSize: px2pt(fs),
          bold: el.weight === "bold",
          color: C(el.color, "fg"),
          align: el.align ?? "left",
          valign: "top",
          lineSpacingMultiple: lh,
          ...(el.letterSpacing ? { charSpacing: el.letterSpacing * 0.75 } : {}),
        });
        break;
      }
      case "divider": {
        slide.addShape(pptx.ShapeType.rect, {
          x: px2in(el.x), y: px2in(el.y), w: px2in(el.w),
          h: px2in(el.thickness ?? 1),
          fill: { color: C(el.color, "border") },
        });
        break;
      }
      case "image": {
        const dataUri = assets[el.src] ?? "";
        if (!dataUri) break;
        slide.addImage({
          data: dataUri,
          x: px2in(el.x), y: px2in(el.y), w: px2in(el.w), h: px2in(el.h),
          sizing: { type: el.fit ?? "cover", w: px2in(el.w), h: px2in(el.h) },
        });
        break;
      }
      case "chip": {
        const h = el.h ?? 56;
        slide.addText(el.text, {
          shape: pptx.ShapeType.roundRect,
          x: px2in(el.x), y: px2in(el.y), w: px2in(el.w), h: px2in(h),
          fill: { color: ST.card },
          line: { color: C(el.color, "brand"), width: 1 },
          fontSize: px2pt(20),
          color: C(el.color, "fg"),
          align: "center",
          valign: "middle",
          charSpacing: 1,
          rectRadius: 0.08,
        });
        break;
      }
      case "card": {
        // 玻璃卡片：roundRect 矢量 + 填充透明度（与 HTML opacity 对应；可编辑、不锁分辨率）
        // 缺省与内核同源：radius 16、opacity 1、NaN 回落缺省（Number(x)||0 会把 NaN 变 0，双端不一致）
        const oRaw = el.opacity === undefined ? 1 : Number(el.opacity);
        const opacity = Number.isFinite(oRaw) ? Math.min(Math.max(oRaw, 0), 1) : 1;
        const rRaw = el.radius === undefined ? 16 : Number(el.radius);
        const radius = Math.min(Math.max(Number.isFinite(rRaw) ? rRaw : 16, 0), 200);
        const maxRadiusIn = px2in(Math.min(el.w, el.h)) / 2;
        slide.addShape(pptx.ShapeType.roundRect, {
          x: px2in(el.x), y: px2in(el.y), w: px2in(el.w), h: px2in(el.h),
          fill: { color: C(el.fill, "card"), transparency: Math.round((1 - opacity) * 100) },
          ...(el.border ? { line: { color: C(el.borderColor, "border"), width: 1 } } : {}),
          rectRadius: Math.min(px2in(radius), maxRadiusIn),
        });
        break;
      }
    }
  }
}

/** spec → PPTX Buffer（风格档几何 + 同源调色板；auto 主题取 light 底稿保证确定性） */
export async function specToPptxBuffer(
  spec: SlideSpec,
  opts?: { sandboxDir?: string; assets?: DeckAssetMap; diagrams?: DeckDiagramMap }
): Promise<Buffer> {
  const assets = opts?.assets ?? {};
  const diagrams = opts?.diagrams ?? {};
  const styleKey = spec.style ?? "classic";
  // deck 级 palette/typeScale 覆盖合并进风格档（与 HTML 端同源消费）
  const profile = applyDeckOverrides(STYLE_PROFILES[styleKey], spec);
  // auto 主题取 light 底稿（确定性输出）；deck 声明 dark 或风格恒暗时用暗底稿
  const darkMode = spec.theme === "dark" || profile.forceDark;
  const T = paletteToTheme(darkMode ? profile.dark : profile.light);
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.33" x 7.5"（16:9，与 HTML 画布同比例）
  pptx.author = spec.meta.author || "Ginkgo 演示工坊";
  pptx.title = spec.meta.title;
  for (const page of spec.pages) {
    await addPptxSlide(pptx, page, T, assets, diagrams, styleKey, spec);
  }
  const out = (await pptx.write({ outputType: "nodebuffer" })) as Uint8Array;
  let buffer: Buffer = Buffer.from(out);
  // 切页动效（pptxgenjs 不支持，后处理注入；页级 transition 覆盖 deck 级）
  // 页级 transition > deck 级 > 风格档动效性格（切页缺省随风格）
  const pageTransitions = spec.pages.map(
    (p) => p.transition ?? spec.transition ?? profile.motion.transition
  );
  buffer = (await applySlideTransitions(buffer, pageTransitions)) as Buffer;
  // 元素级入场动画（<p:timing> 树，按 spec.animations 声明）
  buffer = (await applySlideAnimations(buffer, spec)) as Buffer;
  return buffer;
}

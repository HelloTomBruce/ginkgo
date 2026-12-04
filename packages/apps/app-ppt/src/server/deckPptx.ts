import PptxGenJS from "pptxgenjs";
import type { DeckPalette, TypeScale } from "./deckStyles";
import { applyDeckOverrides, STYLE_PROFILES } from "./deckStyles";
import { applySlideTransitions, applySlideAnimations } from "./slideMotion";
import type { ComposeColor, ComposeElement, SlidePage, SlideSpec } from "../pptSpec";
import type { DeckAssetMap } from "./deckHtml";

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

async function addPptxSlide(
  pptx: PptxGenJS,
  page: SlidePage,
  T: PptxTheme,
  assets: DeckAssetMap,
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
      const chart = page.chart!;
      const typeMap = {
        bar: pptx.ChartType.bar,
        line: pptx.ChartType.line,
        pie: pptx.ChartType.pie,
      } as const;
      slide.addChart(
        typeMap[chart.type],
        [{ name: page.title ?? "series", labels: chart.labels, values: chart.values }],
        {
          x: geom.padX + 0.3, y: geom.bodyTop, w: 13.33 - (geom.padX + 0.3) * 2, h: 4.6,
          chartColors: [ST.brand, ST.gold, ST.subtle, ST.brandSoft],
          showLegend: chart.type === "pie",
          legendPos: "b",
          catAxisLabelColor: ST.subtle,
          valAxisLabelColor: ST.subtle,
          dataLabelColor: ST.fg,
        }
      );
      if (chart.caption) {
        slide.addText(chart.caption, {
          x: geom.padX + 0.3, y: 6.4, w: 13.33 - (geom.padX + 0.3) * 2, h: 0.5,
          fontSize: 13, color: SUB,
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
  opts?: { sandboxDir?: string; assets?: DeckAssetMap }
): Promise<Buffer> {
  const assets = opts?.assets ?? {};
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
    await addPptxSlide(pptx, page, T, assets, styleKey, spec);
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

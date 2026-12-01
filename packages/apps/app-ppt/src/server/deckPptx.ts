import PptxGenJS from "pptxgenjs";
import type { DeckPalette } from "./deckHtml";
import { applySlideTransitions, applySlideAnimations } from "./slideMotion";
import type { SlidePage, SlideSpec } from "../pptSpec";

/**
 * PPTX 构建（pptxgenjs）：spec → 原生可编辑演示文稿。
 * 切页/元素动效由 slideMotion 后处理注入（pptxgenjs 无动效 API）。
 */

const PPTX_THEMES: Record<"light" | "dark", Record<keyof DeckPalette, string>> = {
  light: {
    bg: "F6F8F7",
    card: "FFFFFF",
    fg: "17231F",
    subtle: "5C6B66",
    brand: "0D9488",
    brandSoft: "DCF2EE",
    gold: "A16207",
    border: "E3E9E7",
    muted: "EEF2F1",
  },
  dark: {
    bg: "0F1613",
    card: "182420",
    fg: "E8EFEC",
    subtle: "9AABA5",
    brand: "2DD4BF",
    brandSoft: "1D3A34",
    gold: "EAB308",
    border: "25332E",
    muted: "1C2A25",
  },
};


async function addPptxSlide(
  pptx: PptxGenJS,
  page: SlidePage,
  T: Record<keyof DeckPalette, string>,
  titleText?: string
): Promise<void> {
  const slide = pptx.addSlide();
  slide.background = { color: T.bg };
  const addTitle = () => {
    if (titleText) {
      slide.addText(titleText, {
        x: 0.6, y: 0.45, w: 12.1, h: 0.9, fontSize: 26, bold: true, color: T.fg,
      });
    }
  };

  switch (page.layout) {
    case "title":
      slide.addText(page.title ?? "", {
        x: 1.2, y: 2.5, w: 10.9, h: 1.6, fontSize: 44, bold: true,
        color: T.fg, align: "center",
      });
      if (page.subtitle) {
        slide.addText(page.subtitle, {
          x: 1.2, y: 4.2, w: 10.9, h: 0.8, fontSize: 20, color: T.subtle, align: "center",
        });
      }
      break;
    case "bullets":
      addTitle();
      slide.addText(
        (page.bullets ?? []).map((b) => ({
          text: b,
          options: { bullet: { characterCode: "25AA", indent: 14 }, breakLine: true },
        })),
        {
          x: 0.9, y: 1.7, w: 11.5, h: 5.0, fontSize: 18, color: T.fg,
          lineSpacingMultiple: 1.4,
        }
      );
      break;
    case "two-col": {
      addTitle();
      const [left, right] = page.columns ?? [{}, {}];
      const colOpts = (x: number) => ({ x, y: 1.7, w: 6.0, h: 5.0, fontSize: 16, color: T.fg });
      const renderCol = (c: { heading?: string; bullets?: string[] }) =>
        [
          c.heading ? { text: c.heading, options: { fontSize: 20, bold: true, color: T.brand, breakLine: true } } : null,
          ...(c.bullets ?? []).map((b) => ({ text: b, options: { bullet: { characterCode: "25A0" }, breakLine: true } })),
        ].filter(Boolean);
      slide.addText(renderCol(left) as never, colOpts(0.6));
      slide.addText(renderCol(right) as never, colOpts(6.9));
      break;
    }
    case "quote":
      slide.addText(page.quote ?? "", {
        x: 1.0, y: 2.2, w: 11.3, h: 2.6, fontSize: 30, italic: true, color: T.fg,
      });
      if (page.attribution) {
        slide.addText(`—— ${page.attribution}`, {
          x: 6.0, y: 5.3, w: 6.3, h: 0.6, fontSize: 16, color: T.subtle, align: "right",
        });
      }
      break;
    case "big-number":
      slide.addText(page.number ?? "", {
        x: 1.2, y: 2.0, w: 10.9, h: 2.4, fontSize: 96, bold: true,
        color: T.brand, align: "center",
      });
      if (page.caption) {
        slide.addText(page.caption, {
          x: 1.2, y: 4.6, w: 10.9, h: 0.8, fontSize: 20, color: T.subtle, align: "center",
        });
      }
      break;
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
          x: 0.9, y: 1.7, w: 11.5, h: 4.6,
          chartColors: [T.brand, T.gold, T.subtle, T.brandSoft],
          showLegend: chart.type === "pie",
          legendPos: "b",
          catAxisLabelColor: T.subtle,
          valAxisLabelColor: T.subtle,
          dataLabelColor: T.fg,
        }
      );
      if (chart.caption) {
        slide.addText(chart.caption, {
          x: 0.9, y: 6.4, w: 11.5, h: 0.5, fontSize: 13, color: T.subtle,
        });
      }
      break;
    }
  }

  if (page.notes?.trim()) slide.addNotes(page.notes);
}


export async function specToPptxBuffer(spec: SlideSpec): Promise<Buffer> {
  const themeKey = spec.theme === "dark" ? "dark" : "light";
  const T = PPTX_THEMES[themeKey];
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.33" x 7.5"（16:9，与 HTML 画布同比例）
  pptx.author = spec.meta.author || "Ginkgo 演示工坊";
  pptx.title = spec.meta.title;
  for (const page of spec.pages) {
    await addPptxSlide(pptx, page, T, page.title);
  }
  const out = (await pptx.write({ outputType: "nodebuffer" })) as Uint8Array;
  let buffer: Buffer = Buffer.from(out);
  // 切页动效（pptxgenjs 不支持，后处理注入；缺省 fade 对齐 HTML 切页体验）
  buffer = (await applySlideTransitions(buffer, spec.transition ?? "fade")) as Buffer;
  // 元素级入场动画（<p:timing> 树，按 spec.animations 声明）
  buffer = (await applySlideAnimations(buffer, spec)) as Buffer;
  return buffer;
}


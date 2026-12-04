import type {
  ComposeScale,
  SlideAnimation,
  SlideLayout,
  SlideSpec,
  SlideStyle,
  SlideTransitionKind,
} from "../pptSpec";
import {
  DARK_TECH_MONO_FONT,
  EDITORIAL_SERIF_FONT,
  STYLE_PREVIEW_FONTS,
} from "../compose/renderHtml";
import { BASE_PALETTES, type StyleColorSet } from "../compose/stylePresets";

/**
 * 设计语言风格档（deck 级 spec.style 声明，页级可覆盖）。
 *
 * 双端单一事实来源：
 * - HTML：DeckPalette → CSS 变量 + cssOverrides 结构性规则（data-style 作用域）；
 * - PPTX：pptx 几何参数（边距/标题位/装饰形状）+ 同源调色板实色。
 *
 * 调色板键沿用平台语义 token 词汇（brand=结构色 / gold=签名点缀色）。
 * 产物为离线自包含文件必须内嵌色值；改观感只动本文件。
 */
export type DeckPalette = StyleColorSet;

/**
 * 动效性格（风格档内建的设计意见，编译器缺省消费 + prompt 指引消费）：
 * - transition：deck 未声明切页动效时的缺省；
 * - layoutDefaults：布局 → 缺省入场编排覆盖（未覆盖的布局回落 classic 缺省）；
 * - pacing：节奏性格描述（供 Plan 方案的动效设计要素引用）。
 */
export interface StyleMotion {
  transition: SlideTransitionKind;
  layoutDefaults?: Partial<Record<SlideLayout, SlideAnimation[]>>;
  pacing: string;
}

/** 配图气质（保持配图与 deck 风格一致：agent 按 guidance 与 colors 画 SVG） */
export interface StyleImagery {
  /** 气质与画法描述（prompt 配图指引消费） */
  guidance: string;
  /** 推荐色板（与调色板同源的关键子集，agent 画图用色直接取这里） */
  colors: Array<{ key: string; hex: string }>;
}

/** 字阶表（compose 元素的唯一合法字号来源；px） */
export type TypeScale = Record<ComposeScale, number>;

export interface StyleProfile {
  key: SlideStyle;
  label: string;
  /** 字阶表（compose scale → px） */
  typeScale: TypeScale;
  /** 栅格边距 px（compose 构图建议边距） */
  gridMargin: number;
  light: DeckPalette;
  dark: DeckPalette;
  /** 恒暗风格（无视系统亮暗，始终输出暗色） */
  forceDark?: boolean;
  /** HTML 字体栈覆盖（缺省平台无衬线栈） */
  fonts?: string;
  /** 结构性 CSS 覆盖（以 [data-style="key"] 作用域书写） */
  cssOverrides?: string;
  /** 动效性格（缺省切页 + 布局入场覆盖 + 节奏描述） */
  motion: StyleMotion;
  /** 配图气质（画法描述 + 推荐色板） */
  imagery: StyleImagery;
  /** PPTX 几何参数（英寸；LAYOUT_WIDE 13.33 × 7.5） */
  pptx: {
    padX: number;
    titleY: number;
    titleSize: number;
    /** 页眉装饰：tick 短金条 / bar 通栏细线 / none */
    decor: "tick" | "bar" | "none";
    bodyTop: number;
  };
}

const classicLight = BASE_PALETTES.classic.light;
const classicDark = BASE_PALETTES.classic.dark;
const swissLight = BASE_PALETTES.swiss.light;
const swissDark = BASE_PALETTES.swiss.dark;
const editorialLight = BASE_PALETTES.editorial.light;
const editorialDark = BASE_PALETTES.editorial.dark;
const darkTechPalette = BASE_PALETTES["dark-tech"].dark;

export const STYLE_PROFILES: Record<SlideStyle, StyleProfile> = {
  classic: {
    key: "classic",
    label: "经典（青玉×秋金）",
    typeScale: { hero: 96, display: 44, title: 28, heading: 22, body: 18, small: 14, tiny: 12 },
    gridMargin: 64,
    light: classicLight,
    dark: classicDark,
      motion: {
        transition: "fade",
        pacing: "克制淡入为主，节奏平缓（动效基线档：其余风格的未覆盖布局回落本档编排）",
      },
      imagery: {
        guidance: "清爽扁平图形：青玉结构色为主、秋金点缀，浅底白卡，圆角卡片感，少量柔和阴影",
        colors: [{ key: "brand", hex: "#0d9488" }, { key: "gold", hex: "#a16207" }, { key: "fg", hex: "#17231f" }, { key: "bg", hex: "#f6f8f7" }, { key: "card", hex: "#ffffff" }],
      },

    pptx: { padX: 0.6, titleY: 0.45, titleSize: 26, decor: "tick", bodyTop: 1.7 },
  },
  swiss: {
    key: "swiss",
    label: "瑞士国际主义（红黑栅格）",
    typeScale: { hero: 116, display: 48, title: 30, heading: 24, body: 20, small: 15, tiny: 13 },
    gridMargin: 64,
    light: swissLight,
    dark: swissDark,
      motion: {
        transition: "push",
      layoutDefaults: {
          bullets: [
            { target: "title", effect: "appear", trigger: "afterPrevious" },
            { target: "content", effect: "wipeLeft", trigger: "afterPrevious", delayMs: 120 },
          ],
          "two-col": [
            { target: "title", effect: "appear", trigger: "afterPrevious" },
            { target: "columnLeft", effect: "wipeRight", trigger: "afterPrevious" },
            { target: "columnRight", effect: "wipeRight", trigger: "withPrevious", delayMs: 140 },
          ],
        },
        pacing: "精确干脆：轻推与擦除，短时长，无缓动冗余",
      },
      imagery: {
        guidance: "几何精确：红黑大色块，无渐变无阴影无圆角，强栅格构图，留白大胆",
        colors: [{ key: "brand", hex: "#d93a2b" }, { key: "gold", hex: "#111111" }, { key: "fg", hex: "#111111" }, { key: "bg", hex: "#f4f4f2" }, { key: "card", hex: "#ffffff" }],
      },

    fonts: STYLE_PREVIEW_FONTS.swiss,
    cssOverrides: `
[data-style="swiss"] #canvas { border-radius: 0; box-shadow: 0 18px 60px rgba(0,0,0,.22); }
[data-style="swiss"] header .tick { width: 100%; height: 3px; background: var(--deck-fg); }
[data-style="swiss"] h1, [data-style="swiss"] h2 { letter-spacing: -0.02em; font-weight: 800; }
[data-style="swiss"] .slide { padding: 56px 64px; }
[data-style="swiss"] .col { border: none; border-top: 3px solid var(--deck-fg); border-radius: 0; }`,
    pptx: { padX: 0.4, titleY: 0.4, titleSize: 30, decor: "bar", bodyTop: 1.5 },
  },
  editorial: {
    key: "editorial",
    label: "杂志编辑（暖纸衬线）",
    typeScale: { hero: 88, display: 42, title: 26, heading: 22, body: 18, small: 14, tiny: 12 },
    gridMargin: 96,
    light: editorialLight,
    dark: editorialDark,
      motion: {
        transition: "fade",
      layoutDefaults: {
          quote: [
            { target: "quote", effect: "fade", trigger: "afterPrevious", durationMs: 900 },
            { target: "attribution", effect: "fade", trigger: "afterPrevious", delayMs: 320 },
          ],
        },
        pacing: "舒缓优雅：较长淡入，克制位移，呼应衬线的阅读节奏",
      },
      imagery: {
        guidance: "暖纸手绘感：勃艮第与赭金配色，米色纸底，衬线气质，细腻纹理与柔和线条",
        colors: [{ key: "brand", hex: "#8a3324" }, { key: "gold", hex: "#b45309" }, { key: "fg", hex: "#2a2118" }, { key: "bg", hex: "#faf6ee" }, { key: "card", hex: "#fffdf7" }],
      },

    cssOverrides: `
[data-style="editorial"] h1, [data-style="editorial"] h2,
[data-style="editorial"] blockquote { font-family: ${EDITORIAL_SERIF_FONT}; }
[data-style="editorial"] header .tick { width: 14px; height: 14px; border-radius: 50%; background: var(--deck-brand); }
[data-style="editorial"] .legend, [data-style="editorial"] .subtitle { letter-spacing: .04em; }
[data-style="editorial"] .slide { padding: 72px 96px; }`,
    pptx: { padX: 0.8, titleY: 0.5, titleSize: 26, decor: "bar", bodyTop: 1.8 },
  },
  "dark-tech": {
    key: "dark-tech",
    label: "暗色科技（恒暗·青紫霓虹）",
    typeScale: { hero: 104, display: 46, title: 28, heading: 22, body: 18, small: 14, tiny: 12 },
    gridMargin: 64,
    light: darkTechPalette,
    dark: darkTechPalette,
      motion: {
        transition: "wipe",
      layoutDefaults: {
          "big-number": [
            { target: "number", effect: "fade", trigger: "afterPrevious", durationMs: 500 },
            { target: "caption", effect: "fade", trigger: "afterPrevious", delayMs: 200 },
          ],
          bullets: [
            { target: "title", effect: "fade", trigger: "afterPrevious" },
            { target: "content", effect: "flyUp", trigger: "afterPrevious", delayMs: 120 },
          ],
        },
        pacing: "渐显发光：柔和淡入为主，数据页强调金色，切页柔和过渡",
      },
      imagery: {
        guidance: "深空霓虹：青色发光线条 + 紫色点缀，深海军蓝底，细线框与网格光点",
        colors: [{ key: "brand", hex: "#22d3ee" }, { key: "gold", hex: "#a78bfa" }, { key: "fg", hex: "#dbe7ff" }, { key: "bg", hex: "#0a0f1e" }, { key: "card", hex: "#101a30" }],
      },

    forceDark: true,
    cssOverrides: `
[data-style="dark-tech"] #canvas { border: 1px solid #1e3a5f; box-shadow: 0 0 60px rgba(34, 211, 238, .08), 0 24px 80px rgba(0, 0, 0, .55); }
[data-style="dark-tech"] header .tick { background: linear-gradient(90deg, var(--deck-brand), transparent); }
[data-style="dark-tech"] .num { color: var(--deck-gold); }
[data-style="dark-tech"] .legend, [data-style="dark-tech"] .subtitle { font-family: ${DARK_TECH_MONO_FONT}; letter-spacing: .08em; }`,
    pptx: { padX: 0.5, titleY: 0.45, titleSize: 26, decor: "none", bodyTop: 1.7 },
  },
};

/** 解析生效风格档：deck 级声明 + 页级覆盖 */
export function resolveStyleProfile(
  deckStyle: SlideStyle | undefined,
  pageStyle: SlideStyle | undefined
): StyleProfile {
  return STYLE_PROFILES[pageStyle ?? deckStyle ?? "classic"];
}

/**
 * deck 级设计 token 覆盖（spec.palette / spec.typeScale）合并进风格档：
 * 返回合并后的新 profile（不改原档），亮暗双底稿同键覆盖——
 * 覆盖值是用户已在版式预览中确认的设计意图，亮暗两个渲染面都必须吃到。
 * 纯函数：编译器双端（HTML/PPTX）经此同源消费，预览 = 产物。
 */
export function applyDeckOverrides(
  profile: StyleProfile,
  spec: Pick<SlideSpec, "palette" | "typeScale">
): StyleProfile {
  if (!spec.palette && !spec.typeScale) return profile;
  const pal = spec.palette as Partial<DeckPalette> | undefined;
  return {
    ...profile,
    light: pal ? { ...profile.light, ...pal } : profile.light,
    dark: pal ? { ...profile.dark, ...pal } : profile.dark,
    typeScale: spec.typeScale
      ? { ...profile.typeScale, ...spec.typeScale }
      : profile.typeScale,
  };
}

import type {
  ComposeElement,
  ComposeScale,
  SlideDecor,
  SlideStyle,
  SlideTransitionKind,
} from "../pptSpec";

/**
 * 演示工坊风格预设库（同构模块：零 Node / React 依赖）。
 *
 * 架构定位：「4 个结构编译引擎（classic / swiss / editorial / dark-tech）× N 套主题预设」。
 * - 底层结构引擎（CSS 规则、PPTX 几何参数、默认动效）保持在 server/deckStyles.ts；
 * - 本模块提供覆盖四大高频场景的 12 套精选预设（含 9 色调色板、字体/卡片质感倾向、
 *   真实微缩排版预览元素与可粘贴进输入框的风格提示词），供服务端投影与客户端弹层同源消费。
 */

export interface StyleColorSet {
  bg: string;
  card: string;
  fg: string;
  subtle: string;
  brand: string;
  brandSoft: string;
  gold: string;
  border: string;
  muted: string;
}

export type StylePresetCategory = "商务汇报" | "科技发布" | "品牌故事" | "极简学术";

export interface StylePreset {
  key: string;
  label: string;
  category: StylePresetCategory;
  subtitle: string;
  tags: string[];
  baseStyle: SlideStyle;
  forceDark: boolean;
  decor: SlideDecor;
  transition: SlideTransitionKind;
  cardStyle: {
    radius: number;
    opacity: number;
    border: boolean;
  };
  typeScale: Record<ComposeScale, number>;
  palettes: {
    light: StyleColorSet;
    dark: StyleColorSet;
  };
  motion: {
    transition: SlideTransitionKind;
    pacing: string;
    overrideLayouts: string[];
  };
  imagery: {
    guidance: string;
    colors: Array<{ key: string; hex: string }>;
  };
  /** 一键带入输入框 / 复制粘贴的精炼风格提示词 */
  promptSnippet: string;
}

export const STYLE_PROMPT_PREFIX = "【视觉风格：";

export const STYLE_PRESET_CATEGORIES: readonly StylePresetCategory[] = [
  "商务汇报",
  "科技发布",
  "品牌故事",
  "极简学术",
] as const;

const DEFAULT_TYPE_SCALE: Record<ComposeScale, number> = {
  hero: 96,
  display: 44,
  title: 28,
  heading: 22,
  body: 18,
  small: 14,
  tiny: 12,
};

const SWISS_TYPE_SCALE: Record<ComposeScale, number> = {
  hero: 116,
  display: 48,
  title: 30,
  heading: 24,
  body: 20,
  small: 15,
  tiny: 13,
};

const EDITORIAL_TYPE_SCALE: Record<ComposeScale, number> = {
  hero: 88,
  display: 42,
  title: 26,
  heading: 22,
  body: 18,
  small: 14,
  tiny: 12,
};

const DARK_TECH_TYPE_SCALE: Record<ComposeScale, number> = {
  hero: 104,
  display: 46,
  title: 28,
  heading: 22,
  body: 18,
  small: 14,
  tiny: 12,
};

export const BASE_PALETTES: Record<
  SlideStyle,
  { light: StyleColorSet; dark: StyleColorSet }
> = {
  classic: {
    light: {
      bg: "#f6f8f7",
      card: "#ffffff",
      fg: "#17231f",
      subtle: "#5c6b66",
      brand: "#0d9488",
      brandSoft: "#dcf2ee",
      gold: "#a16207",
      border: "#e3e9e7",
      muted: "#eef2f1",
    },
    dark: {
      bg: "#0f1613",
      card: "#182420",
      fg: "#e8efec",
      subtle: "#9aaba5",
      brand: "#2dd4bf",
      brandSoft: "#1d3a34",
      gold: "#eab308",
      border: "#25332e",
      muted: "#1c2a25",
    },
  },
  swiss: {
    light: {
      bg: "#f4f4f2",
      card: "#ffffff",
      fg: "#111111",
      subtle: "#555555",
      brand: "#d93a2b",
      brandSoft: "#fbe9e7",
      gold: "#111111",
      border: "#d9d9d6",
      muted: "#ebebe8",
    },
    dark: {
      bg: "#141414",
      card: "#1e1e1e",
      fg: "#f2f2f0",
      subtle: "#9e9e9a",
      brand: "#ff5a47",
      brandSoft: "#3a1f1c",
      gold: "#f2f2f0",
      border: "#333333",
      muted: "#1a1a1a",
    },
  },
  editorial: {
    light: {
      bg: "#faf6ee",
      card: "#fffdf7",
      fg: "#2a2118",
      subtle: "#6b5d4f",
      brand: "#8a3324",
      brandSoft: "#f3e4d7",
      gold: "#b45309",
      border: "#e7dcc8",
      muted: "#f0e9dc",
    },
    dark: {
      bg: "#191410",
      card: "#241d16",
      fg: "#f0e8dc",
      subtle: "#a3937f",
      brand: "#e8a87c",
      brandSoft: "#3a2a1c",
      gold: "#d99a3d",
      border: "#3a2f22",
      muted: "#2a2218",
    },
  },
  "dark-tech": {
    light: {
      bg: "#0a0f1e",
      card: "#101a30",
      fg: "#dbe7ff",
      subtle: "#7d92b8",
      brand: "#22d3ee",
      brandSoft: "#0e2a4d",
      gold: "#a78bfa",
      border: "#1c2c4a",
      muted: "#0d1526",
    },
    dark: {
      bg: "#0a0f1e",
      card: "#101a30",
      fg: "#dbe7ff",
      subtle: "#7d92b8",
      brand: "#22d3ee",
      brandSoft: "#0e2a4d",
      gold: "#a78bfa",
      border: "#1c2c4a",
      muted: "#0d1526",
    },
  },
};

function formatPaletteAnchor(pal: StyleColorSet): string {
  return [
    `bg ${pal.bg}`,
    `card ${pal.card}`,
    `fg ${pal.fg}`,
    `subtle ${pal.subtle}`,
    `brand ${pal.brand}`,
    `brandSoft ${pal.brandSoft}`,
    `gold ${pal.gold}`,
    `border ${pal.border}`,
    `muted ${pal.muted}`,
  ].join(" / ");
}

function buildPromptSnippet(spec: {
  label: string;
  baseStyle: SlideStyle;
  forceDark: boolean;
  decor: SlideDecor;
  transition: SlideTransitionKind;
  cardStyle: { radius: number; opacity: number; border: boolean };
  activePalette: StyleColorSet;
  layoutHint: string;
  imageryGuidance: string;
}): string {
  return [
    `${STYLE_PROMPT_PREFIX}${spec.label}】`,
    `- 基底与明暗：style=${spec.baseStyle}（${spec.forceDark ? "恒暗 dark" : "亮暗双适配 auto"}），decor=${spec.decor}，transition=${spec.transition}`,
    `- 调色板：${formatPaletteAnchor(spec.activePalette)}`,
    `- 版式与卡片：${spec.layoutHint}（卡片圆角 ${spec.cardStyle.radius}px，opacity ${spec.cardStyle.opacity}，${spec.cardStyle.border ? "细描边" : "无边框"}）`,
    `- 配图气质：${spec.imageryGuidance}`,
  ].join("\n");
}

function imageryColorsFrom(pal: StyleColorSet): Array<{ key: string; hex: string }> {
  return [
    { key: "brand", hex: pal.brand },
    { key: "gold", hex: pal.gold },
    { key: "fg", hex: pal.fg },
    { key: "bg", hex: pal.bg },
    { key: "card", hex: pal.card },
  ];
}

interface PresetSeed {
  key: string;
  label: string;
  category: StylePresetCategory;
  subtitle: string;
  tags: string[];
  baseStyle: SlideStyle;
  forceDark?: boolean;
  decor: SlideDecor;
  transition: SlideTransitionKind;
  cardStyle: { radius: number; opacity: number; border: boolean };
  typeScale?: Record<ComposeScale, number>;
  palettes: { light: StyleColorSet; dark: StyleColorSet };
  pacing: string;
  overrideLayouts: string[];
  layoutHint: string;
  imageryGuidance: string;
}

const PRESET_SEEDS: PresetSeed[] = [
  {
    key: "classic",
    label: "经典（青玉×秋金）",
    category: "商务汇报",
    subtitle: "通用项目复盘与方案汇报，清爽留白与温和圆角卡片",
    tags: ["通用汇报", "青玉绿", "清爽圆角"],
    baseStyle: "classic",
    decor: "tick",
    transition: "fade",
    cardStyle: { radius: 16, opacity: 0.96, border: true },
    typeScale: DEFAULT_TYPE_SCALE,
    palettes: BASE_PALETTES.classic,
    pacing: "克制淡入为主，节奏平缓（动效基线档：其余风格的未覆盖布局回落本档编排）",
    overrideLayouts: [],
    layoutHint: "多用指标卡与清晰双栏，密度交替穿插大字呼吸页",
    imageryGuidance: "清爽扁平图形：青玉结构色为主、秋金点缀，浅底白卡，圆角卡片感，少量柔和阴影",
  },
  {
    key: "swiss",
    label: "瑞士国际主义（红黑栅格）",
    category: "极简学术",
    subtitle: "强栅格秩序与非对称粗细对比，适合架构分享与数据论证",
    tags: ["强栅格", "工程技术", "红黑锐利"],
    baseStyle: "swiss",
    decor: "bar",
    transition: "push",
    cardStyle: { radius: 0, opacity: 1, border: true },
    typeScale: SWISS_TYPE_SCALE,
    palettes: BASE_PALETTES.swiss,
    pacing: "精确干脆：轻推与擦除，短时长，无缓动冗余",
    overrideLayouts: ["bullets", "two-col"],
    layoutHint: "强列对齐与大字数字反差，零圆角卡片搭配粗顶线",
    imageryGuidance: "几何精确：红黑大色块，无渐变无阴影无圆角，强栅格构图，留白大胆",
  },
  {
    key: "editorial",
    label: "杂志编辑（暖纸衬线）",
    category: "品牌故事",
    subtitle: "书刊阅读节奏与宽阔页边距，适合品牌叙事与战略思考",
    tags: ["暖纸衬线", "品牌叙事", "人文阅读"],
    baseStyle: "editorial",
    decor: "bar",
    transition: "fade",
    cardStyle: { radius: 12, opacity: 0.94, border: true },
    typeScale: EDITORIAL_TYPE_SCALE,
    palettes: BASE_PALETTES.editorial,
    pacing: "舒缓优雅：较长淡入，克制位移，呼应衬线的阅读节奏",
    overrideLayouts: ["quote"],
    layoutHint: "大留白衬线金句与引文页穿插，避免密集列表塞满画布",
    imageryGuidance: "暖纸手绘感：勃艮第与赭金配色，米色纸底，衬线气质，细腻纹理与柔和线条",
  },
  {
    key: "dark-tech",
    label: "暗色科技（恒暗·青紫霓虹）",
    category: "科技发布",
    subtitle: "高对比暗底与冷青霓虹描边，适合技术产品与架构演进",
    tags: ["恒暗", "科技产品", "青紫霓虹"],
    baseStyle: "dark-tech",
    forceDark: true,
    decor: "none",
    transition: "wipe",
    cardStyle: { radius: 16, opacity: 0.82, border: true },
    typeScale: DARK_TECH_TYPE_SCALE,
    palettes: BASE_PALETTES["dark-tech"],
    pacing: "渐显发光：柔和淡入为主，数据页强调金色，切页柔和过渡",
    overrideLayouts: ["big-number", "bullets"],
    layoutHint: "深底玻璃描边容器与高光指标数字聚焦，适度等宽眉标增强技术感",
    imageryGuidance: "深空霓虹：青色发光线条 + 紫色点缀，深海军蓝底，细线框与网格光点",
  },
  {
    key: "consulting-navy",
    label: "管理咨询蓝（结论先行）",
    category: "商务汇报",
    subtitle: "冷峻海蓝与严谨矩阵栅格，适配经营分析、董事会与战略汇报",
    tags: ["麦肯锡风", "经营汇报", "深蓝锐利"],
    baseStyle: "swiss",
    decor: "bar",
    transition: "push",
    cardStyle: { radius: 4, opacity: 1, border: true },
    typeScale: SWISS_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#f8fafc",
        card: "#ffffff",
        fg: "#0f172a",
        subtle: "#475569",
        brand: "#1e3a8a",
        brandSoft: "#e0e7ff",
        gold: "#0284c7",
        border: "#cbd5e1",
        muted: "#eef2f6",
      },
      dark: {
        bg: "#0b1120",
        card: "#111a2e",
        fg: "#f1f5f9",
        subtle: "#94a3b8",
        brand: "#60a5fa",
        brandSoft: "#172554",
        gold: "#38bdf8",
        border: "#1e293b",
        muted: "#151f33",
      },
    },
    pacing: "利落稳重：结论标题先出、图表与双栏随后对齐显现",
    overrideLayouts: ["bullets", "two-col"],
    layoutHint: "动作性标题一句话给结论，主推 stat-grid、chart 与清晰对比双栏",
    imageryGuidance: "严谨商务矢量：深海蓝与天蓝双色柱折图、极简流程图、无多余装饰性背景",
  },
  {
    key: "annual-emerald",
    label: "年报墨绿金（稳重典雅）",
    category: "商务汇报",
    subtitle: "墨绿与古铜金的厚重信赖感，适合年度总结、财务与行业白皮书",
    tags: ["年度总结", "墨绿烫金", "稳重典雅"],
    baseStyle: "editorial",
    decor: "bar",
    transition: "fade",
    cardStyle: { radius: 10, opacity: 0.96, border: true },
    typeScale: EDITORIAL_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#faf9f5",
        card: "#ffffff",
        fg: "#14261c",
        subtle: "#4d6155",
        brand: "#14532d",
        brandSoft: "#dcfce7",
        gold: "#b45309",
        border: "#d9e2dc",
        muted: "#eff3f0",
      },
      dark: {
        bg: "#0d1712",
        card: "#15231b",
        fg: "#edf3ef",
        subtle: "#98ab9e",
        brand: "#4ade80",
        brandSoft: "#143521",
        gold: "#f59e0b",
        border: "#23382b",
        muted: "#182920",
      },
    },
    pacing: "沉稳舒展：逐幕淡入，强化数据里程碑与章节停顿",
    overrideLayouts: ["quote"],
    layoutHint: "章节幕明确区分篇章，核心经营指标用 big-number 与大留白卡片突出",
    imageryGuidance: "典雅年报矢量：深森绿底色或线框搭配暖金高亮线，干净几何阶梯与趋势图",
  },
  {
    key: "keynote-obsidian",
    label: "发布会黑金（舞台大字冲击）",
    category: "科技发布",
    subtitle: "深炭黑舞台底色配琥珀金聚光，适合新品 Keynote 与战略宣讲",
    tags: ["恒暗", "发布会", "黑金聚焦"],
    baseStyle: "dark-tech",
    forceDark: true,
    decor: "none",
    transition: "fade",
    cardStyle: { radius: 18, opacity: 0.78, border: true },
    typeScale: DARK_TECH_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#0b0c10",
        card: "#141720",
        fg: "#f5f5f7",
        subtle: "#9ca3af",
        brand: "#f59e0b",
        brandSoft: "#2b2110",
        gold: "#fbbf24",
        border: "#262a36",
        muted: "#11131a",
      },
      dark: {
        bg: "#0b0c10",
        card: "#141720",
        fg: "#f5f5f7",
        subtle: "#9ca3af",
        brand: "#f59e0b",
        brandSoft: "#2b2110",
        gold: "#fbbf24",
        border: "#262a36",
        muted: "#11131a",
      },
    },
    pacing: "聚光克制：短促渐显，金句与关键大数字单独成页拉高舞台感",
    overrideLayouts: ["big-number"],
    layoutHint: "封面与关键论点极简一句金句，每页控制 ≤3 组视觉单元，保留充足黑场呼吸",
    imageryGuidance: "舞台暗调聚光：纯黑炭底叠加微弱琥珀金光晕与极简轮廓线条，零杂乱色块",
  },
  {
    key: "bento-saas",
    label: "Bento 科技卡片（模块化产品）",
    category: "科技发布",
    subtitle: "现代 SaaS 网格拼块与玻璃白卡，适合功能盘点、路线图与产品方案",
    tags: ["Bento", "SaaS", "靛蓝模块"],
    baseStyle: "classic",
    decor: "tick",
    transition: "fade",
    cardStyle: { radius: 24, opacity: 0.88, border: true },
    typeScale: DEFAULT_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#f1f5f9",
        card: "#ffffff",
        fg: "#0f172a",
        subtle: "#64748b",
        brand: "#4f46e5",
        brandSoft: "#e0e7ff",
        gold: "#0ea5e9",
        border: "#e2e8f0",
        muted: "#e8eef5",
      },
      dark: {
        bg: "#0f172a",
        card: "#1e293b",
        fg: "#f8fafc",
        subtle: "#94a3b8",
        brand: "#818cf8",
        brandSoft: "#1e1b4b",
        gold: "#38bdf8",
        border: "#334155",
        muted: "#172236",
      },
    },
    pacing: "明快现代：卡片分块错峰浮现，节奏紧凑清晰",
    overrideLayouts: [],
    layoutHint: "善用 compose 大小不等的 Bento 拼块卡片承载核心卖点与指标徽标",
    imageryGuidance: "现代软件 UI 示意：靛蓝与天蓝渐变轻质块、清晰模块化边框线框图",
  },
  {
    key: "atelier-terracotta",
    label: "陶土手作品牌（暖调生活感）",
    category: "品牌故事",
    subtitle: "温润陶土红与燕麦砂纸底，适合新消费、文旅、设计与文化品牌提案",
    tags: ["消费品牌", "暖沙陶土", "松弛质感"],
    baseStyle: "editorial",
    decor: "bar",
    transition: "fade",
    cardStyle: { radius: 20, opacity: 0.92, border: true },
    typeScale: EDITORIAL_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#f7f1ea",
        card: "#fffcf8",
        fg: "#2d1f18",
        subtle: "#785c4e",
        brand: "#c2410c",
        brandSoft: "#ffedd5",
        gold: "#4d7c0f",
        border: "#e7d8c9",
        muted: "#efe6db",
      },
      dark: {
        bg: "#1f1612",
        card: "#2a1e18",
        fg: "#f5ebe2",
        subtle: "#b89f91",
        brand: "#fb923c",
        brandSoft: "#431407",
        gold: "#a3e635",
        border: "#3f2e25",
        muted: "#2d201a",
      },
    },
    pacing: "温润柔和：较长淡入，避免生硬飞入打断故事氛围",
    overrideLayouts: ["quote"],
    layoutHint: "图文并重，留足纸感边界，适合讲述用户洞察、品牌主张与场景故事",
    imageryGuidance: "温暖有机插画：焦陶橙、燕麦米与鼠尾草绿几何有机图形，柔和弧线",
  },
  {
    key: "vapor-violet",
    label: "暮紫流光创意（前沿设计）",
    category: "品牌故事",
    subtitle: "深紫夜幕结合品红与冰青高光，适合创意策划、AI 探索与设计评审",
    tags: ["恒暗", "创意提案", "霓虹紫"],
    baseStyle: "dark-tech",
    forceDark: true,
    decor: "none",
    transition: "wipe",
    cardStyle: { radius: 20, opacity: 0.76, border: true },
    typeScale: DARK_TECH_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#130f26",
        card: "#1d1738",
        fg: "#f3e8ff",
        subtle: "#a79bc9",
        brand: "#e879f9",
        brandSoft: "#3b174f",
        gold: "#38bdf8",
        border: "#322859",
        muted: "#181330",
      },
      dark: {
        bg: "#130f26",
        card: "#1d1738",
        fg: "#f3e8ff",
        subtle: "#a79bc9",
        brand: "#e879f9",
        brandSoft: "#3b174f",
        gold: "#38bdf8",
        border: "#322859",
        muted: "#181330",
      },
    },
    pacing: "灵动轻快：擦除过渡配合卡片渐显，强化创意灵感节奏",
    overrideLayouts: ["big-number", "bullets"],
    layoutHint: "多用半透明玻璃圆角卡搭配亮品红 chip 标签突出概念关键词",
    imageryGuidance: "未来感流光矢量：紫罗兰、品红与电光蓝半透明叠加形状与抽象光轨",
  },
  {
    key: "paper-monochrome",
    label: "极简纸墨黑白（论文与研究）",
    category: "极简学术",
    subtitle: "零色彩干扰的纯粹纸墨层级，适合学术答辩、研究综述与内部规范",
    tags: ["极简黑白", "学术研究", "高信噪比"],
    baseStyle: "swiss",
    decor: "bar",
    transition: "none",
    cardStyle: { radius: 0, opacity: 1, border: true },
    typeScale: SWISS_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#fafafa",
        card: "#ffffff",
        fg: "#18181b",
        subtle: "#52525b",
        brand: "#18181b",
        brandSoft: "#e4e4e7",
        gold: "#71717a",
        border: "#d4d4d8",
        muted: "#f4f4f5",
      },
      dark: {
        bg: "#09090b",
        card: "#18181b",
        fg: "#fafafa",
        subtle: "#a1a1aa",
        brand: "#fafafa",
        brandSoft: "#27272a",
        gold: "#a1a1aa",
        border: "#27272a",
        muted: "#141417",
      },
    },
    pacing: "静态直出或极短出现：聚焦内容论证，零冗余动画干扰",
    overrideLayouts: ["bullets", "two-col"],
    layoutHint: "纯靠字号大小对比、细分割线与空白组织结构，突出论据、公式与对比表",
    imageryGuidance: "高对比单色线图：仅用纯黑、中灰与留白绘制结构框图、状态机与曲线",
  },
  {
    key: "nordic-mist",
    label: "北欧雾蓝轻盈（课件与工坊）",
    category: "极简学术",
    subtitle: "低疲劳浅冷底与温和青蓝强调，适合长时间教学课件、培训与分享",
    tags: ["教学课件", "护眼轻盈", "低饱和"],
    baseStyle: "classic",
    decor: "tick",
    transition: "fade",
    cardStyle: { radius: 14, opacity: 0.96, border: true },
    typeScale: DEFAULT_TYPE_SCALE,
    palettes: {
      light: {
        bg: "#f7fafc",
        card: "#ffffff",
        fg: "#1e293b",
        subtle: "#64748b",
        brand: "#0284c7",
        brandSoft: "#e0f2fe",
        gold: "#0d9488",
        border: "#dbeafe",
        muted: "#eff6ff",
      },
      dark: {
        bg: "#0f1722",
        card: "#172233",
        fg: "#e2e8f0",
        subtle: "#94a3b8",
        brand: "#38bdf8",
        brandSoft: "#0c4a6e",
        gold: "#2dd4bf",
        border: "#1e3a5f",
        muted: "#132030",
      },
    },
    pacing: "平顺友好：要点与图示按阅读顺序轻柔显现，便于边讲边停顿",
    overrideLayouts: [],
    layoutHint: "清晰步骤拆解、例题对比与每页演讲者备注提示，避免视觉过载",
    imageryGuidance: "低饱和清新教学图：雾霾蓝与薄荷青细线示意、分步流程图与轻盈卡片",
  },
];

export const STYLE_PRESETS: StylePreset[] = PRESET_SEEDS.map((seed) => {
  const activePalette = seed.forceDark ? seed.palettes.dark : seed.palettes.light;
  const typeScale = seed.typeScale ?? DEFAULT_TYPE_SCALE;
  return {
    key: seed.key,
    label: seed.label,
    category: seed.category,
    subtitle: seed.subtitle,
    tags: seed.tags,
    baseStyle: seed.baseStyle,
    forceDark: Boolean(seed.forceDark),
    decor: seed.decor,
    transition: seed.transition,
    cardStyle: seed.cardStyle,
    typeScale,
    palettes: seed.palettes,
    motion: {
      transition: seed.transition,
      pacing: seed.pacing,
      overrideLayouts: seed.overrideLayouts,
    },
    imagery: {
      guidance: seed.imageryGuidance,
      colors: imageryColorsFrom(activePalette),
    },
    promptSnippet: buildPromptSnippet({
      label: seed.label,
      baseStyle: seed.baseStyle,
      forceDark: Boolean(seed.forceDark),
      decor: seed.decor,
      transition: seed.transition,
      cardStyle: seed.cardStyle,
      activePalette,
      layoutHint: seed.layoutHint,
      imageryGuidance: seed.imageryGuidance,
    }),
  };
});

/**
 * 为任意风格生成一张 1280×720 迷你代表样张（喂给 renderComposeHtml 实现真实排版预览）：
 * 体现基底字阶、圆角/直角卡片、眉标装饰线、强调色与标签风格差异。
 */
export function buildStylePreviewSlide(preset: {
  key: string;
  label: string;
  category?: string;
  baseStyle?: string;
  decor?: string;
  cardStyle?: { radius: number; opacity: number; border: boolean };
}): ComposeElement[] {
  const base = preset.baseStyle ?? "classic";
  const radius = preset.cardStyle?.radius ?? (base === "swiss" ? 0 : 16);
  const opacity = preset.cardStyle?.opacity ?? 0.94;
  const border = preset.cardStyle?.border ?? true;
  const isSwiss = base === "swiss";
  const isEditorial = base === "editorial";

  const shortName = preset.label.replace(/（.*）$/, "");
  const headerBar: ComposeElement = isSwiss
    ? { type: "divider", x: 64, y: 56, w: 1152, thickness: 4, color: "fg" }
    : isEditorial
      ? { type: "divider", x: 96, y: 66, w: 120, thickness: 3, color: "brand" }
      : { type: "divider", x: 64, y: 64, w: 88, thickness: 4, color: "gold" };

  const padX = isEditorial ? 96 : 64;
  const contentW = 1280 - padX * 2;
  const leftW = Math.round(contentW * 0.56);
  const rightX = padX + leftW + 32;
  const rightW = contentW - leftW - 32;

  return [
    headerBar,
    {
      type: "text",
      x: padX,
      y: 88,
      w: contentW,
      h: 32,
      text: `${(preset.category ?? "风格预览").toUpperCase()}  /  ${preset.key.toUpperCase()}`,
      scale: "tiny",
      color: "subtle",
      letterSpacing: 2,
    },
    {
      type: "text",
      x: padX,
      y: 136,
      w: contentW,
      h: 120,
      text: shortName,
      scale: "display",
      color: "fg",
      weight: "bold",
    },
    {
      type: "card",
      x: padX,
      y: 288,
      w: leftW,
      h: 344,
      radius,
      fill: "card",
      opacity,
      border,
      borderColor: "border",
    },
    {
      type: "text",
      x: padX + 36,
      y: 332,
      w: leftW - 72,
      h: 48,
      text: "核心观点与叙事层级示例",
      scale: "title",
      color: "fg",
      weight: "bold",
    },
    {
      type: "text",
      x: padX + 36,
      y: 396,
      w: leftW - 72,
      h: 120,
      text: "正文与次级注释保持高对比度，卡片圆角、边线与字阶严格同源渲染。",
      scale: "body",
      color: "subtle",
      lineHeight: 1.5,
    },
    {
      type: "chip",
      x: padX + 36,
      y: 540,
      w: 220,
      h: 52,
      text: isSwiss ? "GRID 0px" : `RADIUS ${radius}px`,
      color: "brand",
    },
    {
      type: "card",
      x: rightX,
      y: 288,
      w: rightW,
      h: 344,
      radius,
      fill: "brandSoft",
      opacity: Math.min(opacity, 0.92),
      border,
      borderColor: "border",
    },
    {
      type: "text",
      x: rightX + 32,
      y: 356,
      w: rightW - 64,
      h: 120,
      text: "96%",
      scale: "hero",
      color: isEditorial || base === "dark-tech" ? "gold" : "brand",
      weight: "bold",
    },
    {
      type: "text",
      x: rightX + 32,
      y: 496,
      w: rightW - 64,
      h: 64,
      text: "HTML / PPTX 双端同源",
      scale: "heading",
      color: "fg",
    },
  ];
}

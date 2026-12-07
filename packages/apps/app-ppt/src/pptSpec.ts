/**
 * slide-spec：app-ppt 的幻灯片结构化模型（agent 的唯一写作面）。
 *
 * 同构模块（零 Node 依赖）：服务端编译器（HTML/PPTX）与客户端投影均可消费。
 * 设计对齐平台 chart-spec 哲学——模型产 spec，确定性代码产视图：
 * 页级 diff、局部修订、「第 N 页拆成两页」在这层天然成立。
 */

import { validateSlideChart, type SlideChartSpec } from "./chartSpec.ts";

/** 产物约定目录（相对会话沙箱根） */
export const DECKS_DIR = "decks";

/** compile_deck 与 prompt 同源的缺省 spec 路径 */
export const DEFAULT_SPEC_PATH = `${DECKS_DIR}/deck.spec.json`;

export const SLIDE_LAYOUTS = [
  "title",
  "section",
  "compose",
  "template",
  "image",
  "bullets",
  "two-col",
  "quote",
  "big-number",
  "stat-grid",
  "chart",
  "diagram",
  "closing",
] as const;

export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

/**
 * chart 布局的模型与校验抽至 ./chartSpec（模型 + 校验 + 序列归一的自洽单元，
 * deckHtml / deckPptx 双端渲染共用）——此处 re-export 保持 pptSpec 作为
 * spec 写作面的单一 import 出口。
 */
export {
  CHART_LAYOUT_TYPES,
  CHART_TABLE_ROW_LIMIT,
  HEATMAP_COL_LIMIT,
  chartSeriesOf,
  validateSlideChart,
} from "./chartSpec.ts";
export type {
  SlideChartType,
  SlideChartSeries,
  SlideChartSpec,
} from "./chartSpec.ts";

export interface SlideColumn {
  heading?: string;
  bullets?: string[];
}

export interface SlidePage {
  layout: SlideLayout;
  title?: string;
  subtitle?: string;
  /** section 布局的章节眉标（如 "01 / 市场"） */
  kicker?: string;
  /** stat-grid 布局的指标组（2-4 项） */
  stats?: SlideStat[];
  /**
   * 配图（image 布局必填）：src 为沙箱内相对路径（如 "assets/cover.png"）。
   * 图片由 agent 自行创建（bash + Python PIL/matplotlib 等）后经 compile_deck
   * 内联进产物——创建自治，使用一等公民。
   */  /** 页面背景（独立层，与内容解耦；背景诉求一律用此字段，禁止挪用 image 版式） */
  background?: SlideBackground;
  /**
   * compose 构图层（layout: "compose" 时必填）：每页自由构图，
   * 字号/颜色只能引用风格档字阶表与调色板 token——空间自由、语言受限。
   */
  compose?: ComposeElement[];
  /** 版式引用（layout: "template" 时必填）：指向 deck.layouts 中的版式 id */
  template?: string;
  /** 槽位参数：键 = 版式内元素的 slot 标记，值替换对应 text/src 字段 */
  params?: Record<string, string>;

  image?: {
    src: string;
    caption?: string;
    /** right = 文左图右（缺省）；full = 全幅大图（标题/说明叠底栏） */
    position?: "right" | "full";
  };
  /** closing 布局的 CTA 行（联系方式 / 行动号召，逐行渲染） */
  cta?: string[];
  /** bullets 布局的条目（每页建议 ≤5 条，信息密度纪律见 prompt） */
  bullets?: string[];
  /** two-col 布局的双栏 */
  columns?: [SlideColumn, SlideColumn];
  /** quote 布局的引文与署名 */
  quote?: string;
  attribution?: string;
  /** big-number 布局的大字数据与注释 */
  number?: string;
  caption?: string;
  /** chart 布局的图表描述 */
  chart?: SlideChartSpec;
  /**
   * diagram 布局的示意图引用（layout: "diagram" 时必填）：src 为沙箱内
   * diagram 能力产出的自包含 .html 相对路径（如 "diagrams/arch.html"）。
   * 编译时提取展平 SVG——HTML 端矢量内联，PPTX 端光栅化高清位图嵌图
   * （可整体移动缩放；改图回沙箱改源文件后重编译）。
   */
  diagram?: SlideDiagramRef;
  /** 演讲者备注（每页必配） */
  notes?: string;
  /** 元素入场动效（可选，每页 ≤ MAX_PAGE_ANIMATIONS 条；PPTX timing 树 + HTML 交错入场） */
  animations?: SlideAnimation[];
  /** 页级风格档覆盖（缺省跟随 deck 的 style） */
  style?: SlideStyle;
  /** 内容对齐：start（左对齐，缺省）/ center（居中） */
  align?: SlideAlign;
  /** 页眉装饰样式：tick（缺省短金条）/ bar（通栏细线）/ none */
  decor?: SlideDecor;
  /** 该页主导强调色：brand（青玉，缺省）/ gold（秋金） */
  accent?: SlideAccent;
  /** 页级切页动效覆盖（缺省跟随 deck 的 transition） */
  transition?: SlideTransitionKind;
}

export interface SlideSpec {
  /** 版式库（deck 级，3-5 个版式模板；页经 layout:"template" 引用） */
  layouts?: DeckLayoutTemplate[];
  /** 结构版本（当前固定为 1；编译器按版本演进做兼容读取） */
  version: 1;
  /** deck 标识（作为产物文件名 slug；缺省取 meta.title slug） */
  deckId?: string;
  meta: {
    title: string;
    author?: string;
    audience?: string;
  };
  /** 主题档：auto 跟随系统亮暗（HTML），pptx 固定取 light 底稿 */
  theme?: "auto" | "light" | "dark";
  /** 设计语言风格档（缺省 classic；页级可用 page.style 覆盖） */
  style?: SlideStyle;
  /**
   * deck 级调色板覆盖（在风格档 palette 之上合并；键 = COMPOSE_COLORS + bg）。
   * 版式预览经用户确认的自定义设计经此固化进 spec——编译器双端消费，
   * 保证「预览看到的 = 产物拿到的」。hex 色值（#rgb ~ #rrggbbaa）。
   */
  palette?: Partial<Record<ComposeColor | "bg", string>>;
  /**
   * deck 级字阶覆盖（在风格档 typeScale 之上合并；键 = COMPOSE_SCALES，值 = px）。
   * 与 palette 同语义：自定义版式的字号系统固化进 spec。
   */
  typeScale?: Partial<Record<ComposeScale, number>>;
  /**
   * 切页动效（PPTX 注入 OOXML transition；HTML 切页淡入始终存在）。
   * 缺省 "fade"（与 HTML 切页体验对齐）；"none" 生成静态翻页 deck。
   */
  transition?: SlideTransitionKind;
  pages: SlidePage[];
}

export const SLIDE_TRANSITIONS = ["fade", "push", "wipe", "none"] as const;
export type SlideTransitionKind = (typeof SLIDE_TRANSITIONS)[number];

/** 设计语言风格档（deck 级声明，页级可覆盖；编译器双端一致渲染） */
export const SLIDE_STYLES = ["classic", "swiss", "editorial", "dark-tech"] as const;
export type SlideStyle = (typeof SLIDE_STYLES)[number];

export const SLIDE_ALIGN = ["start", "center"] as const;
export type SlideAlign = (typeof SLIDE_ALIGN)[number];

export const SLIDE_DECOR = ["tick", "bar", "none"] as const;
export type SlideDecor = (typeof SLIDE_DECOR)[number];

export const SLIDE_ACCENT = ["brand", "gold"] as const;
export type SlideAccent = (typeof SLIDE_ACCENT)[number];

export interface SlideStat {
  /** 大字数值（如 "128%" / "3.2x"） */
  value: string;
  /** 数值注释 */
  label: string;
}

/**
 * diagram 布局的示意图引用（@ginkgolab/diagram 能力产出）：
 * - src：沙箱内自包含 .html 相对路径（diagram 工具链产出并经 diagram_check 校验）；
 * - caption：图注（可选）；
 * - preferDark：示意图主题（可选）——缺省跟随 deck theme（dark → 暗色图，auto/light → 亮色图）。
 */
export interface SlideDiagramRef {
  src: string;
  caption?: string;
  preferDark?: boolean;
}

/**
 * 页面背景（与内容解耦的独立层——禁止用 image 版式凑背景）：
 * - src：沙箱图片路径，编译时预裁剪为 16:9 cover 铺满（宽高永远正确）；
 * - scrim：遮罩不透明度 0-1（缺省 0.45 黑），保证图上文字可读；≥0.3 时该页文字自动切白；
 * - color：纯色背景（与 src 二选一，src 优先）。
 */
export interface SlideBackground {
  src?: string;
  color?: string;
  scrim?: number;
}

// ---------------------------------------------------------------------------
// compose 构图层：每页自由构图（空间决策归还 agent，设计系统强制一致性）
// 坐标系 1280×720 px（与 HTML 画布 1:1；PPTX ÷96 英寸，LAYOUT_WIDE @96dpi 整除）
// ---------------------------------------------------------------------------

/** 字阶键（唯一合法字号来源；数值在 deckStyles 各风格 TypeScale 中定义） */
export const COMPOSE_SCALES = [
  "hero",
  "display",
  "title",
  "heading",
  "body",
  "small",
  "tiny",
] as const;
export type ComposeScale = (typeof COMPOSE_SCALES)[number];

/** 色彩 token 键（唯一合法颜色来源 = 调色板；强制风格一致性） */
export const COMPOSE_COLORS = [
  "fg",
  "subtle",
  "brand",
  "gold",
  "border",
  "muted",
  "card",
  "brandSoft",
] as const;
export type ComposeColor = (typeof COMPOSE_COLORS)[number];

interface ComposeBase {
  x: number;
  y: number;
}

export interface ComposeText extends ComposeBase {
  /** 模板槽位标记（deck.layouts 模板中声明，页 params 按槽位注入内容） */
  slot?: string;
  type: "text";
  w: number;
  /** 文本框高度（缺省按字数×字号估算行数） */
  h?: number;
  text: string;
  scale: ComposeScale;
  color: ComposeColor;
  align?: "left" | "center" | "right";
  weight?: "normal" | "bold";
  lineHeight?: number;
  /** 字间距（px） */
  letterSpacing?: number;
}

export interface ComposeDivider extends ComposeBase {
  type: "divider";
  w: number;
  color?: ComposeColor;
  /** 厚度 px（缺省 1） */
  thickness?: number;
}

export interface ComposeImage extends ComposeBase {
  /** 模板槽位标记（deck.layouts 模板中声明，页 params 按槽位注入内容） */
  slot?: string;
  type: "image";
  src: string;
  w: number;
  h: number;
  fit?: "cover" | "contain";
  caption?: string;
}

export interface ComposeChip extends ComposeBase {
  /** 模板槽位标记（deck.layouts 模板中声明，页 params 按槽位注入内容） */
  slot?: string;
  type: "chip";
  w: number;
  /** 缺省 56px */
  h?: number;
  text: string;
  color?: ComposeColor;
}

/**
 * 玻璃卡片（compose 的容器原语）：圆角半透明矩形，作为文字/图块的背景层。
 * 玻璃拟态配方 = 背景光斑图 + card（低不透明度 fill）+ 其上叠文字；
 * card 在 compose 数组中必须置于所依附的文字元素**之前**（DOM 顺序即 z 序）。
 * HTML 端为 CSS 圆角 + rgba；PPTX 端为 roundRect + 透明度（可编辑矢量）。
 * 无 slot 字段：卡片是纯几何背景件（无内容可注入），声明 slot 会强迫模板页
 * 传无用参数——模板内直接写几何即可。
 */
export interface ComposeCard extends ComposeBase {
  type: "card";
  w: number;
  /** 必填：卡片高度（与 image 同为实心形状） */
  h: number;
  /** 圆角半径 px（缺省 16） */
  radius?: number;
  /** 填充色键（缺省 card；玻璃感 = 低 opacity 的 card/白系键） */
  fill?: ComposeColor;
  /** 填充不透明度 0-1（缺省 1；玻璃拟态典型 0.55-0.75） */
  opacity?: number;
  /** 是否描边（缺省 false；玻璃卡建议 true + border 键） */
  border?: boolean;
  /** 描边色键（缺省 border） */
  borderColor?: ComposeColor;
}

export type ComposeElement =
  | ComposeText
  | ComposeDivider
  | ComposeImage
  | ComposeChip
  | ComposeCard;

/** compose 画布常量（双端统一坐标基准） */
export const COMPOSE_CANVAS = { width: 1280, height: 720 } as const;

/**
 * 版式模板（deck 级版式库）：3-5 个 compose 构图 + 槽位标记，
 * 页以 layout:"template" + params 引用——设计一次、全 deck 复用。
 */
export interface DeckLayoutTemplate {
  /** 版式 id（页 template 引用键，deck 内唯一） */
  id: string;
  /** 展示名（如 "封面" / "图文分栏"） */
  name: string;
  compose: ComposeElement[];
}

/** 校验用基线字号（溢出估算；各风格实际字号在 deckStyles TypeScale） */
const TYPE_SCALE_CHECK: Record<ComposeScale, number> = {
  hero: 104,
  display: 46,
  title: 28,
  heading: 22,
  body: 18,
  small: 14,
  tiny: 12,
};

// ---------------------------------------------------------------------------
// 元素级入场动画（PPTX <p:timing>；参照 PPT Master 的声明式动效模式）
// ---------------------------------------------------------------------------

/** 布局感知的动画目标（形状语义位） */
export const SLIDE_ANIMATION_TARGETS = [
  "title",
  "subtitle",
  "kicker",
  "content",
  "columnLeft",
  "columnRight",
  "quote",
  "attribution",
  "number",
  "caption",
  "chart",
  "diagram",
  "stats",
  "cta",
  "image",
] as const;
export type SlideAnimationTarget = (typeof SLIDE_ANIMATION_TARGETS)[number];

/** 入场效果（OOXML preset：appear=1 / fade=10 / wipe=22 / fly=2） */
export const SLIDE_ANIMATION_EFFECTS = [
  "appear",
  "fade",
  "wipeDown",
  "wipeUp",
  "wipeLeft",
  "wipeRight",
  "flyDown",
  "flyUp",
  "flyLeft",
  "flyRight",
] as const;
export type SlideAnimationEffect = (typeof SLIDE_ANIMATION_EFFECTS)[number];

export const SLIDE_ANIMATION_TRIGGERS = [
  "onClick",
  "withPrevious",
  "afterPrevious",
] as const;
export type SlideAnimationTrigger = (typeof SLIDE_ANIMATION_TRIGGERS)[number];

export interface SlideAnimation {
  /** 动画目标形状（必须为该布局实际存在的语义位） */
  target: SlideAnimationTarget;
  /** 入场效果 */
  effect: SlideAnimationEffect;
  /** 触发方式，缺省 afterPrevious（上一项结束后自动播放） */
  trigger?: SlideAnimationTrigger;
  /** 相对组起始的延迟毫秒（0-2000，缺省 0） */
  delayMs?: number;
  /** 动效时长毫秒（100-3000，缺省 500） */
  durationMs?: number;
}

/** 各布局允许的动画目标（布局感知校验用） */
export const LAYOUT_ANIMATION_TARGETS: Record<SlideLayout, readonly SlideAnimationTarget[]> = {
  title: ["title", "subtitle"],
  section: ["kicker", "title", "subtitle"],
  compose: [],
  template: [],
  image: ["title", "image", "caption"],
  bullets: ["title", "content"],
  "two-col": ["title", "columnLeft", "columnRight"],
  quote: ["quote", "attribution"],
  "big-number": ["number", "caption"],
  "stat-grid": ["title", "stats"],
  chart: ["title", "chart", "caption"],
  diagram: ["title", "diagram", "caption"],
  closing: ["title", "subtitle", "cta"],
};

/** 每页动效条数上限（防过度编排） */
export const MAX_PAGE_ANIMATIONS = 6;

export type SlideSpecValidation =
  | { ok: true; warnings?: string[]; spec: SlideSpec }
  | { ok: false; errors: string[] };

/**
 * compose 元素级护栏（边界/字阶/色彩/格式 + 溢出/边距/重叠警告）。
 * compose 页与 deck.layouts 版式声明共用同一判定。
 */
function validateComposeElementList(
  els: Array<Record<string, unknown>>,
  prefix: string,
  errors: string[],
  warnings: string[]
): void {
  const seen: Array<{ x: number; y: number; w: number; h: number; label: string; ei: number }> = [];
  for (const [ei, el] of els.entries()) {
    const et = `${prefix}[${ei}]`;
    const type = el.type as string;
    const x = Number(el.x), y = Number(el.y), w = Number(el.w);
    if (!["text", "divider", "image", "chip", "card"].includes(type)) {
      errors.push(`${et}.type 仅支持 text / divider / image / chip / card`);
      continue;
    }
    if (![x, y, w].every((n) => Number.isFinite(n) && n >= 0)) {
      errors.push(`${et} 坐标必须为非负数字`);
      continue;
    }
    if ((type === "image" || type === "card") && !Number.isFinite(Number(el.h))) {
      errors.push(`${et}（${type}）必须提供 h`);
    }
    // 提供了 h 的元素必须为正数：h:0/-10 会让越界检查失效并产出非法 CSS 高度
    if (el.h !== undefined) {
      const hv = Number(el.h);
      if (Number.isFinite(hv) && hv <= 0) {
        errors.push(`${et}.h 必须为正数（当前 ${el.h}）`);
      }
    }
    // 边界：画布 1280×720
    const h = Number(el.h ?? 0);
    if (x + w > 1280 || (Number.isFinite(h) && h > 0 && y + h > 720) || y > 720) {
      errors.push(`${et} 越界（画布 1280×720，当前 x+w=${x + w}, y+h=${Number.isFinite(h) ? y + h : y}）`);
    }
    if (type === "text") {
      if (!COMPOSE_SCALES.includes(el.scale as ComposeScale)) {
        errors.push(`${et}.scale 仅支持：${COMPOSE_SCALES.join(" / ")}`);
      }
      if (!COMPOSE_COLORS.includes(el.color as ComposeColor)) {
        errors.push(`${et}.color 仅支持调色板键：${COMPOSE_COLORS.join(" / ")}`);
      }
      if (typeof el.text !== "string" || !el.text.trim()) {
        errors.push(`${et}.text 不能为空`);
      }
    }
    if ((type === "divider" || type === "chip") && el.color !== undefined && !COMPOSE_COLORS.includes(el.color as ComposeColor)) {
      errors.push(`${et}.color 仅支持调色板键：${COMPOSE_COLORS.join(" / ")}`);
    }
    if (type === "image" && typeof el.src === "string" && !/\.(png|jpe?g|webp)$/i.test(el.src)) {
      errors.push(`${et}.src 必须为沙箱内 png/jpg/webp 相对路径`);
    }
    if (type === "card") {
      if (el.fill !== undefined && !COMPOSE_COLORS.includes(el.fill as ComposeColor)) {
        errors.push(`${et}.fill 仅支持调色板键：${COMPOSE_COLORS.join(" / ")}`);
      }
      if (el.opacity !== undefined) {
        const o = Number(el.opacity);
        if (!Number.isFinite(o) || o < 0 || o > 1) {
          errors.push(`${et}.opacity 取值 0-1（填充不透明度）`);
        }
      }
      if (el.radius !== undefined) {
        const r = Number(el.radius);
        if (!Number.isFinite(r) || r < 0 || r > 200) {
          errors.push(`${et}.radius 取值 0-200（px）`);
        }
      }
      if (el.borderColor !== undefined && !COMPOSE_COLORS.includes(el.borderColor as ComposeColor)) {
        errors.push(`${et}.borderColor 仅支持调色板键：${COMPOSE_COLORS.join(" / ")}`);
      }
    }
    // ---- warnings（不阻断）----
    if (type === "text" && COMPOSE_SCALES.includes(el.scale as ComposeScale) && typeof el.text === "string") {
      const fs = TYPE_SCALE_CHECK[el.scale as ComposeScale];
      if (x < 48 || y < 32) warnings.push(`${et} 距画布边缘过近（建议边距 ≥48px / 顶部 ≥32px）`);
      // 行数下限保护：旧公式在显式 h<单行高时容量估成 0 字，警告失真；lineHeight 非正数回落缺省
      const lhRaw = Number(el.lineHeight ?? 1.4);
      const lh = Number.isFinite(lhRaw) && lhRaw > 0 ? lhRaw : 1.4;
      const est = el.h
        ? Math.max(Math.floor(Number(el.h) / (fs * lh)), 1) * Math.max(Math.floor(w / fs), 1)
        : Math.max(Math.floor(w / fs), 1);
      if (el.h !== undefined && Number(el.h) < fs * lh) {
        warnings.push(
          `${et} 盒高 ${el.h}px < 单行高 ${Math.round(fs * lh)}px（字阶 ${el.scale}=${fs}px），文本将被裁剪——放大 h 或降低字阶`
        );
      }
      if (el.text.length > est) {
        warnings.push(
          `${et} 文本可能溢出（${el.text.length} 字 > 估算容量 ${est} 字，字阶 ${el.scale}=${fs}px 宽 ${w}px）——精简文案 / 缩小字号 / 增大盒子`
        );
      }
      seen.push({ x, y, w, h: Number(el.h ?? fs * 1.4), label: el.text.slice(0, 10), ei });
    }
  }
  // text 重叠检测：警告携带 compose 原始下标 + 双方盒矩形与文本摘要（可行动——按坐标改即可）
  for (let i = 0; i < seen.length; i++) {
    for (let j = i + 1; j < seen.length; j++) {
      const a = seen[i], b = seen[j];
      const overlapW = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapH = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (overlapW > 0 && overlapH > 0) {
        warnings.push(
          `${prefix}.compose 文本元素 #${a.ei}"${a.label}"(x${a.x},y${a.y},w${a.w},h${a.h}) 与 #${b.ei}"${b.label}"(x${b.x},y${b.y},w${b.w},h${b.h}) 重叠 ${Math.round(overlapW)}×${Math.round(overlapH)}px——挪开其一 / 缩小盒宽 / 降字阶`
        );
      }
    }
  }
}

/** 确定性校验：编译器与工具层共用同一份判定，prompt 规范与实现永不漂移 */
export function validateSlideSpec(value: unknown): SlideSpecValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof value !== "object" || value === null) {
    return { ok: false, errors: ["spec 必须是 JSON 对象"] };
  }
  const spec = value as Record<string, unknown>;

  if (spec.version !== 1) {
    errors.push("version 必须为 1");
  }
  const meta = spec.meta as Record<string, unknown> | undefined;
  if (typeof meta !== "object" || meta === null) {
    errors.push("meta 缺失（需含 title）");
  } else if (typeof meta.title !== "string" || !meta.title.trim()) {
    errors.push("meta.title 必填且非空");
  }

  const theme = spec.theme;
  if (theme !== undefined && theme !== "auto" && theme !== "light" && theme !== "dark") {
    errors.push('theme 仅支持 "auto" | "light" | "dark"');
  }

  const style = spec.style;
  if (style !== undefined && !SLIDE_STYLES.includes(style as SlideStyle)) {
    errors.push(`style 仅支持：${SLIDE_STYLES.join(" / ")}`);
  }

  // 设计 token 覆盖护栏：palette 键 ∈ 调色板键 + bg、值为 hex；typeScale 键 ∈ 字阶键、值为正数
  const palette = spec.palette as Record<string, unknown> | undefined;
  if (palette !== undefined) {
    if (typeof palette !== "object" || palette === null || Array.isArray(palette)) {
      errors.push("palette 必须为对象（键=调色板键，值=hex 色值）");
    } else {
      for (const [k, v] of Object.entries(palette)) {
        if (![...COMPOSE_COLORS, "bg"].includes(k as ComposeColor | "bg")) {
          errors.push(`palette 含非法键 "${k}"（仅支持：${[...COMPOSE_COLORS, "bg"].join(" / ")}）`);
        } else if (typeof v !== "string" || !/^#[0-9a-fA-F]{3,8}$/.test(v)) {
          errors.push(`palette.${k} 必须为 hex 色值（如 #22d3ee）`);
        }
      }
    }
  }
  const typeScaleOverride = spec.typeScale as Record<string, unknown> | undefined;
  if (typeScaleOverride !== undefined) {
    if (typeof typeScaleOverride !== "object" || typeScaleOverride === null || Array.isArray(typeScaleOverride)) {
      errors.push("typeScale 必须为对象（键=字阶键，值=正数 px）");
    } else {
      for (const [k, v] of Object.entries(typeScaleOverride)) {
        if (!COMPOSE_SCALES.includes(k as ComposeScale)) {
          errors.push(`typeScale 含非法键 "${k}"（仅支持：${COMPOSE_SCALES.join(" / ")}）`);
        } else if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 400) {
          errors.push(`typeScale.${k} 必须为 0-400 的正数（px）`);
        }
      }
    }
  }

  // 版式库护栏：id 唯一 + 元素级校验（与 compose 页共用判定）
  const layouts = spec.layouts as Array<Record<string, unknown>> | undefined;
  if (layouts !== undefined) {
    if (!Array.isArray(layouts) || layouts.length === 0) {
      errors.push("layouts 声明时需为非空数组");
    } else {
      const ids = layouts.map((t) => (t as Record<string, unknown>).id);
      for (const [ti, t] of layouts.entries()) {
        const tt = `layouts[${ti}]`;
        const rec = t as Record<string, unknown>;
        if (typeof rec !== "object" || rec === null) {
          errors.push(`${tt} 必须为对象`);
          continue;
        }
        if (typeof rec.id !== "string" || !rec.id.trim()) {
          errors.push(`${tt}.id 不能为空`);
        }
        if (typeof rec.name !== "string" || !rec.name.trim()) {
          errors.push(`${tt}.name 不能为空`);
        }
        const els = rec.compose as Array<Record<string, unknown>> | undefined;
        if (!Array.isArray(els) || els.length === 0) {
          errors.push(`${tt}（${String(rec.id ?? "?")}）需非空 compose 元素数组`);
        } else {
          validateComposeElementList(els, `${tt}.compose`, errors, warnings);
        }
      }
      const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
      if (dupIds.length > 0) {
        errors.push(`layouts.id 重复：${[...new Set(dupIds)].join(" / ")}`);
      }
    }
  }

  const pagesAnim = spec.pages;
  void pagesAnim;

  const transition = spec.transition;
  if (
    transition !== undefined &&
    !SLIDE_TRANSITIONS.includes(transition as SlideTransitionKind)
  ) {
    errors.push(
      `transition 仅支持：${SLIDE_TRANSITIONS.join(" / ")}`
    );
  }

  const pages = spec.pages;
  if (!Array.isArray(pages) || pages.length === 0) {
    errors.push("pages 必须为非空数组");
    return { ok: false, errors };
  }

  pages.forEach((page, idx) => {
    const at = `pages[${idx}]`;
    if (typeof page !== "object" || page === null) {
      errors.push(`${at} 必须是对象`);
      return;
    }
    const p = page as Record<string, unknown>;
    const animations = p.animations;
    if (animations !== undefined) {
      if (!Array.isArray(animations)) {
        errors.push(`${at}.animations 必须为数组`);
      } else {
        if (animations.length > MAX_PAGE_ANIMATIONS) {
          errors.push(
            `${at}.animations 每页最多 ${MAX_PAGE_ANIMATIONS} 条（当前 ${animations.length}）`
          );
        }
        const layout = p.layout as SlideLayout | undefined;
        animations.forEach((a, ai) => {
          const aAt = `${at}.animations[${ai}]`;
          if (typeof a !== "object" || a === null) {
            errors.push(`${aAt} 必须是对象`);
            return;
          }
          const anim = a as Record<string, unknown>;
          if (
            !SLIDE_ANIMATION_TARGETS.includes(
              anim.target as SlideAnimationTarget
            )
          ) {
            errors.push(
              `${aAt}.target 非法（${String(anim.target)}），仅支持：${SLIDE_ANIMATION_TARGETS.join(" / ")}`
            );
          } else if (
            layout &&
            SLIDE_LAYOUTS.includes(layout) &&
            !LAYOUT_ANIMATION_TARGETS[layout].includes(
              anim.target as SlideAnimationTarget
            )
          ) {
            errors.push(
              `${aAt}.target "${String(anim.target)}" 不适用于 ${layout} 布局（可用：${LAYOUT_ANIMATION_TARGETS[layout].join(" / ")}）`
            );
          }
          if (!SLIDE_ANIMATION_EFFECTS.includes(anim.effect as SlideAnimationEffect)) {
            errors.push(
              `${aAt}.effect 非法（${String(anim.effect)}），仅支持：${SLIDE_ANIMATION_EFFECTS.join(" / ")}`
            );
          }
          if (
            anim.trigger !== undefined &&
            !SLIDE_ANIMATION_TRIGGERS.includes(anim.trigger as SlideAnimationTrigger)
          ) {
            errors.push(
              `${aAt}.trigger 非法（${String(anim.trigger)}），仅支持：${SLIDE_ANIMATION_TRIGGERS.join(" / ")}`
            );
          }
          const delay = anim.delayMs;
          if (
            delay !== undefined &&
            (typeof delay !== "number" || delay < 0 || delay > 2000)
          ) {
            errors.push(`${aAt}.delayMs 需在 0-2000 之间`);
          }
          const dur = anim.durationMs;
          if (
            dur !== undefined &&
            (typeof dur !== "number" || dur < 100 || dur > 3000)
          ) {
            errors.push(`${aAt}.durationMs 需在 100-3000 之间`);
          }
        });
      }
    }
    if (!SLIDE_LAYOUTS.includes(p.layout as SlideLayout)) {
      errors.push(
        `${at}.layout 非法（${String(p.layout)}），仅支持：${SLIDE_LAYOUTS.join(" / ")}`
      );
      return;
    }
    const layout = p.layout as SlideLayout;
    const needTitle = !["quote", "big-number", "compose", "template"].includes(layout);
    if (layout === "stat-grid") {
      const stats = p.stats as Array<Record<string, unknown>> | undefined;
      const okStats =
        Array.isArray(stats) &&
        stats.length >= 2 &&
        stats.length <= 4 &&
        stats.every(
          (it) =>
            typeof it === "object" &&
            it !== null &&
            typeof (it as unknown as SlideStat).value === "string" &&
            !!(it as unknown as SlideStat).value.trim() &&
            typeof (it as unknown as SlideStat).label === "string" &&
            !!(it as unknown as SlideStat).label.trim()
        );
      if (!okStats) errors.push(`${at}（stat-grid）需 2-4 项 { value, label } 指标`);
    }
    if (layout === "closing" && !Array.isArray(p.cta)) {
      errors.push(`${at}（closing）建议提供 cta 行数组（联系/行动号召）`);
    }
    // compose 构图层护栏
    if (layout === "compose") {
      const els = p.compose as Array<Record<string, unknown>> | undefined;
      if (!Array.isArray(els) || els.length === 0) {
        errors.push(`${at}（compose）需提供非空 compose 元素数组`);
      } else {
        validateComposeElementList(els, `${at}.compose`, errors, warnings);
      }
    }

    // 版式页护栏：模板引用存在 + 槽位完整（元素级校验在 layouts[] 声明处已做）
    if (layout === "template") {
      const layouts = spec.layouts as Array<Record<string, unknown>> | undefined;
      const tplId = p.template as string;
      if (typeof tplId !== "string" || !tplId.trim()) {
        errors.push(`${at}（template）缺 template 引用`);
      } else if (!Array.isArray(layouts) || layouts.length === 0) {
        errors.push(`${at}（template）deck 未声明 layouts 版式库`);
      } else {
        const tpl = layouts.find((t) => (t as Record<string, unknown>).id === tplId) as
          | Record<string, unknown>
          | undefined;
        if (!tpl) {
          const avail = layouts.map((t) => (t as Record<string, unknown>).id).join(" / ");
          errors.push(`${at}（template）引用的版式 "${tplId}" 不存在；可用：${avail}`);
        } else {
          const params = (p.params ?? {}) as Record<string, string>;
          const slots = ((tpl.compose as Array<Record<string, unknown>>) ?? [])
            .map((e) => e.slot as string)
            .filter(Boolean);
          const missing = slots.filter((sl) => !(sl in params));
          if (missing.length > 0) {
            errors.push(`${at}（template "${tplId}"）缺槽位参数：${missing.join(" / ")}`);
          }
        }
      }
    }
    const bg = p.background as Record<string, unknown> | undefined;
    if (bg !== undefined) {
      if (typeof bg !== "object" || bg === null) {
        errors.push(`${at}.background 必须为对象`);
      } else {
        const hasSrc = typeof bg.src === "string" && !!bg.src.trim();
        const hasColor = typeof bg.color === "string" && !!bg.color.trim();
        if (!hasSrc && !hasColor) {
          errors.push(`${at}.background 需提供 src（图片）或 color（纯色）`);
        }
        if (hasSrc && !/\.(png|jpe?g|webp)$/i.test(String(bg.src))) {
          errors.push(`${at}.background.src 必须为沙箱内 png/jpg/webp 相对路径`);
        }
        if (hasColor && !/^#[0-9a-fA-F]{3,8}$/.test(String(bg.color))) {
          errors.push(`${at}.background.color 必须为 hex 颜色（如 #0f1613）`);
        }
        if (bg.scrim !== undefined) {
          const n = Number(bg.scrim);
          if (Number.isNaN(n) || n < 0 || n > 1) {
            errors.push(`${at}.background.scrim 取值 0-1（遮罩不透明度）`);
          }
          if (!hasSrc) {
            errors.push(`${at}.background.scrim 仅在 src 背景下生效`);
          }
        }
      }
    }
    const img = p.image as Record<string, unknown> | undefined;
    if (img !== undefined) {
      if (typeof img !== "object" || img === null) {
        errors.push(`${at}.image 必须为对象`);
      } else if (
        typeof img.src !== "string" ||
        !/\.(png|jpe?g|webp)$/i.test(img.src)
      ) {
        errors.push(
          `${at}.image.src 必须为沙箱内 png/jpg/webp 相对路径（如 assets/cover.png）`
        );
      } else if (
        img.position !== undefined &&
        img.position !== "right" &&
        img.position !== "full"
      ) {
        errors.push(`${at}.image.position 仅支持 "right" | "full"`);
      } else if (layout === "image" && !img.src.trim()) {
        errors.push(`${at}（image 布局）缺 image.src`);
      }
    }
    if (needTitle && (typeof p.title !== "string" || !p.title.trim())) {
      errors.push(`${at}（${layout}）缺 title`);
    }
    if (layout === "bullets" || layout === "two-col") {
      const hasBullets =
        Array.isArray(p.bullets) &&
        p.bullets.length > 0 &&
        p.bullets.every((b) => typeof b === "string" && b.trim());
      const hasColumns =
        Array.isArray(p.columns) &&
        p.columns.length === 2 &&
        p.columns.every(
          (c) =>
            typeof c === "object" &&
            c !== null &&
            (Array.isArray((c as SlideColumn).bullets) ||
              typeof (c as SlideColumn).heading === "string")
        );
      if (layout === "bullets" && !hasBullets) {
        errors.push(`${at}（bullets）缺非空 bullets 字符串数组`);
      }
      if (layout === "two-col" && !hasColumns) {
        errors.push(`${at}（two-col）缺合法 columns 双栏`);
      }
    }
    if (layout === "quote" && (typeof p.quote !== "string" || !p.quote.trim())) {
      errors.push(`${at}（quote）缺 quote 文本`);
    }
    if (layout === "big-number" && (typeof p.number !== "string" || !p.number.trim())) {
      errors.push(`${at}（big-number）缺 number 大字数据`);
    }
    if (layout === "chart") {
      const chart = p.chart as SlideChartSpec | undefined;
      if (typeof chart !== "object" || chart === null) {
        errors.push(`${at}（chart）缺 chart 描述`);
      } else {
        validateSlideChart(chart, at, errors);
      }
    }
    if (layout === "diagram") {
      const diagram = p.diagram as SlideDiagramRef | undefined;
      if (typeof diagram !== "object" || diagram === null || !diagram.src?.trim()) {
        errors.push(
          `${at}（diagram）缺 diagram.src（先用 diagram_get_spec / write_file 创建示意图到沙箱，diagram_check 通过后再引用）`
        );
      } else if (!/\.html?$/i.test(diagram.src)) {
        errors.push(
          `${at}.diagram.src 必须为沙箱内 diagram 能力产出的 .html 相对路径（如 diagrams/arch.html）`
        );
      }
      if (
        diagram !== undefined &&
        typeof diagram === "object" &&
        diagram.preferDark !== undefined &&
        typeof diagram.preferDark !== "boolean"
      ) {
        errors.push(`${at}.diagram.preferDark 必须为布尔值（示意图亮/暗主题）`);
      }
    }
    if (typeof p.notes !== "string" || !p.notes.trim()) {
      errors.push(`${at} 缺演讲者备注 notes（每页必配）`);
    }
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, warnings, spec: value as unknown as SlideSpec };
}

/**
 * 版式页展开：layout:"template" + params → compose 页（编译器与渲染器只消费展开态）。
 * 纯函数：不校验（引用/槽位完整性由 validateSlideSpec 保证）、不修改入参。
 * 槽位替换规则：元素 slot 命中 params 键 → text/chip 替换 text 字段、image 替换 src 字段。
 */
export function expandTemplates(spec: SlideSpec): SlideSpec {
  if (!spec.layouts?.length) return spec;
  const byId = new Map(spec.layouts.map((t) => [t.id, t]));
  const pages = spec.pages.map((page): SlidePage => {
    if (page.layout !== "template" || !page.template) return page;
    const tpl = byId.get(page.template);
    if (!tpl) return page; // 引用完整性由 validateSlideSpec 保证，此处兜底原样返回
    const params = page.params ?? {};
    const compose = tpl.compose.map((el) => {
      // divider / card 无 slot 字段（装饰件与纯几何背景件），此判断同时完成类型收窄
      if (el.type === "divider" || el.type === "card") return el;
      if (!el.slot || !(el.slot in params)) return el;
      const value = params[el.slot];
      if (el.type === "text" || el.type === "chip") return { ...el, text: value };
      if (el.type === "image") return { ...el, src: value };
      return el;
    });
    // 派生页：抹掉 template/params，改为等价的自包含 compose 页
    const derived = { ...page };
    delete derived.template;
    delete derived.params;
    return { ...derived, layout: "compose", compose } as SlidePage;
  });
  return { ...spec, pages };
}

/** deckId/title → 产物文件名 slug（保留 CJK，剥离路径分隔与控制字符） */
export function deckSlug(input: string): string {
  const slug = input
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 48);
  return slug || "deck";
}

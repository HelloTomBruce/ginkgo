/**
 * slide-spec：app-ppt 的幻灯片结构化模型（agent 的唯一写作面）。
 *
 * 同构模块（零 Node 依赖）：服务端编译器（HTML/PPTX）与客户端投影均可消费。
 * 设计对齐平台 chart-spec 哲学——模型产 spec，确定性代码产视图：
 * 页级 diff、局部修订、「第 N 页拆成两页」在这层天然成立。
 */

/** 产物约定目录（相对会话沙箱根） */
export const DECKS_DIR = "decks";

/** compile_deck 与 prompt 同源的缺省 spec 路径 */
export const DEFAULT_SPEC_PATH = `${DECKS_DIR}/deck.spec.json`;

export const SLIDE_LAYOUTS = [
  "title",
  "bullets",
  "two-col",
  "quote",
  "big-number",
  "chart",
] as const;

export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];

/** 图表页的确定性图表描述（编译器映射为 HTML/SVG 与 pptx 原生图表） */
export interface SlideChartSpec {
  type: "bar" | "line" | "pie";
  labels: string[];
  /** 与 labels 等长的数值序列 */
  values: number[];
  caption?: string;
}

export interface SlideColumn {
  heading?: string;
  bullets?: string[];
}

export interface SlidePage {
  layout: SlideLayout;
  title?: string;
  subtitle?: string;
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
  /** 演讲者备注（每页必配） */
  notes?: string;
  /** 元素入场动效（可选，每页 ≤ MAX_PAGE_ANIMATIONS 条；PPTX timing 树 + HTML 交错入场） */
  animations?: SlideAnimation[];
}

export interface SlideSpec {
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
  /**
   * 切页动效（PPTX 注入 OOXML transition；HTML 切页淡入始终存在）。
   * 缺省 "fade"（与 HTML 切页体验对齐）；"none" 生成静态翻页 deck。
   */
  transition?: SlideTransitionKind;
  pages: SlidePage[];
}

export const SLIDE_TRANSITIONS = ["fade", "push", "wipe", "none"] as const;
export type SlideTransitionKind = (typeof SLIDE_TRANSITIONS)[number];

// ---------------------------------------------------------------------------
// 元素级入场动画（PPTX <p:timing>；参照 PPT Master 的声明式动效模式）
// ---------------------------------------------------------------------------

/** 布局感知的动画目标（形状语义位） */
export const SLIDE_ANIMATION_TARGETS = [
  "title",
  "subtitle",
  "content",
  "columnLeft",
  "columnRight",
  "quote",
  "attribution",
  "number",
  "caption",
  "chart",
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
  bullets: ["title", "content"],
  "two-col": ["title", "columnLeft", "columnRight"],
  quote: ["quote", "attribution"],
  "big-number": ["number", "caption"],
  chart: ["title", "chart", "caption"],
};

/** 每页动效条数上限（防过度编排） */
export const MAX_PAGE_ANIMATIONS = 6;

export type SlideSpecValidation =
  | { ok: true; spec: SlideSpec }
  | { ok: false; errors: string[] };

/** 确定性校验：编译器与工具层共用同一份判定，prompt 规范与实现永不漂移 */
export function validateSlideSpec(value: unknown): SlideSpecValidation {
  const errors: string[] = [];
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
    const needTitle = layout !== "quote" && layout !== "big-number";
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
      } else if (
        !Array.isArray(chart.labels) ||
        !Array.isArray(chart.values) ||
        chart.labels.length === 0 ||
        chart.labels.length !== chart.values.length ||
        chart.values.some((v) => typeof v !== "number" || Number.isNaN(v))
      ) {
        errors.push(`${at}（chart）labels 与 values 必须为等长非空数组且 values 全为数值`);
      } else if (!["bar", "line", "pie"].includes(chart.type)) {
        errors.push(`${at}（chart）type 仅支持 bar / line / pie`);
      }
    }
    if (typeof p.notes !== "string" || !p.notes.trim()) {
      errors.push(`${at} 缺演讲者备注 notes（每页必配）`);
    }
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, spec: value as unknown as SlideSpec };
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

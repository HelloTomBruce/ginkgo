import React from "react";
import { defineComponent } from "@openuidev/react-lang";
import {
  SLIDE_THUMBNAILS_COMPONENT_NAME,
  SLIDE_THUMBNAILS_DESCRIPTION,
  slideThumbnailsProps,
} from "@ginkgolab/components/primitives/slideThumbnailsProps";
import {
  COMPOSE_CSS,
  COMPOSE_PREVIEW_STYLE_CSS,
  paletteToCssVars,
  renderComposeHtml,
  STYLE_PREVIEW_FONTS,
} from "../compose/renderHtml";
import type { ComposeElement } from "../pptSpec";
import type { ComposeScale } from "../pptSpec";

/**
 * ppt 自持版式预览组件（SlideThumbnails，与 L2 原语同名同签名）。
 *
 * 与 L2 通用实现的本质差异：渲染不经 React 元素树，而是调用
 * `../compose/renderHtml` 同构内核（服务端编译器 deckHtml 同一份实现）——
 * 对话内预览与编译产物消费同一份渲染代码，「预览 = 产物」结构成立，
 * 不靠模型纪律维持两份实现同步。
 *
 * 取色手法与 deck 产物一致：元素 markup 引用 var(--deck-*)，本组件在
 * 画布容器上以 inline style 定义这组变量（palette prop → CSS 变量），
 * deck 则由 :root 主题块定义——同一份 markup 两种宿主各自取色。
 *
 * props 签名与 L2 slideThumbnailsProps 完全一致（DSL 调用形态零变化）。
 */

export interface SlideThumbnailsProps {
  /** 画布尺寸 px（如 1280×720） */
  canvas: { width: number; height: number };
  /** 字阶表：键 → px */
  typeScale: Record<string, number>;
  /** 调色板：键 → hex（注入为画布的 --deck-* CSS 变量） */
  palette: Record<string, string>;
  /** 每个版式的 compose 元素数组（与服务端 spec 同构） */
  slides: ComposeElement[][];
  /** 可选版式名（与 slides 等长） */
  titles?: string[];
  /** 渲染缩放（缺省 0.4 → 1280×720 渲染为 512×288） */
  scale?: number;
  /** 可选风格档标识（对齐字体栈与结构覆盖样式） */
  style?: string;
}

/** 色板兜底（模型注入不全时保证画布可读：bg/fg/border/card 至少可渲染） */
const FALLBACK_PALETTE: Record<string, string> = {
  bg: "#ffffff",
  fg: "#1a1a1a",
  subtle: "#6b7280",
  brand: "#0d9488",
  gold: "#a16207",
  border: "#e5e7eb",
  muted: "#9ca3af",
  card: "#ffffff",
  brandSoft: "#f0fdfa",
};

const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

/** palette → CSS 变量（共享映射）；非 hex 值丢弃、缺省键落兜底——DSL 宽进严出 */
function paletteCssVars(palette: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(palette)) {
    if (typeof v === "string" && HEX_RE.test(v)) clean[k] = v;
  }
  return paletteToCssVars({ ...FALLBACK_PALETTE, ...clean });
}

/** slides prop 收敛：DSL 运行期可能给字符串（JSON）或嵌套数组，宽进严出 */
function normalizeSlides(raw: unknown): ComposeElement[][] {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      v = [];
    }
  }
  return Array.isArray(v)
    ? (v.filter(Array.isArray) as unknown as ComposeElement[][]).map((els) =>
        els.filter((e) => e != null && typeof e === "object")
      )
    : [];
}

let styleInjected = false;

/** COMPOSE_CSS 一次性注入文档头（组件幂等；deck 同款文本，杜绝两份样式漂移） */
function ensureComposeStyle(): void {
  if (styleInjected || typeof document === "undefined") return;
  const el = document.createElement("style");
  el.setAttribute("data-ppt-compose", "");
  el.textContent = `${COMPOSE_CSS}\n${COMPOSE_PREVIEW_STYLE_CSS}`;
  document.head.appendChild(el);
  styleInjected = true;
}

export const SlideThumbnails: React.FC<SlideThumbnailsProps> = ({
  canvas,
  typeScale,
  palette,
  slides = [],
  titles,
  scale = 0.4,
  style,
}) => {
  React.useEffect(() => {
    ensureComposeStyle();
  }, []);

  const safeSlides = normalizeSlides(slides);
  const ts = typeScale as Record<ComposeScale, number>;
  // 数值收敛：DSL 宽进（canvas/scale 可能是字符串/缺失），兜底画布 1280×720、缩放 0.4
  const rawW = Number(canvas?.width), rawH = Number(canvas?.height), rawScale = Number(scale);
  const cw = Number.isFinite(rawW) && rawW > 0 ? rawW : 1280;
  const ch = Number.isFinite(rawH) && rawH > 0 ? rawH : 720;
  const k = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 0.4;
  const W = cw * k;
  const H = ch * k;

  const styleKey =
    typeof style === "string" && style in STYLE_PREVIEW_FONTS ? style : "classic";
  const fontFamily = STYLE_PREVIEW_FONTS[styleKey];

  return (
    <div className="flex flex-wrap gap-3 not-prose">
      {safeSlides.map((els, i) => (
        <div key={`slide-${i}`} className="shrink-0">
          {titles?.[i] && (
            <div className="text-[10px] text-muted-foreground mb-1">
              {titles[i]}
            </div>
          )}
          {/* 外层壳：缩放后的可视尺寸；内层 1280×720 画布经 transform 缩放——
              元素坐标/字号与产物 1:1（不走 L2 的逐元素乘 k，避免两套几何） */}
          <div
            className="relative overflow-hidden rounded-md border"
            style={{ width: W, height: H }}
            role="img"
            aria-label={`版式预览 ${i + 1}`}
          >
            <div
              className="layout-compose"
              data-style={styleKey}
              style={{
                width: cw,
                height: ch,
                transform: `scale(${k})`,
                transformOrigin: "top left",
                background: "var(--deck-bg)",
                borderColor: "var(--deck-border)",
                fontFamily,
                position: "relative",
                ...(paletteCssVars(palette) as React.CSSProperties),
              }}
              // 渲染内核产物（与服务端 compile 同一函数）；元素来自模型 DSL，
              // 内核已做 escapeHtml，无 XSS 面
              dangerouslySetInnerHTML={{ __html: renderComposeHtml(els, ts) }}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

// ===== UiSpec 组件库定义（同名同签名替换 L2 实现；schema 面复用 L2 props）=====
export const SlideThumbnailsDef = defineComponent({
  name: SLIDE_THUMBNAILS_COMPONENT_NAME,
  description: SLIDE_THUMBNAILS_DESCRIPTION,
  // props 与 Schema 面共用同一份定义——改 props 时 prompt 文档自动跟随
  props: slideThumbnailsProps,
  component: ({ props }: { props: Record<string, unknown> }) => (
    <SlideThumbnails
      canvas={(props?.canvas as SlideThumbnailsProps["canvas"]) ?? { width: 1280, height: 720 }}
      typeScale={(props?.typeScale as Record<string, number>) ?? {}}
      palette={(props?.palette as Record<string, string>) ?? {}}
      slides={(props?.slides as ComposeElement[][]) ?? []}
      titles={props?.titles as string[] | undefined}
      scale={typeof props?.scale === "number" ? props.scale : undefined}
      style={typeof props?.style === "string" ? props.style : undefined}
    />
  ),
});

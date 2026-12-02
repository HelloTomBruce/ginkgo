"use client";

import React from "react";
import { defineComponent } from "@openuidev/react-lang";
import { z } from "zod";
import { ComponentSafeWrapper } from "../internal/ComponentSafeWrapper";

/**
 * SlideThumbnails：缩略画布渲染原语（领域中立）。
 *
 * 给定画布尺寸、设计 token（字阶表 / 调色板）与绝对定位布局元素，
 * 渲染一排缩略幻灯片画布——供生成类应用在对话内呈现"版式/构图预览"。
 * 组件只做「token 查表渲染」，不含任何具体应用的 schema 语义；
 * 设计 token 由调用方注入（模型从应用 prompt 的动态参数表取值）。
 */

export interface SlideThumbnailElement {
  type: "text" | "divider" | "image" | "chip";
  x: number;
  y: number;
  w: number;
  h?: number;
  /** text/chip 文本；image 为引用路径（非 http/data 时渲染占位框） */
  text?: string;
  src?: string;
  /** 字阶键（typeScale 查表） */
  scale?: string;
  /** 调色板键（palette 查表） */
  color?: string;
  weight?: "normal" | "bold";
  align?: "left" | "center" | "right";
  lineHeight?: number;
  letterSpacing?: number;
  thickness?: number;
  fit?: "cover" | "contain";
  /** 版式槽位标记（预览渲染不消费，仅供上层语义） */
  slot?: string;
}

export interface SlideThumbnailsProps {
  /** 画布尺寸 px（如 1280×720） */
  canvas: { width: number; height: number };
  /** 字阶表：键 → px */
  typeScale: Record<string, number>;
  /** 调色板：键 → hex */
  palette: Record<string, string>;
  /** 每个版式的绝对定位元素数组 */
  slides: SlideThumbnailElement[][];
  /** 可选版式名（与 slides 等长） */
  titles?: string[];
  /** 渲染缩放（缺省 0.4 → 1280×720 渲染为 512×288） */
  scale?: number;
}

/** 缺省设计 token（应用注入不全时的兜底，避免生成 "1px solid undefined" 这类非法样式） */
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

const FALLBACK_TYPE_SCALE: Record<string, number> = {
  hero: 96, display: 48, title: 36, heading: 26, body: 18, small: 15, tiny: 12,
};

/** 取色：元素指定键 → 同名缺省 → fg 缺省 */
function colorOf(
  palette: Record<string, string>,
  key: string | undefined,
  fallbackKey = "fg"
): string {
  return (
    (key ? palette[key] : undefined) ??
    FALLBACK_PALETTE[key ?? fallbackKey] ??
    FALLBACK_PALETTE[fallbackKey]
  );
}

/** 元素 → 渲染（px × k 缩放；色/字查表兜底） */
function renderElement(
  el: SlideThumbnailElement,
  index: number,
  k: number,
  typeScale: Record<string, number>,
  palette: Record<string, string>
): React.ReactNode {
  const X = el.x * k, Y = el.y * k, W = el.w * k, H = (el.h ?? 0) * k;
  const color = colorOf(palette, el.color);
  switch (el.type) {
    case "text": {
      const fs = (typeScale[el.scale ?? "body"] ?? FALLBACK_TYPE_SCALE[el.scale ?? "body"] ?? 18) * k;
      const lh = el.lineHeight ?? 1.4;
      const h = H || fs * lh * Math.max(Math.ceil((el.text ?? "").length / Math.max(Math.floor(W / fs), 1)), 1);
      return (
        <div
          key={index}
          style={{
            position: "absolute", left: X, top: Y, width: W, height: h,
            fontSize: fs, color, lineHeight: lh,
            fontWeight: el.weight === "bold" ? 700 : 400,
            letterSpacing: el.letterSpacing ? el.letterSpacing * k : undefined,
            textAlign: (el.align ?? "left") as React.CSSProperties["textAlign"],
            whiteSpace: "pre-wrap", overflow: "hidden",
          }}
        >
          {el.text}
        </div>
      );
    }
    case "divider":
      return (
        <div
          key={index}
          style={{
            position: "absolute", left: X, top: Y, width: W,
            height: Math.max((el.thickness ?? 1) * k, 1),
            background: colorOf(palette, el.color, "border"),
          }}
        />
      );
    case "image": {
      const src = el.src ?? "";
      const loadable = /^(https?:|data:)/.test(src);
      return (
        <div
          key={index}
          style={{
            position: "absolute", left: X, top: Y, width: W, height: H,
            background: loadable ? undefined : colorOf(palette, "brandSoft", "bg"),
            border: `1px solid ${colorOf(palette, "border", "border")}`,
            borderRadius: 4, overflow: "hidden",
            display: "flex", alignItems: "center", justifyContent: "center",
            backgroundImage: loadable ? `url("${src}")` : undefined,
            backgroundSize: (el.fit ?? "cover") as React.CSSProperties["backgroundSize"],
            backgroundPosition: "center",
          }}
        >
          {!loadable && (
            <span style={{ fontSize: 10 * k, color: colorOf(palette, "subtle", "subtle") }}>
              🖼 {src.split("/").pop()}
            </span>
          )}
        </div>
      );
    }
    case "chip": {
      const h = H || 56 * k;
      return (
        <div
          key={index}
          style={{
            position: "absolute", left: X, top: Y, width: W, height: h,
            border: `1px solid ${colorOf(palette, el.color, "brand")}`,
            borderRadius: 8 * k, color,
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 14 * k, letterSpacing: 1,
          }}
        >
          {el.text}
        </div>
      );
    }
    default:
      return null;
  }
}

export const SlideThumbnails: React.FC<SlideThumbnailsProps> = ({
  canvas,
  typeScale,
  palette,
  slides = [],
  titles,
  scale = 0.4,
}) => {
  // slides 是嵌套数组（版式 → 元素数组）——parseArrayProp 会滤掉数组项，专用解析
  const safeSlides: SlideThumbnailElement[][] = (() => {
    let raw: unknown = slides;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = [];
      }
    }
    return Array.isArray(raw)
      ? (raw.filter(Array.isArray) as unknown as SlideThumbnailElement[][]).map(
          (els) => els.filter((e) => e != null && typeof e === "object")
        )
      : [];
  })();

  const W = canvas.width * scale;
  const H = canvas.height * scale;
  return (
    <div className="flex flex-wrap gap-3 not-prose">
      {safeSlides.map((els, i) => {
        const bg = colorOf(palette, "bg", "bg");
        return (
          <div key={`slide-${i}`} className="shrink-0">
            {titles?.[i] && (
              <div className="text-[10px] text-muted-foreground mb-1">
                {titles[i]}
              </div>
            )}
            <div
              className="relative overflow-hidden rounded-md border"
              style={{ width: W, height: H, background: bg, borderColor: colorOf(palette, "border", "border") }}
              role="img"
              aria-label={`版式预览 ${i + 1}`}
            >
              {els.map((el, ei) => renderElement(el, ei, scale, typeScale, palette))}
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ===== UiSpec 组件库定义（数组参数形态，与 PlanReviewCard 一致）=====
export const SlideThumbnailsDef = defineComponent({
  name: "SlideThumbnails",
  description:
    "缩略画布渲染原语（领域中立）：给定画布尺寸、设计 token（typeScale 字阶表 / palette 调色板）与绝对定位布局元素（text/divider/image/chip），渲染一排缩略幻灯片画布。用于版式/构图设计的对话内预览确认——元素坐标 px 相对画布，scale 键查 typeScale、color 键查 palette。",
  props: z.object({
    canvas: z.any().describe("画布尺寸 { width, height }（px）"),
    typeScale: z.any().describe("字阶表 { 键: px }，如 { hero: 116, display: 48, body: 20 }"),
    palette: z.any().describe("调色板 { 键: hex }，如 { fg: '#111', brand: '#d93a2b', bg: '#f4f4f2' }"),
    slides: z.any().describe("版式元素数组的数组：[[{ type, x, y, w, h?, text?, scale?, color?, ... }], ...]"),
    titles: z.any().optional().describe("可选版式名数组（与 slides 等长）"),
    scale: z.any().optional().describe("渲染缩放（缺省 0.4）"),
  }),
  component: ({ props }: { props: Record<string, unknown> }) => (
    <ComponentSafeWrapper name="SlideThumbnails">
      <SlideThumbnails
        canvas={(props?.canvas as SlideThumbnailsProps["canvas"]) ?? { width: 1280, height: 720 }}
        typeScale={(props?.typeScale as Record<string, number>) ?? {}}
        palette={(props?.palette as Record<string, string>) ?? {}}
        slides={(props?.slides as SlideThumbnailElement[][]) ?? []}
        titles={props?.titles as string[] | undefined}
        scale={typeof props?.scale === "number" ? props.scale : undefined}
      />
    </ComponentSafeWrapper>
  ),
});

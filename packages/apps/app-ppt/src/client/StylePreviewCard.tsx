"use client";

/**
 * 风格卡片与真实微缩幻灯片画布（StyleCatalogView 与 StyleDetailDialog 共用）。
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Sparkles } from "lucide-react";
import {
  paletteToCssVars,
  renderComposeHtml,
  STYLE_PREVIEW_FONTS,
} from "../compose/renderHtml";
import { ensureComposeStyle } from "./composeStyleDom";
import {
  activePalette,
  BASE_STYLE_LABEL,
  buildStylePreviewSlide,
  type StyleItem,
} from "./styleLibrary";

const SLIDE_W = 1280;
const SLIDE_H = 720;

/** 按容器宽度自适应缩放的真实微缩幻灯片画布 */
export const MiniSlideCanvas: React.FC<{
  styleItem: StyleItem;
  scheme?: "light" | "dark";
  fallbackScale?: number;
}> = ({ styleItem, scheme, fallbackScale = 0.21 }) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(fallbackScale);

  useEffect(() => {
    ensureComposeStyle();
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = (width: number) => {
      if (width > 0) setScale(width / SLIDE_W);
    };
    update(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number") update(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const pal = activePalette(styleItem, scheme);
  const previewElements = useMemo(() => buildStylePreviewSlide(styleItem), [styleItem]);
  const previewHtml = useMemo(
    () => renderComposeHtml(previewElements, styleItem.typeScale),
    [previewElements, styleItem.typeScale]
  );
  const fontFamily = STYLE_PREVIEW_FONTS[styleItem.baseStyle] ?? STYLE_PREVIEW_FONTS.classic;

  return (
    <div
      ref={hostRef}
      className="w-full aspect-video relative overflow-hidden"
      style={{ background: pal.bg }}
    >
      <div
        className="layout-compose"
        data-style={styleItem.baseStyle}
        style={{
          width: SLIDE_W,
          height: SLIDE_H,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          background: "var(--deck-bg)",
          borderColor: "var(--deck-border)",
          fontFamily,
          position: "relative",
          ...(paletteToCssVars(pal) as React.CSSProperties),
        }}
        dangerouslySetInnerHTML={{ __html: previewHtml }}
      />
    </div>
  );
};

interface StylePreviewCardProps {
  style_: StyleItem;
  copied: boolean;
  canApply: boolean;
  onPreview: () => void;
  onCopy: () => void;
  onApply: () => void;
}

export const StylePreviewCard: React.FC<StylePreviewCardProps> = ({
  style_: st,
  copied,
  canApply,
  onPreview,
  onCopy,
  onApply,
}) => {
  const pal = activePalette(st);

  return (
    <div className="group rounded-xl border border-border bg-card overflow-hidden flex flex-col hover:ring-2 hover:ring-brand/40 transition-shadow">
      <button
        type="button"
        onClick={onPreview}
        aria-label={`预览风格 ${st.label}`}
        className="relative w-full text-left cursor-pointer border-b border-border overflow-hidden focus:outline-none"
      >
        <MiniSlideCanvas styleItem={st} />
        <span className="absolute top-2 right-2 text-[10px] px-1.5 py-0.5 rounded bg-black/55 text-white backdrop-blur-xs">
          {st.forceDark ? "恒暗" : BASE_STYLE_LABEL[st.baseStyle] ?? st.baseStyle}
        </span>
      </button>

      <div className="p-2.5 flex-1 flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={onPreview}
            className="text-left min-w-0 flex-1 cursor-pointer"
          >
            <div className="text-xs font-semibold text-foreground truncate">{st.label}</div>
            {st.subtitle && (
              <div className="text-[11px] text-foreground-subtle line-clamp-1 mt-0.5">
                {st.subtitle}
              </div>
            )}
          </button>
          <div className="flex items-center gap-0.5 shrink-0 pt-0.5">
            {[pal.bg, pal.fg, pal.brand, pal.gold].map((hex, i) => (
              <span
                key={`${st.key}-dot-${i}`}
                className="w-2.5 h-2.5 rounded-full border border-border/80"
                style={{ background: hex }}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1.5 pt-1 mt-auto border-t border-border/50">
          <span className="text-[10px] text-foreground-faint truncate">
            {st.category} · {BASE_STYLE_LABEL[st.baseStyle] ?? st.baseStyle}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onCopy}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
              title="复制风格提示词，可自由粘贴或修改"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-success-fg" />
                  <span className="text-success-fg">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
            {canApply && (
              <button
                type="button"
                onClick={onApply}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-brand-solid hover:bg-brand-solid-hover text-white transition-colors cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>应用风格</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

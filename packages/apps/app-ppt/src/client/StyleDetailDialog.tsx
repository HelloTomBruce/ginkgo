"use client";

/**
 * 风格详情弹窗（支持亮/暗预览切换、完整 9 色调色板、动效与配图气质及风格提示词原文）。
 */
import React, { useState } from "react";
import { Check, Copy, Moon, Palette, Sparkles, Sun, X } from "lucide-react";
import { MiniSlideCanvas } from "./StylePreviewCard";
import {
  BASE_STYLE_LABEL,
  COLOR_KEY_LABEL,
  DECOR_LABEL,
  TRANSITION_LABEL,
  type StyleColorSet,
  type StyleItem,
} from "./styleLibrary";

interface StyleDetailDialogProps {
  style_: StyleItem;
  copied: boolean;
  onCopy: () => void;
  onApply?: () => void;
  onClose: () => void;
}

export const StyleDetailDialog: React.FC<StyleDetailDialogProps> = ({
  style_: st,
  copied,
  onCopy,
  onApply,
  onClose,
}) => {
  const [previewScheme, setPreviewScheme] = useState<"light" | "dark">(
    st.forceDark ? "dark" : "light"
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border rounded-xl shadow-xl max-w-lg w-full max-h-[88vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部：标题 + 亮暗切换 + 关闭 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Palette className="w-4 h-4 text-brand-fg shrink-0" />
            <span className="text-sm font-semibold text-foreground truncate">{st.label}</span>
            <span className="text-[10px] font-mono text-foreground-subtle shrink-0">{st.key}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!st.forceDark && (
              <div className="flex items-center bg-surface-sunken rounded-md p-0.5">
                <button
                  type="button"
                  onClick={() => setPreviewScheme("light")}
                  className={`p-1 rounded text-[11px] cursor-pointer ${previewScheme === "light" ? "bg-card text-foreground shadow-2xs" : "text-foreground-subtle"}`}
                  title="亮色效果"
                >
                  <Sun className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewScheme("dark")}
                  className={`p-1 rounded text-[11px] cursor-pointer ${previewScheme === "dark" ? "bg-card text-foreground shadow-2xs" : "text-foreground-subtle"}`}
                  title="暗色效果"
                >
                  <Moon className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭风格详情"
              className="text-foreground-subtle hover:text-foreground cursor-pointer p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 大画布预览 */}
        <div className="mx-4 mt-3 rounded-lg border border-border overflow-hidden">
          <MiniSlideCanvas styleItem={st} scheme={previewScheme} fallbackScale={0.35} />
        </div>

        <div className="px-4 py-3 space-y-3">
          {/* 徽标 */}
          <div className="flex gap-1.5 flex-wrap">
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              场景：{st.category}
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              基底引擎：{BASE_STYLE_LABEL[st.baseStyle] ?? st.baseStyle}
            </span>
            {st.forceDark && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg">
                恒暗
              </span>
            )}
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              页眉装饰：{DECOR_LABEL[st.decor] ?? st.decor}
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              切页动效：{TRANSITION_LABEL[st.motion.transition] ?? st.motion.transition}
            </span>
          </div>

          {/* 风格提示词原文 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <p className="text-[11px] font-medium text-foreground">
                风格提示词（可直接粘贴至输入框）
              </p>
              <button
                type="button"
                onClick={onCopy}
                className="inline-flex items-center gap-1 text-[11px] text-brand-fg hover:underline cursor-pointer"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? "已复制" : "复制提示词"}</span>
              </button>
            </div>
            <pre className="text-[11px] leading-relaxed bg-surface-sunken border border-border rounded-lg p-2.5 text-foreground-subtle whitespace-pre-wrap font-mono select-text">
              {st.promptSnippet}
            </pre>
          </div>

          {/* 动效与配图 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <p className="text-[11px] font-medium text-foreground mb-1">动效性格</p>
              <p className="text-xs text-foreground-subtle leading-relaxed">{st.motion.pacing}</p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-foreground mb-1">配图气质</p>
              <p className="text-xs text-foreground-subtle leading-relaxed">
                {st.imagery.guidance}
              </p>
            </div>
          </div>

          {/* 双调色板 */}
          {(["light", "dark"] as const)
            .filter((scheme) => !st.forceDark || scheme === "dark")
            .map((scheme) => (
              <div key={scheme}>
                <p className="text-[11px] font-medium text-foreground mb-1">
                  {scheme === "light" ? "亮色调色板" : "暗色调色板"}
                </p>
                <div className="grid grid-cols-3 gap-1">
                  {(Object.keys(COLOR_KEY_LABEL) as Array<keyof StyleColorSet>).map((k) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle"
                    >
                      <i
                        className="w-2.5 h-2.5 rounded-sm inline-block border border-border shrink-0"
                        style={{ background: st.palettes[scheme][k] }}
                      />
                      <span className="truncate">
                        {COLOR_KEY_LABEL[k]} {st.palettes[scheme][k]}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            ))}

          {/* 底部动作条 */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={onCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs text-foreground hover:bg-muted transition-colors cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-success-fg" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? "已复制提示词" : "复制提示词"}</span>
            </button>
            {onApply && (
              <button
                type="button"
                onClick={onApply}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-solid hover:bg-brand-solid-hover text-white text-xs font-medium transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>应用此风格到输入框</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

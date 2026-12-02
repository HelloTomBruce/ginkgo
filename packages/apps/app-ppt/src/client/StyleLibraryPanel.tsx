"use client";

/**
 * 风格库视图：卡片网格（一行多个，纯 CSS 迷你幻灯片预览）+ 点击详情弹窗。
 *
 * 数据来自服务端 STYLE_PROFILES 的只读投影（单一事实来源），本组件不修改风格；
 * 详情弹窗用纯 div 实现（与插件组件模式一致，不依赖宿主 Dialog 组件）。
 */
import React, { useState } from "react";
import { Palette, X } from "lucide-react";
import {
  activePalette,
  COLOR_KEY_LABEL,
  DECOR_LABEL,
  TRANSITION_LABEL,
  type StyleColorSet,
  type StyleItem,
} from "./styleLibrary";

interface StyleLibraryPanelProps {
  styles: StyleItem[];
}

export const StyleLibraryPanel: React.FC<StyleLibraryPanelProps> = ({ styles }) => {
  const [detail, setDetail] = useState<StyleItem | null>(null);

  return (
    <>
      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-2 gap-3 auto-rows-min content-start">
          {styles.map((st) => {
            const pal = activePalette(st);
            return (
              <button
                key={st.key}
                type="button"
                onClick={() => setDetail(st)}
                className="rounded-xl border border-border overflow-hidden text-left cursor-pointer hover:ring-2 hover:ring-brand/40 transition-shadow"
                style={{ background: pal.bg }}
              >
                {/* 迷你幻灯片预览（纯 CSS，用该风格调色板绘制） */}
                <div
                  className="h-16 px-3 py-2 flex flex-col justify-center gap-1.5"
                  style={{ background: pal.bg }}
                >
                  <div className="h-0.5 w-8 rounded" style={{ background: pal.gold }} />
                  <div
                    className="h-2 w-2/3 rounded-sm"
                    style={{ background: pal.fg, opacity: 0.9 }}
                  />
                  <div className="flex gap-1 mt-0.5">
                    <span
                      className="h-2.5 flex-1 rounded"
                      style={{ background: pal.brand, opacity: 0.85 }}
                    />
                    <span className="h-2.5 flex-1 rounded" style={{ background: pal.brandSoft }} />
                  </div>
                </div>
                <div
                  className="px-2.5 py-1.5 border-t"
                  style={{ borderColor: pal.border, background: pal.card }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-medium truncate" style={{ color: pal.fg }}>
                      {st.label}
                    </span>
                    <span className="text-[10px] font-mono shrink-0" style={{ color: pal.subtle }}>
                      {st.key}
                    </span>
                  </div>
                  {st.forceDark && (
                    <span className="inline-block text-[10px] px-1 py-0.5 mt-0.5 rounded bg-brand-soft text-brand-fg">
                      恒暗
                    </span>
                  )}
                </div>
              </button>
            );
          })}
          {styles.length === 0 && (
            <div className="text-center py-8 text-xs text-foreground-subtle px-2 col-span-full">
              风格库加载中或暂无可用风格
            </div>
          )}
        </div>
        <div className="text-[11px] text-foreground-faint px-2 pt-2">
          风格库为只读投影：为 deck 挑选风格请在左侧对话说明（agent 会写入 spec.style）；
          风格设计维护将在后续版本开放。
        </div>
      </div>

      {detail && <StyleDetailDialog style_={detail} onClose={() => setDetail(null)} />}
    </>
  );
};

/** 风格详情弹窗（遮罩/按钮均可关闭） */
const StyleDetailDialog: React.FC<{ style_: StyleItem; onClose: () => void }> = ({
  style_: st,
  onClose,
}) => {
  const pal = activePalette(st);
  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border rounded-xl shadow-lg max-w-md w-full max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部：标题 + 关闭 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2 min-w-0">
            <Palette className="w-4 h-4 text-brand-fg shrink-0" />
            <span className="text-sm font-semibold text-foreground truncate">{st.label}</span>
            <span className="text-[10px] font-mono text-foreground-subtle shrink-0">{st.key}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-foreground-subtle hover:text-foreground cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 大预览 */}
        <div className="mx-4 mt-3 rounded-lg border border-border overflow-hidden">
          <div
            className="h-28 px-5 py-3 flex flex-col justify-center gap-2"
            style={{ background: pal.bg }}
          >
            <div className="h-1 w-12 rounded" style={{ background: pal.gold }} />
            <div className="h-3.5 w-2/3 rounded-sm" style={{ background: pal.fg, opacity: 0.9 }} />
            <div
              className="h-2.5 w-1/2 rounded-sm"
              style={{ background: pal.subtle, opacity: 0.6 }}
            />
            <div className="flex gap-1.5 mt-1">
              <span
                className="h-4 flex-1 rounded"
                style={{ background: pal.brand, opacity: 0.85 }}
              />
              <span className="h-4 flex-1 rounded" style={{ background: pal.brandSoft }} />
            </div>
          </div>
        </div>

        <div className="px-4 py-3 space-y-3">
          {/* 徽标 */}
          <div className="flex gap-1 flex-wrap">
            {st.forceDark && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg">
                恒暗
              </span>
            )}
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              切页装饰：{DECOR_LABEL[st.decor] ?? st.decor}
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle">
              切页动效：{TRANSITION_LABEL[st.motion.transition] ?? st.motion.transition}
            </span>
          </div>

          {/* 动效性格 */}
          <div>
            <p className="text-[11px] font-medium text-foreground mb-1">动效性格</p>
            <p className="text-xs text-foreground-subtle leading-relaxed">{st.motion.pacing}</p>
            {st.motion.overrideLayouts.length > 0 && (
              <p className="text-[11px] text-foreground-faint mt-1">
                定制编排布局：{st.motion.overrideLayouts.join(" / ")}（其余布局用经典基线编排）
              </p>
            )}
          </div>

          {/* 配图气质 */}
          <div>
            <p className="text-[11px] font-medium text-foreground mb-1">配图气质</p>
            <p className="text-xs text-foreground-subtle leading-relaxed">{st.imagery.guidance}</p>
            <div className="flex gap-1.5 mt-1.5 flex-wrap">
              {st.imagery.colors.map((c) => (
                <span
                  key={c.key}
                  className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-muted text-foreground-subtle"
                >
                  <i
                    className="w-2.5 h-2.5 rounded-sm inline-block border border-border"
                    style={{ background: c.hex }}
                  />
                  {c.key} {c.hex}
                </span>
              ))}
            </div>
          </div>

          {/* 双调色板 */}
          {(["light", "dark"] as const).map((scheme) => (
            <div key={scheme}>
              <p className="text-[11px] font-medium text-foreground mb-1">
                {scheme === "light" ? "亮色调色板" : "暗色调色板"}
              </p>
              <div className="grid grid-cols-3 gap-1">
                {(Object.keys(COLOR_KEY_LABEL) as Array<keyof StyleColorSet>).map((k) => (
                  <span
                    key={k}
                    className="inline-flex items-center gap-1 text-[10px] px-1 py-0.5 rounded bg-muted text-foreground-subtle"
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

          <p className="text-[11px] text-foreground-faint border-t border-border pt-2">
            为 deck 选用此风格：在左侧对话说明（agent 写入 spec.style）；风格维护后续版本开放。
          </p>
        </div>
      </div>
    </div>
  );
};

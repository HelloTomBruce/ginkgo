"use client";

/**
 * 左侧栏底部「风格模板」弹层入口（sidebarQuickActions 插槽组件）。
 *
 * 与插件组件约束保持一致：纯 div 遮罩模态框，零额外宿主 UI 组件依赖；
 * 数据来自同构 STYLE_PRESETS（无活跃会话时也可立即预览并一键带入输入框）。
 */
import React, { useEffect } from "react";
import { Palette, X } from "lucide-react";
import type { AppQuickActionModalProps } from "@ginkgolab/app-sdk";
import { STYLE_PRESETS } from "./styleLibrary";
import { StyleCatalogView } from "./StyleCatalogView";

export const StyleLibraryModal: React.FC<AppQuickActionModalProps> = ({
  open,
  onClose,
  onSelectPrompt,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="幻灯片风格模板库"
    >
      <div
        className="bg-card border border-border rounded-2xl shadow-2xl max-w-4xl w-full max-h-[86vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-brand-solid flex items-center justify-center text-white shrink-0">
              <Palette className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground truncate">
                幻灯片风格模板库（{STYLE_PRESETS.length} 套）
              </h2>
              <p className="text-[11px] text-foreground-faint truncate">
                挑选预设风格一键带入输入框，或复制提示词按需修改后粘贴使用
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭风格模板库"
            className="p-1.5 rounded-lg text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <StyleCatalogView
          styles={STYLE_PRESETS}
          onSelectPrompt={onSelectPrompt}
          onApplied={onClose}
          columns={3}
        />
      </div>
    </div>
  );
};

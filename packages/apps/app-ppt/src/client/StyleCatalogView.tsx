"use client";

/**
 * 风格模板库目录视图：场景分类筛选 + 关键词检索 + 卡片网格 + 详情弹层。
 * 卡片渲染拆至 StylePreviewCard，详情弹窗拆至 StyleDetailDialog。
 */
import React, { useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { AppQuickActionModalProps } from "@ginkgolab/app-sdk";
import { StyleDetailDialog } from "./StyleDetailDialog";
import { StylePreviewCard } from "./StylePreviewCard";
import {
  STYLE_PRESET_CATEGORIES,
  STYLE_PROMPT_PREFIX,
  type StyleItem,
  type StylePresetCategory,
} from "./styleLibrary";

interface StyleCatalogViewProps {
  styles: StyleItem[];
  /** 注入输入框回调（弹层入口提供；缺省时隐藏「应用风格」按钮） */
  onSelectPrompt?: AppQuickActionModalProps["onSelectPrompt"];
  /** 选中「应用风格」后的收口回调（如关闭弹窗） */
  onApplied?: () => void;
  /** 网格列布局：弹层宽屏 3 列，窄容器 2 列 */
  columns?: 2 | 3;
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 无剪贴板权限或 jsdom 环境回落失败
  }
  return false;
}

export const StyleCatalogView: React.FC<StyleCatalogViewProps> = ({
  styles,
  onSelectPrompt,
  onApplied,
  columns = 2,
}) => {
  const [category, setCategory] = useState<"全部" | StylePresetCategory>("全部");
  const [keyword, setKeyword] = useState("");
  const [detail, setDetail] = useState<StyleItem | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return styles.filter((st) => {
      if (category !== "全部" && st.category !== category) return false;
      if (!kw) return true;
      return (
        st.label.toLowerCase().includes(kw) ||
        st.key.toLowerCase().includes(kw) ||
        st.subtitle.toLowerCase().includes(kw) ||
        st.tags.some((t) => t.toLowerCase().includes(kw))
      );
    });
  }, [styles, category, keyword]);

  const handleCopy = async (st: StyleItem) => {
    await writeClipboard(st.promptSnippet);
    setCopiedKey(st.key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === st.key ? null : prev));
    }, 1800);
  };

  const handleApply = (st: StyleItem) => {
    onSelectPrompt?.(st.promptSnippet, {
      append: true,
      replacePrefix: STYLE_PROMPT_PREFIX,
    });
    onApplied?.();
  };

  const gridColsClass =
    columns === 3
      ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
      : "grid-cols-1 sm:grid-cols-2";

  return (
    <>
      <div className="flex flex-col flex-1 min-h-0">
        {/* 筛选条：场景分类 + 关键词检索 */}
        <div className="px-4 pt-3 pb-2.5 border-b border-border/60 space-y-2 shrink-0 bg-surface-sunken/30">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(["全部", ...STYLE_PRESET_CATEGORIES] as const).map((cat) => {
              const active = category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`px-2.5 py-1 rounded-full text-11 font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-brand-solid text-brand-on-solid shadow-2xs"
                      : "bg-muted text-foreground-subtle hover:text-foreground"
                  }`}
                >
                  {cat}
                </button>
              );
            })}
            <div className="relative ml-auto min-w-[160px] flex-1 sm:flex-initial">
              <Search className="w-3.5 h-3.5 text-foreground-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选风格、色调或场景..."
                aria-label="筛选风格"
                className="w-full h-7 pl-7 pr-2.5 rounded-lg bg-card border border-border text-xs text-foreground placeholder:text-foreground-faint focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>
          </div>
        </div>

        {/* 卡片网格 */}
        <div className="flex-1 overflow-y-auto p-4">
          <div className={`grid ${gridColsClass} gap-3 auto-rows-min content-start`}>
            {filtered.map((st) => (
              <StylePreviewCard
                key={st.key}
                style_={st}
                copied={copiedKey === st.key}
                canApply={Boolean(onSelectPrompt)}
                onPreview={() => setDetail(st)}
                onCopy={() => void handleCopy(st)}
                onApply={() => handleApply(st)}
              />
            ))}
            {filtered.length === 0 && (
              <div className="text-center py-10 text-xs text-foreground-subtle px-2 col-span-full">
                没有匹配的风格模板，试试切换分类或清空筛选词
              </div>
            )}
          </div>

          <div className="text-11 text-foreground-faint px-1 pt-3 leading-relaxed">
            提示：
            {onSelectPrompt
              ? "点击「应用风格」会把精炼风格提示词追加到左侧输入框（保留你已写的主题），也支持在输入框直接粘贴外部风格描述。"
              : "点击「复制」获取风格提示词后，可直接粘贴到左侧对话输入框使用。"}
          </div>
        </div>
      </div>

      {detail && (
        <StyleDetailDialog
          style_={detail}
          copied={copiedKey === detail.key}
          onCopy={() => void handleCopy(detail)}
          onApply={
            onSelectPrompt
              ? () => {
                  handleApply(detail);
                  setDetail(null);
                }
              : undefined
          }
          onClose={() => setDetail(null)}
        />
      )}
    </>
  );
};

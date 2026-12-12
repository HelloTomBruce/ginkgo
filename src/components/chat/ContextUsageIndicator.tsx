"use client";

import React from "react";
import { Hint } from "@ginkgolab/components/ui/hint";
import { useLocale } from "@/i18n";

export interface ContextUsageIndicatorProps {
  promptTokens: number;
  window: number;
  /** 可选：当前会话多轮任务的累计计费 token 消耗 */
  cumulativeTokens?: number;
  /** 可选：累计美元成本 */
  cumulativeCostUsd?: number;
  className?: string;
}

/**
 * 环形上下文用量指示器：
 * - 紧凑展示环形进度条与已使用百分比（物理窗口健康度，防爆仓）
 * - 支持展示当前会话多轮累计实际计费 Token 消耗
 * - 悬停时通过 Hint 弹出展示详细 Token 占用量、总窗口上限与累计花费
 * - 包含无障碍辅助节点，确保语义与测试稳定性
 */
export function ContextUsageIndicator({
  promptTokens,
  window: contextWindow,
  cumulativeTokens,
  cumulativeCostUsd,
  className = "",
}: ContextUsageIndicatorProps) {
  const { t } = useLocale();
  const windowSize = contextWindow > 0 ? contextWindow : 1;
  const ratio = promptTokens / windowSize;
  const clampedRatio = Math.min(1, Math.max(0, ratio));
  const percentage = Math.round(clampedRatio * 100);

  // 环形半径与周长 (r=7, C=2*PI*7 ≈ 43.982)
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - clampedRatio);

  // 状态颜色：>90% 危险红，>70% 警告黄，正常为成功绿
  const colorClass =
    ratio > 0.9
      ? "text-danger-solid"
      : ratio > 0.7
      ? "text-warning-solid"
      : "text-success-solid";

  const promptK = (promptTokens / 1000).toFixed(1);
  const windowK = Math.round(windowSize / 1000);
  const detailText = `${promptK}k / ${windowK}k（${percentage}%）`;

  const cumulativeInfo =
    typeof cumulativeTokens === "number" && cumulativeTokens > 0
      ? t("contextUsage.cumulative", {
          tokens: cumulativeTokens.toLocaleString(),
          cost:
            typeof cumulativeCostUsd === "number"
              ? t("contextUsage.costEstimate", {
                  cost:
                    cumulativeCostUsd < 0.0001 && cumulativeCostUsd > 0
                      ? cumulativeCostUsd.toExponential(2)
                      : cumulativeCostUsd.toFixed(4),
                })
              : "",
        })
      : "";

  const tooltipLabel = t("contextUsage.tooltip", {
    detail: detailText,
    used: promptTokens.toLocaleString(),
    limit: windowSize.toLocaleString(),
    cumulative: cumulativeInfo,
  });

  return (
    <Hint label={tooltipLabel} side="top">
      <div
        tabIndex={0}
        role="status"
        aria-label={t("contextUsage.aria", { detail: detailText })}
        className={`flex items-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium text-foreground-subtle hover:text-foreground hover:bg-surface-raised transition-colors cursor-pointer select-none ${className}`}
      >
        <svg
          className="w-3.5 h-3.5 -rotate-90 shrink-0"
          viewBox="0 0 20 20"
          aria-hidden="true"
        >
          <circle
            cx="10"
            cy="10"
            r={radius}
            stroke="currentColor"
            strokeWidth="2.5"
            fill="none"
            className="text-border"
          />
          <circle
            cx="10"
            cy="10"
            r={radius}
            stroke="currentColor"
            strokeWidth="2.5"
            fill="none"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            className={`transition-all duration-panel ${colorClass}`}
          />
        </svg>
        <span className="font-medium tabular-nums text-foreground-subtle">
          {percentage}%
        </span>

        {/* 累计消耗只进 tooltip 与读屏文本，不再占栏内视觉位（评审 F12：
            同一事实两种度量并存——百分比是「还剩多少」，绝对数属于悬停详情） */}
        {/* 屏幕阅读器与兼容断言文本 */}
        <span className="sr-only">{t("contextUsage.srLabel")}</span>
        <span className="sr-only">{detailText}</span>
        {typeof cumulativeTokens === "number" && cumulativeTokens > 0 && (
          <span className="sr-only">
            {t("contextUsage.srCumulative", { tokens: cumulativeTokens.toLocaleString() })}
          </span>
        )}
      </div>
    </Hint>
  );
}

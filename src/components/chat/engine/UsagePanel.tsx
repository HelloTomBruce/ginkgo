"use client";

/**
 * 引擎设置 · 24h 用量面板（B3-1，详设 docs/track-b-plan.md §3.1）：
 * 消费 `/api/usage`（WS-11 死接口激活）——harness 成本台账的租户 24h 窗口聚合。
 * 打开设置时取一次（无轮询）；未启用台账（enabled:false）显示启用指引。
 */
import { useEffect, useState } from "react";
import { useLocale } from "@/i18n";

interface UsageResponse {
  enabled: boolean;
  tenant?: string;
  windowMs?: number;
  tokens?: number;
  costUsd?: number;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function UsagePanel() {
  const { t } = useLocale();
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/usage", { signal: controller.signal })
      .then((r) => {
        // R8：非 2xx 显式失败——500 错误体若被当 JSON 解析会落进
        // enabled:false 分支渲染成「未启用」指引，排障最具误导性
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: UsageResponse) => {
        if (!controller.signal.aborted) setUsage(data);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted && !(err instanceof DOMException && err.name === "AbortError")) {
          setFailed(true);
        }
      });
    return () => controller.abort();
  }, []);

  return (
    <div className="rounded-xl border border-border p-3 text-xs space-y-1.5" data-testid="usage-panel">
      <div className="font-medium text-foreground">
        {t("settings.usage.title")}
      </div>
      {failed ? (
        <div className="text-foreground-subtle">{t("settings.usage.failed")}</div>
      ) : usage === null ? (
        <div className="text-foreground-subtle">{t("common.loading")}</div>
      ) : !usage.enabled ? (
        <div className="text-foreground-subtle leading-relaxed">
          {t("settings.usage.disabled")}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-muted px-2.5 py-2">
            <div className="text-2xs text-foreground-subtle">
              {t("settings.usage.tokens")}
            </div>
            <div className="text-sm font-semibold tabular-nums">
              {formatTokens(usage.tokens ?? 0)}
            </div>
          </div>
          <div className="rounded-lg bg-muted px-2.5 py-2">
            <div className="text-2xs text-foreground-subtle">
              {t("settings.usage.cost")}
            </div>
            <div className="text-sm font-semibold tabular-nums">
              {formatCost(usage.costUsd ?? 0)}
            </div>
          </div>
          <div className="col-span-2 text-2xs text-foreground-subtle">
            {t("settings.usage.window")}
          </div>
        </div>
      )}
    </div>
  );
}

/** Nit：≥$1 两位小数，<$1 保留 4 位精度（$12.5000 的显示噪音） */
function formatCost(usd: number): string {
  return usd >= 1 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
}

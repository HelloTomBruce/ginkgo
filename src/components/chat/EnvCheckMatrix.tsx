"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { EnvCheckItem, EnvCheckReport } from "@ginkgolab/app-sdk";
import { t, useLocale } from "@/i18n";

/**
 * 安装期环境校验矩阵（**领域中立**，宿主壳组件）。
 *
 * 只消费应用声明并经底座执行产出的通用 `EnvCheckReport` 数据渲染——
 * 绿 ready / 黄 degraded / 红 missing+required，文案与修复指引全部来自
 * `EnvCheckItem` 本身，宿主不含任何应用语义（语义声明化红线）。
 * 安装（409 权限清单旁 / 成功结果）与升级重校验流程均可复用。
 *
 * 非阻断原则：`missing_deps` 仅红色强提示 + 修复指引，决策权（仍然安装）
 * 归用户——阻断与否不由本组件决定。
 */

const ITEM_META: Record<
  EnvCheckItem["status"],
  { icon: typeof CheckCircle2; cls: string }
> = {
  ready: { icon: CheckCircle2, cls: "text-success-fg" },
  degraded: { icon: Info, cls: "text-warning-fg" },
  missing: { icon: AlertTriangle, cls: "text-danger-fg" },
};

// 模块级函数直接 import t（读模块单例）；组件经 useLocale 订阅保证切语言重渲染
function statusLabel(item: EnvCheckItem): string {
  if (item.status === "ready") return t("settings.env.status.ready");
  if (item.status === "degraded") return t("settings.env.status.degraded");
  return item.required
    ? t("settings.env.status.missingRequired")
    : t("settings.env.status.missingOptional");
}

export function EnvCheckMatrix({ report }: { report: EnvCheckReport }) {
  const { t } = useLocale();
  const hasBlockers = report.status === "missing_deps";
  const hasDegraded = report.items.some((i) => i.status === "degraded" || i.status === "missing");

  return (
    <div
      className={
        "p-3.5 rounded-xl border text-xs space-y-2.5 shrink-0 " +
        (hasBlockers
          ? "border-danger-border bg-danger-soft/30"
          : hasDegraded
            ? "border-warning-border bg-warning-soft/30"
            : "border-success-border bg-success-soft/30")
      }
      data-testid="env-check-matrix"
      data-env-status={report.status}
    >
      <div
        className={
          "flex items-center gap-1.5 font-semibold " +
          (hasBlockers ? "text-danger-fg" : hasDegraded ? "text-warning-fg" : "text-success-fg")
        }
      >
        {hasBlockers ? (
          <AlertTriangle className="w-4 h-4 shrink-0" />
        ) : (
          <CheckCircle2 className="w-4 h-4 shrink-0" />
        )}
        <span>
          {hasBlockers
            ? t("settings.env.banner.missing")
            : hasDegraded
              ? t("settings.env.banner.degraded")
              : t("settings.env.banner.ready")}
        </span>
        {report.meta?.durationMs != null && (
          <span className="ml-auto font-normal text-foreground-faint">
            {report.meta.durationMs}ms
          </span>
        )}
      </div>
      <ul className="space-y-1 pl-1">
        {report.items.map((item) => {
          const meta = ITEM_META[item.status];
          const Icon = meta.icon;
          return (
            <li
              key={item.id}
              className="flex items-start gap-1.5 text-foreground-subtle"
              data-env-item={item.id}
            >
              <Icon className={"w-3.5 h-3.5 mt-0.5 shrink-0 " + meta.cls} />
              <span>
                <span className="text-foreground font-medium">{item.title}</span>
                <span className={"ml-1.5 " + meta.cls}>{statusLabel(item)}</span>
                {item.detail && (
                  <span className="ml-1.5 text-foreground-faint">{item.detail}</span>
                )}
                {item.status !== "ready" && item.remediationGuide && (
                  <span className="block pl-0.5 text-11 text-foreground-faint">
                    {t("settings.env.remediation", { guide: item.remediationGuide })}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

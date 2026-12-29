"use client";

import React, { useState } from "react";
import {
  ShieldCheck,
  DollarSign,
  Activity,
  FileJson,
  Download,
  Upload,
  RotateCcw,
  CheckCircle2,
  Copy,
  Key,
} from "lucide-react";
import { useHarnessSettings } from "@/hooks/useHarnessSettings";
import { Slider } from "@ginkgolab/components/ui/slider";
import { toast } from "@ginkgolab/components/ui/toast";
import { Switch } from "@ginkgolab/components/ui/switch";
import { AlertDialog } from "@ginkgolab/components/ui/alert-dialog";
import { useLocale } from "@/i18n";

export interface GovernanceSettingsProps {
  accessToken?: string;
  onAccessTokenChange?: (v: string) => void;
}

export function GovernanceSettings({
  accessToken = "",
  onAccessTokenChange,
}: GovernanceSettingsProps = {}) {
  const {
    settings,
    updateGovernance,
    resetToDefaults,
    exportConfigJson,
    importConfigJson,
  } = useHarnessSettings();
  const { t } = useLocale();
  const { governance } = settings;

  const [importJsonText, setImportJsonText] = useState("");
  const [showImport, setShowImport] = useState(false);

  const handleExport = () => {
    try {
      const jsonStr = exportConfigJson();
      const blob = new Blob([jsonStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ginkgo-harness-config-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(t("settings.governance.toastExported"));
    } catch {
      toast.error(t("settings.governance.exportFailed"));
    }
  };

  const handleCopyJson = async () => {
    try {
      const jsonStr = exportConfigJson();
      await navigator.clipboard.writeText(jsonStr);
      toast.success(t("settings.governance.toastCopied"));
    } catch {
      toast.error(t("settings.governance.copyFailed"));
    }
  };

  const handleImport = () => {
    if (!importJsonText.trim()) {
      toast.error(t("settings.governance.importEmpty"));
      return;
    }
    const res = importConfigJson(importJsonText);
    if (res.success) {
      toast.success(t("settings.governance.toastImported"));
      setShowImport(false);
      setImportJsonText("");
    } else {
      toast.error(t("settings.governance.importFailed", { error: res.error ?? t("settings.mcp.unknownError") }));
    }
  };

  /** 重置确认弹窗受控态（替代浏览器原生 confirm） */
  const [resetOpen, setResetOpen] = React.useState(false);
  /** 重置在途：确认钮禁用 + aria-busy */
  const [resetting, setResetting] = React.useState(false);

  const handleReset = () => {
    setResetOpen(true);
  };

  const confirmReset = async () => {
    setResetting(true);
    try {
      await resetToDefaults();
      setResetOpen(false);
      toast.success(t("settings.governance.toastReset"));
    } catch (err) {
      // 当前 resetToDefaults 同步且自吞 localStorage 异常，此分支为未来
      // 异步化兜底（与 McpSettings confirmDelete 的错误路径一致）
      toast.error(err instanceof Error ? err.message : t("settings.mcp.unknownError"));
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 头部说明 */}
      <div>
        <h3 className="font-semibold text-foreground flex items-center gap-1.5 text-sm">
          <ShieldCheck className="w-4 h-4 text-success-fg" />
          <span>{t("settings.governance.title")}</span>
        </h3>
        <p className="text-11 text-foreground-subtle mt-0.5">
          {t("settings.governance.subtitle")}
        </p>
      </div>

      {/* 模块 1：FinOps 财务预算与熔断 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <DollarSign className="w-4 h-4 text-warning-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.governance.finopsTitle")}</h4>
          </div>
          <span className="text-2xs text-foreground-faint font-mono">
            {t("settings.governance.finopsSummary", {
              budget: governance.dailyBudgetUsd,
              tokens: Math.round(governance.tokenLimit / 1_000_000),
            })}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-muted-foreground mb-1 font-medium">
              {t("settings.governance.budgetLabel")}
            </label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-foreground-faint font-mono">$</span>
              <input
                type="number"
                min="1"
                max="10000"
                step="5"
                value={governance.dailyBudgetUsd}
                onChange={(e) =>
                  updateGovernance({ dailyBudgetUsd: Number(e.target.value) || 50 })
                }
                className="w-full pl-7 pr-3 py-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
              />
            </div>
            <p className="text-2xs text-foreground-faint mt-1">
              {t("settings.governance.budgetHint")}
            </p>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">
              {t("settings.governance.tokenLimitLabel")}
            </label>
            <input
              type="number"
              min="100000"
              max="100000000"
              step="500000"
              value={governance.tokenLimit}
              onChange={(e) =>
                updateGovernance({ tokenLimit: Number(e.target.value) || 10_000_000 })
              }
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
            <p className="text-2xs text-foreground-faint mt-1">
              {t("settings.governance.tokenLimitHint", {
                count: Math.round(governance.tokenLimit / 1_000_000),
              })}
            </p>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-surface-sunken border border-border-subtle flex items-start gap-2 text-11 text-foreground-subtle">
          <CheckCircle2 className="w-4 h-4 text-success-fg flex-shrink-0 mt-0.5" />
          <span>
            {t("settings.governance.pricingNote")}
          </span>
        </div>
      </div>

      {/* 模块 2：OpenTelemetry 遥测与链路追踪 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-brand-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.governance.otelTitle")}</h4>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-2xs font-medium ${
              governance.telemetryEnabled
                ? "bg-brand-soft text-brand-fg"
                : "bg-muted text-muted-foreground"
            }`}
          >
            {governance.telemetryEnabled ? t("settings.governance.otelOn") : t("settings.governance.otelOff")}
          </span>
        </div>

        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">{t("settings.governance.tracingLabel")}</div>
              <p className="text-11 text-foreground-subtle mt-0.5">
                {t("settings.governance.tracingDesc")}
              </p>
            </div>
            <Switch
              checked={governance.telemetryEnabled}
              onChange={(v) => updateGovernance({ telemetryEnabled: v })}
              ariaLabel={t("settings.governance.tracingLabel")}
              className="flex-shrink-0"
            />
          </div>

          {governance.telemetryEnabled && (
            <div className="space-y-3 pt-2 border-t border-border-subtle">
              <div>
                <label className="block text-muted-foreground mb-1 font-medium flex items-center justify-between">
                  <span>{t("settings.governance.sampleRateLabel")}</span>
                  <span className="font-mono text-foreground-faint">
                    {governance.telemetrySampleRate}%
                  </span>
                </label>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={[governance.telemetrySampleRate]}
                  onValueChange={([v]) => updateGovernance({ telemetrySampleRate: v })}
                  className="w-full"
                />
              </div>

              <div>
                <label className="block text-muted-foreground mb-1 font-medium">
                  {t("settings.governance.otelEndpointLabel")}
                </label>
                <input
                  type="text"
                  value={governance.otelEndpoint}
                  onChange={(e) => updateGovernance({ otelEndpoint: e.target.value })}
                  placeholder={t("settings.governance.otelEndpointPlaceholder")}
                  className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 模块 3：服务端访问鉴权 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <Key className="w-4 h-4 text-warning-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.governance.gatewayTitle")}</h4>
          </div>
          <span className="font-mono text-2xs text-foreground-faint">
            {accessToken ? t("settings.governance.tokenConfigured") : t("settings.governance.tokenNotConfigured")}
          </span>
        </div>

        <div>
          <label
            htmlFor="settings-access-token"
            className="block text-muted-foreground mb-1 font-medium"
          >
            {t("settings.governance.accessTokenLabel")}
          </label>
          <input
            id="settings-access-token"
            type="password"
            value={accessToken}
            onChange={(e) => onAccessTokenChange?.(e.target.value)}
            placeholder={t("settings.governance.accessTokenPlaceholder")}
            className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
          />
          <p className="text-2xs text-foreground-faint mt-1">
            {t("settings.governance.accessTokenHint")}
          </p>
        </div>
      </div>

      {/* 模块 4：配置管理与基线重置 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-brand-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.governance.configOpsTitle")}</h4>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle font-medium cursor-pointer transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-brand-fg" />
            <span>{t("settings.governance.exportJson")}</span>
          </button>
          <button
            type="button"
            onClick={handleCopyJson}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle font-medium cursor-pointer transition-colors"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{t("settings.governance.copyJson")}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowImport(!showImport)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle font-medium cursor-pointer transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{t("settings.governance.importJson")}</span>
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card hover:bg-danger-soft text-danger-fg font-medium cursor-pointer transition-colors ml-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t("settings.governance.resetBaseline")}</span>
          </button>
        </div>

        {showImport && (
          <div className="p-3 rounded-xl bg-surface-sunken border border-border-subtle space-y-2 mt-2">
            <label className="block text-11 font-medium text-foreground">
              {t("settings.governance.importLabel")}
            </label>
            <textarea
              rows={4}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder={t("settings.governance.importPlaceholder")}
              className="w-full p-2 rounded-lg border border-border bg-card font-mono text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="px-3 py-1 rounded-lg border border-border text-foreground-subtle hover:bg-muted text-xs cursor-pointer"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={handleImport}
                className="px-3 py-1 rounded-lg bg-brand-solid text-brand-on-solid hover:bg-brand-solid-hover text-xs font-medium cursor-pointer"
              >
                {t("settings.governance.importConfirm")}
              </button>
            </div>
          </div>
        )}
      </div>
      <AlertDialog
        open={resetOpen}
        onOpenChange={(v) => !v && !resetting && setResetOpen(v)}
        tone="danger"
        title={t("settings.governance.resetBaseline")}
        description={t("settings.governance.resetConfirm")}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        busy={resetting}
        onConfirm={confirmReset}
      />
    </div>
  );
}

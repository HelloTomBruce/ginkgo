"use client";

import React from "react";
import {
  Zap,
  ShieldCheck,
  Clock,
  Sparkles,
} from "lucide-react";
import { useHarnessSettings } from "@/hooks/useHarnessSettings";
import { useLocale } from "@/i18n";

export interface EngineSettingsProps {
  maxSteps?: string;
  onMaxStepsChange?: (v: string) => void;
  fallbackModels?: string;
  onFallbackModelsChange?: (v: string) => void;
}

export function EngineSettings({
  maxSteps = "",
  onMaxStepsChange,
  fallbackModels = "",
  onFallbackModelsChange,
}: EngineSettingsProps) {
  const { settings, updateEngine } = useHarnessSettings();
  const { t } = useLocale();
  const { engine } = settings;

  const handleApplyPreset = (preset: "standard" | "resilient" | "fast") => {
    if (preset === "standard") {
      updateEngine({
        timeoutSeconds: 30,
        maxRetries: 3,
        backoffFactor: 2.0,
        autoHealing: true,
        autoHealingAttempts: 2,
      });
      onMaxStepsChange?.("25");
    } else if (preset === "resilient") {
      updateEngine({
        timeoutSeconds: 60,
        maxRetries: 5,
        backoffFactor: 2.0,
        autoHealing: true,
        autoHealingAttempts: 3,
      });
      onMaxStepsChange?.("35");
    } else if (preset === "fast") {
      updateEngine({
        timeoutSeconds: 15,
        maxRetries: 1,
        backoffFactor: 1.5,
        autoHealing: false,
        autoHealingAttempts: 1,
      });
      onMaxStepsChange?.("15");
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 头部说明与推荐预设 */}
      <div>
        <h3 className="font-semibold text-foreground flex items-center gap-1.5 text-sm">
          <Zap className="w-4 h-4 text-brand-fg" />
          <span>{t("settings.engine.title")}</span>
        </h3>
        <p className="text-11 text-foreground-subtle mt-0.5">
          {t("settings.engine.subtitle")}
        </p>
      </div>

      {/* 快速预设 */}
      <div className="p-3 rounded-xl bg-surface-sunken border border-border-subtle flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-warning-fg" />
          <span className="font-medium text-foreground">{t("settings.engine.presetLabel")}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleApplyPreset("standard")}
            className="px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle cursor-pointer transition-colors"
          >
            {t("settings.engine.presetStandard")}
          </button>
          <button
            type="button"
            onClick={() => handleApplyPreset("resilient")}
            className="px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle cursor-pointer transition-colors"
          >
            {t("settings.engine.presetResilient")}
          </button>
          <button
            type="button"
            onClick={() => handleApplyPreset("fast")}
            className="px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-foreground-subtle cursor-pointer transition-colors"
          >
            {t("settings.engine.presetFast")}
          </button>
        </div>
      </div>

      {/* 模块 1：执行与韧性 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-brand-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.engine.resilienceTitle")}</h4>
          </div>
          <span className="text-2xs text-foreground-faint font-mono">
            {t("settings.engine.summary", {
              timeout: engine.timeoutSeconds,
              retries: engine.maxRetries,
            })}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-muted-foreground mb-1 font-medium">
              {t("settings.engine.timeoutLabel")}
            </label>
            <input
              type="number"
              min="5"
              max="300"
              value={engine.timeoutSeconds}
              onChange={(e) =>
                updateEngine({ timeoutSeconds: Number(e.target.value) || 30 })
              }
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
            <p className="text-2xs text-foreground-faint mt-1">
              {t("settings.engine.timeoutHint")}
            </p>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">
              {t("settings.engine.retriesLabel")}
            </label>
            <input
              type="number"
              min="0"
              max="5"
              value={engine.maxRetries}
              onChange={(e) =>
                updateEngine({ maxRetries: Number(e.target.value) || 0 })
              }
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
            <p className="text-2xs text-foreground-faint mt-1">
              {t("settings.engine.retriesHint")}
            </p>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">
              {t("settings.engine.backoffLabel")}
            </label>
            <input
              type="number"
              min="1.0"
              max="5.0"
              step="0.5"
              value={engine.backoffFactor}
              onChange={(e) =>
                updateEngine({ backoffFactor: Number(e.target.value) || 2.0 })
              }
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
            <p className="text-2xs text-foreground-faint mt-1">
              {t("settings.engine.backoffHint")}
            </p>
          </div>
        </div>

        {/* 最大步数与降级模型配置同步 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border-subtle">
          <div>
            <label
              htmlFor="engine-max-steps"
              className="block text-muted-foreground mb-1 font-medium flex items-center justify-between"
            >
              <span>{t("settings.engine.maxStepsLabel")}</span>
              <span className="font-mono text-foreground-faint">
                {maxSteps && Number(maxSteps) > 0
                  ? t("settings.engine.maxStepsValue", { count: maxSteps })
                  : t("settings.engine.maxStepsDefault")}
              </span>
            </label>
            <input
              id="engine-max-steps"
              type="number"
              min="1"
              max="150"
              value={maxSteps}
              onChange={(e) => onMaxStepsChange?.(e.target.value)}
              placeholder={t("settings.engine.maxStepsPlaceholder")}
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="engine-fallback-models"
              className="block text-muted-foreground mb-1 font-medium flex items-center justify-between"
            >
              <span>{t("settings.engine.fallbackLabel")}</span>
              <span className="font-mono text-foreground-faint text-2xs">
                {fallbackModels.trim()
                  ? t("settings.engine.fallbackCount", {
                      count: fallbackModels.split(/[,，\s]+/).filter(Boolean).length,
                    })
                  : t("settings.engine.fallbackEmpty")}
              </span>
            </label>
            <input
              id="engine-fallback-models"
              type="text"
              value={fallbackModels}
              onChange={(e) => onFallbackModelsChange?.(e.target.value)}
              placeholder={t("settings.engine.fallbackPlaceholder")}
              className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
          </div>
        </div>
      </div>

      {/* 模块 2：智能护栏与自愈 */}
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between border-b border-border-subtle pb-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-success-fg" />
            <h4 className="font-semibold text-foreground">{t("settings.engine.guardrailsTitle")}</h4>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-2xs font-medium ${
              engine.autoHealing
                ? "bg-success-soft text-success-fg"
                : "bg-muted text-muted-foreground"
            }`}
          >
            {engine.autoHealing ? t("settings.engine.healingOn") : t("settings.engine.healingOff")}
          </span>
        </div>

        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-medium text-foreground">
                {t("settings.engine.healingLabel")}
              </div>
              <p className="text-11 text-foreground-subtle mt-0.5">
                {t("settings.engine.healingDesc")}
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer flex-shrink-0">
              <input
                type="checkbox"
                checked={engine.autoHealing}
                onChange={(e) => updateEngine({ autoHealing: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-9 h-5 bg-surface-raised peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-border after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-solid"></div>
            </label>
          </div>

          {engine.autoHealing && (
            <div className="pt-2 border-t border-border-subtle flex items-center justify-between">
              <span className="text-muted-foreground font-medium">{t("settings.engine.healingAttempts")}</span>
              <div className="flex items-center gap-2">
                {[1, 2, 3].map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => updateEngine({ autoHealingAttempts: num })}
                    className={`px-3 py-1 rounded-lg border text-xs cursor-pointer font-medium transition-all ${
                      engine.autoHealingAttempts === num
                        ? "border-brand-border bg-brand-soft text-brand-fg"
                        : "border-border bg-card text-foreground-subtle hover:bg-muted"
                    }`}
                  >
                    {t("settings.engine.healingAttemptOption", { count: num })}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

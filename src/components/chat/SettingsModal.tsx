"use client";

import React, { useState } from "react";
import {
  X,
  Sliders,
  Key,
  Globe,
  Bot,
  Database,
  ChevronDown,
  Plus,
  RefreshCw,
  Puzzle,
  Zap,
  ShieldCheck,
  Sparkles,
  Settings2,
  Eye,
  EyeOff,
  Check,
  Image as ImageIcon,
  icons,
  Boxes,
  ExternalLink,
} from "lucide-react";
import type { AppSettingsSectionSpec } from "@ginkgolab/app-sdk";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@ginkgolab/components/ui/select-radix";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@ginkgolab/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ginkgolab/components/ui/tabs-radix";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ginkgolab/components/ui/collapsible";
import { Slider } from "@ginkgolab/components/ui/slider";
import { RadioGroup, RadioGroupItem } from "@ginkgolab/components/ui/radio-group";
import { DatasourceSettings } from "./datasources/DatasourceSettings";
import { ProviderHeadersEditor } from "./ProviderHeadersEditor";
import { McpSettings } from "./mcp/McpSettings";
import { EngineSettings } from "./engine/EngineSettings";
import { GovernanceSettings } from "./governance/GovernanceSettings";
import { authedFetch } from "@/lib/auth";
import { DEFAULT_APP_ID } from "@/lib/apps/registry";
import {
  CUSTOM_PROVIDER_ID,
  LLM_PROVIDER_PRESETS,
  type ConfiguredProvider,
  type LlmProtocol,
  type ModelDefinition,
  type ModelConfig,
  type ProviderHeader,
  type ReasoningEffort,
  isReasoningModel,
  isVisionModel,
  findPreset,
  getModelId,
  normalizeModel,
  dedupeModels,
} from "@/lib/llmProviders";
import { useProviderCatalog } from "@/hooks/useProviderCatalog";
import {
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  getOutputLocale,
  setOutputLocale,
  useLocale,
  type LocaleCode,
  type MessageKey,
} from "@/i18n";

export interface SettingsModalProps {
  /** Provider 预设 id（llmProviders.ts），custom = 自由输入；缺省视为 custom */
  providerId?: string;
  apiKey: string;
  baseURL: string;
  model: string;
  accessToken: string;
  temperature: string;
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange?: (v: ReasoningEffort) => void;
  /** 最大输出 tokens（1024–65536），留空走服务端默认；Anthropic 端点必填 max_tokens */
  maxTokens: string;
  /** 最大步数上限（1–100），留空走服务端默认 25 步（双重终态防死循环熔断） */
  maxSteps?: string;
  /** 上下文窗口容量（8192–2000000），留空根据模型自动推断 */
  contextWindow?: string;
  /** 备选降级模型列表（逗号分隔），主模型不可用时自动按序回退 */
  fallbackModels?: string;
  /** 接口协议：openai 兼容（/chat/completions）或 anthropic（/v1/messages，如 Kimi Coding） */
  protocol: "openai" | "anthropic";
  onProviderChange: (v: string) => void;
  onApiKeyChange: (v: string) => void;
  onBaseURLChange: (v: string) => void;
  onModelChange: (v: string) => void;
  onAccessTokenChange: (v: string) => void;
  onTemperatureChange: (v: string) => void;
  onMaxTokensChange: (v: string) => void;
  onMaxStepsChange?: (v: string) => void;
  onContextWindowChange?: (v: string) => void;
  onFallbackModelsChange?: (v: string) => void;
  onProtocolChange: (v: "openai" | "anthropic") => void;
  onSave: () => void;
  onClose: () => void;

  // 多 Provider 增强支持
  providers?: ConfiguredProvider[];
  activeProviderId?: string;
  activeModel?: string;
  onSaveProvider?: (provider: ConfiguredProvider) => void;
  onDeleteProvider?: (id: string) => void;
  onOpenAppStore?: () => void;
  onSwitchActiveModel?: (providerId: string, model: string) => void;

  /** 当前应用 ID（应用分区 Props 注入） */
  appId?: string;
  /** 当前应用是否声明数据源能力（`requiresDataTools`，语义声明化：读应用数据，宿主不判断） */
  currentAppHasDataTools?: boolean;
  /** 当前应用名（用于数据源 Tab 的作用域提示） */
  currentAppName?: string;
  /** 当前应用声明的设置分区（client.settingsSections）；空 = 仅平台 tab */
  appSections?: AppSettingsSectionSpec[];
}

type SettingsTab = "model" | "datasources" | "mcp" | "apps" | "engine" | "governance";

/**
 * 平台设置 tab。`labelKey` 指向词条表（`src/i18n/zh-CN.ts`）而非字面量——
 * 新增 tab 只加词条，不在这里写文案。
 */
const SETTINGS_TABS: {
  id: SettingsTab;
  labelKey: MessageKey;
  Icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "model", labelKey: "settings.tab.model", Icon: Bot },
  { id: "datasources", labelKey: "settings.tab.datasources", Icon: Database },
  { id: "mcp", labelKey: "settings.tab.mcp", Icon: Puzzle },
  { id: "apps", labelKey: "settings.tab.apps", Icon: Boxes },
  { id: "engine", labelKey: "settings.tab.engine", Icon: Zap },
  { id: "governance", labelKey: "settings.tab.governance", Icon: ShieldCheck },
];

/**
 * 设置中心应用分区 tab（client.settingsSections 声明）：id 加 app: 命名空间
 * 与平台 tab 隔离；icon 为 Lucide 图标名，宿主按名解析（未识别回落 Settings2）。
 */
function appSectionTabs(
  sections: AppSettingsSectionSpec[]
): { id: string; label: string; Icon: React.ComponentType<{ className?: string }>; section: AppSettingsSectionSpec }[] {
  return sections.map((section) => {
    const named =
      typeof section.icon === "string"
        ? (icons as Record<string, React.ComponentType<{ className?: string }>>)[
            section.icon
          ]
        : undefined;
    return {
      id: `app:${section.key}`,
      label: section.label,
      Icon: named ?? Settings2,
      section,
    };
  });
}

/** 协议 + Base URL 字段 */
function EndpointFields({
  protocol,
  baseURL,
  onProtocolChange,
  onBaseURLChange,
}: {
  protocol: "openai" | "anthropic";
  baseURL: string;
  onProtocolChange: (v: "openai" | "anthropic") => void;
  onBaseURLChange: (v: string) => void;
}) {
  const { t } = useLocale();
  return (
    <>
      <fieldset>
        <legend className="block text-muted-foreground mb-1 font-medium flex items-center gap-1">
          <Sliders className="w-3.5 h-3.5" />
          <span>{t("settings.protocol.label")}</span>
        </legend>
        <RadioGroup
          value={protocol}
          onValueChange={(v) => onProtocolChange(v as "openai" | "anthropic")}
          className="flex gap-4"
          aria-label={t("settings.protocol.label")}
        >
          <label className="flex items-center gap-1.5 cursor-pointer text-xs">
            <RadioGroupItem value="openai" />
            <span>{t("settings.protocol.openaiCompat")}</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer text-xs">
            <RadioGroupItem value="anthropic" />
            <span>Anthropic</span>
          </label>
        </RadioGroup>
      </fieldset>

      <div>
        <label
          htmlFor="settings-base-url"
          className="block text-muted-foreground mb-1 font-medium flex items-center gap-1"
        >
          <Globe className="w-3.5 h-3.5" />
          <span>Base URL</span>
        </label>
        <input
          id="settings-base-url"
          type="text"
          value={baseURL}
          onChange={(e) => onBaseURLChange(e.target.value)}
          placeholder={
            protocol === "anthropic"
              ? "https://api.kimi.com/coding"
              : "https://api.openai.com/v1"
          }
          className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono"
        />
      </div>
    </>
  );
}

/** 连通性测试按钮组件（复用轻量 probe 接口，提供实时反馈与延迟） */
function TestConnectionButton({
  baseURL,
  apiKey,
  protocol,
  model,
  className = "",
}: {
  baseURL: string;
  apiKey: string;
  protocol: "openai" | "anthropic";
  model?: string;
  className?: string;
}) {
  const { t } = useLocale();
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    message?: string;
    error?: string;
  } | null>(null);

  const handleProbe = async () => {
    if (!baseURL || !baseURL.trim()) {
      setProbeResult({ ok: false, error: t("settings.probe.missingUrl") });
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const res = await fetch("/api/models/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseURL: baseURL.trim(),
          apiKey: apiKey ? apiKey.trim() : "",
          protocol,
          model: model || undefined,
        }),
      });
      const data = await res.json();
      setProbeResult(data);
    } catch {
      setProbeResult({ ok: false, error: t("settings.probe.networkError") });
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className={`inline-flex items-center gap-2 flex-wrap ${className}`}>
      <button
        type="button"
        onClick={handleProbe}
        disabled={probing}
        className="px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium text-foreground-subtle hover:text-foreground flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
      >
        <Zap className={`w-3.5 h-3.5 ${probing ? "animate-spin text-warning-fg" : "text-brand-fg"}`} />
        <span>{probing ? t("settings.probe.probing") : t("settings.probe.test")}</span>
      </button>

      {probeResult && (
        <span
          className={`text-11 px-2 py-0.5 rounded-md flex items-center gap-1 font-mono ${
            probeResult.ok
              ? "bg-success-soft text-success-fg border border-success-border"
              : "bg-danger-soft text-danger-fg border border-danger-border"
          }`}
        >
          {probeResult.ok ? (
            <>
              <Check className="w-3 h-3 text-success-fg shrink-0" />
              <span>{probeResult.message || t("settings.probe.success", { latencyMs: probeResult.latencyMs ?? 0 })}</span>
            </>
          ) : (
            <>
              <X className="w-3 h-3 text-danger-fg shrink-0" />
              <span className="truncate max-w-xs">{probeResult.error || t("settings.probe.failed")}</span>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/** 动态模型目录管理器（支持模型绑定的上下文窗口容量与最大输出 Tokens） */
function ModelCatalogEditor({
  models,
  onModelsChange,
  baseURL,
  apiKey,
  protocol,
  presetId,
}: {
  models: ModelDefinition[];
  onModelsChange: (models: ModelDefinition[]) => void;
  baseURL: string;
  apiKey: string;
  protocol: "openai" | "anthropic";
  presetId?: string;
}) {
  const { t } = useLocale();
  // 添加模型时的候选建议：当前 Provider 预设自带的模型清单（与单 Provider 表单的
  // datalist 交互一致）。自定义/未知预设无建议，可手动输入或先用「获取可用模型」拉取
  const presetModelCandidates = (presetId ? findPreset(presetId)?.models : undefined) ?? [];
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [modelInputId, setModelInputId] = useState("");
  const [modelInputCtx, setModelInputCtx] = useState("");
  const [modelInputMaxTokens, setModelInputMaxTokens] = useState("");
  const [modelInputSupportsReasoning, setModelInputSupportsReasoning] = useState(false);
  const [modelInputSupportsVision, setModelInputSupportsVision] = useState(false);
  const [modelInputEnabled, setModelInputEnabled] = useState(true);

  const [fetching, setFetching] = useState(false);
  const [fetchNotice, setFetchNotice] = useState<string | null>(null);

  const handleStartAdd = () => {
    setIsAdding(true);
    setEditingIndex(null);
    setModelInputId("");
    setModelInputCtx("");
    setModelInputMaxTokens("");
    setModelInputSupportsReasoning(false);
    setModelInputSupportsVision(false);
    setModelInputEnabled(true);
  };

  const handleStartEdit = (index: number) => {
    const item = normalizeModel(models[index]);
    setIsAdding(false);
    setEditingIndex(index);
    setModelInputId(item.id);
    setModelInputCtx(item.contextWindow || "");
    setModelInputMaxTokens(item.maxTokens || "");
    setModelInputSupportsReasoning(
      typeof item.supportsReasoning === "boolean"
        ? item.supportsReasoning
        : isReasoningModel(item.id)
    );
    setModelInputSupportsVision(
      typeof item.supportsVision === "boolean" ? item.supportsVision : isVisionModel(item.id)
    );
    setModelInputEnabled(item.enabled !== false);
  };

  const handleCancelEdit = () => {
    setIsAdding(false);
    setEditingIndex(null);
    setModelInputId("");
    setModelInputCtx("");
    setModelInputMaxTokens("");
    setModelInputSupportsReasoning(false);
    setModelInputSupportsVision(false);
    setModelInputEnabled(true);
  };

  const handleSaveModelItem = () => {
    const trimmedId = modelInputId.trim();
    if (!trimmedId) return;

    const newConfig: ModelConfig = {
      id: trimmedId,
      ...(modelInputCtx.trim() ? { contextWindow: modelInputCtx.trim() } : {}),
      ...(modelInputMaxTokens.trim() ? { maxTokens: modelInputMaxTokens.trim() } : {}),
      supportsReasoning: modelInputSupportsReasoning,
      supportsVision: modelInputSupportsVision,
      enabled: modelInputEnabled,
    };

    if (editingIndex !== null) {
      const next = [...models];
      next[editingIndex] = newConfig;
      onModelsChange(dedupeModels(next));
    } else {
      const existingIdx = models.findIndex((m) => getModelId(m) === trimmedId);
      if (existingIdx >= 0) {
        const next = [...models];
        next[existingIdx] = newConfig;
        onModelsChange(dedupeModels(next));
      } else {
        onModelsChange(dedupeModels([...models, newConfig]));
      }
    }

    handleCancelEdit();
  };

  const handleRemoveModel = (modelIdToRemove: string) => {
    onModelsChange(models.filter((m) => getModelId(m) !== modelIdToRemove));
    if (editingIndex !== null) {
      handleCancelEdit();
    }
  };

  const handleFetchModels = async () => {
    if (!baseURL.trim()) {
      setFetchNotice(t("settings.models.missingUrl"));
      return;
    }
    setFetching(true);
    setFetchNotice(null);
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseURL, apiKey, protocol, presetId }),
      });
      const data = await res.json();
      if (data.ok && Array.isArray(data.models)) {
        if (data.models.length === 0) {
          setFetchNotice(t("settings.models.fetchEmpty"));
        } else {
          // 合并现有与拉取到的模型，保留现有已配置的上下文与 tokens
          const existingIds = new Set(models.map(getModelId));
          const nextList: ModelDefinition[] = [...models];
          for (const item of data.models) {
            const remoteId = typeof item === "string" ? item : item.id;
            if (!existingIds.has(remoteId)) {
              nextList.push({ id: remoteId });
              existingIds.add(remoteId);
            }
          }
          onModelsChange(nextList);
          setFetchNotice(data.notice || t("settings.models.fetchSuccess", { count: data.models.length }));
        }
      } else {
        setFetchNotice(data.error || t("settings.models.fetchFailed"));
      }
    } catch {
      setFetchNotice(t("settings.models.fetchNetworkError"));
    } finally {
      setFetching(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-muted-foreground font-medium text-xs flex items-center gap-1">
          <Bot className="w-3.5 h-3.5" />
          <span>{t("settings.models.catalog")}</span>
        </label>
        <button
          type="button"
          onClick={handleFetchModels}
          disabled={fetching}
          className="text-xs text-brand-fg hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${fetching ? "animate-spin" : ""}`} />
          <span>{fetching ? t("settings.models.fetching") : t("settings.models.fetch")}</span>
        </button>
      </div>

      {fetchNotice && (
        <div className="text-11 px-2.5 py-1 rounded-md bg-brand-soft text-brand-fg-strong border border-brand-border">
          {fetchNotice}
        </div>
      )}

      {models.length === 0 ? (
        <div className="p-3 rounded-lg border border-dashed border-border text-center text-foreground-faint text-xs">
          {t("settings.models.empty")}
        </div>
      ) : (
        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
          {models.map((rawModel, idx) => {
            const m = normalizeModel(rawModel);
            const isCurrentEditing = editingIndex === idx;

            return (
              <div
                key={`${m.id}-${idx}`}
                className={`flex items-center justify-between p-2 rounded-lg border transition-colors ${
                  isCurrentEditing
                    ? "border-brand-border bg-brand-soft/30"
                    : "border-border bg-card hover:border-border-strong"
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <span className="font-mono font-medium text-foreground text-xs">{m.id}</span>
                  {isReasoningModel(m.id, m) ? (
                    <span className="text-2xs px-1.5 py-0.5 rounded bg-brand-soft border border-brand-soft-strong text-brand-fg font-medium flex items-center gap-1">
                      <Sparkles className="w-2.5 h-2.5" />
                      <span>{t("settings.models.reasoningBadge")}</span>
                    </span>
                  ) : null}
                  {m.contextWindow && Number(m.contextWindow) > 0 ? (
                    <span className="text-2xs px-1.5 py-0.5 rounded bg-surface-raised border border-border-subtle text-foreground-subtle font-mono">
                      {t("settings.models.contextBadge", { size: Math.round(Number(m.contextWindow) / 1000) })}
                    </span>
                  ) : null}
                  {m.maxTokens && Number(m.maxTokens) > 0 ? (
                    <span className="text-2xs px-1.5 py-0.5 rounded bg-surface-raised border border-border-subtle text-foreground-subtle font-mono">
                      {t("settings.models.outputBadge", { size: Math.round(Number(m.maxTokens) / 1024) })}
                    </span>
                  ) : null}
                </div>

                <div className="flex items-center gap-1 shrink-0 ml-2">
                  <button
                    type="button"
                    onClick={() => handleStartEdit(idx)}
                    className="p-1 text-foreground-subtle hover:text-foreground hover:bg-muted rounded transition-colors cursor-pointer"
                    title={t("settings.models.configTitle")}
                    aria-label={t("settings.models.configAria", { id: m.id })}
                  >
                    <Sliders className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveModel(m.id)}
                    className="p-1 text-foreground-faint hover:text-danger-fg hover:bg-danger-soft rounded transition-colors cursor-pointer"
                    title={t("settings.models.removeTitle")}
                    aria-label={t("settings.models.removeAria", { id: m.id })}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 模型参数编辑 / 添加面板 */}
      {isAdding || editingIndex !== null ? (
        <div className="p-3 rounded-xl border border-brand-border/60 bg-surface-sunken space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-xs text-foreground">
              {editingIndex !== null ? t("settings.models.editParams") : t("settings.models.add")}
            </span>
            <span className="text-11 text-foreground-faint">
              {t("settings.models.perModelHint")}
            </span>
          </div>

          <div className="space-y-2">
            <div>
              <label htmlFor="model-input-id" className="block text-11 text-muted-foreground mb-1 font-medium">
                {t("settings.models.idLabel")} <span className="text-danger-fg">*</span>
              </label>
              <input
                id="model-input-id"
                type="text"
                list={presetModelCandidates.length > 0 ? "model-input-id-options" : undefined}
                value={modelInputId}
                onChange={(e) => {
                  const val = e.target.value;
                  setModelInputId(val);
                  if (isAdding) {
                    setModelInputSupportsReasoning(isReasoningModel(val));
                    setModelInputSupportsVision(isVisionModel(val));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSaveModelItem();
                  } else if (e.key === "Escape") {
                    handleCancelEdit();
                  }
                }}
                placeholder={t("settings.models.idPlaceholder")}
                className="w-full p-2 rounded-lg border border-border bg-card font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                autoFocus
              />
              {presetModelCandidates.length > 0 && (
                <datalist id="model-input-id-options">
                  {presetModelCandidates.map((modelId) => (
                    <option key={modelId} value={modelId} />
                  ))}
                </datalist>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="model-input-ctx" className="block text-11 text-muted-foreground mb-1 font-medium">
                  {t("settings.models.ctxLabel")}
                </label>
                <input
                  id="model-input-ctx"
                  type="number"
                  min="8192"
                  max="2000000"
                  step="1024"
                  value={modelInputCtx}
                  onChange={(e) => setModelInputCtx(e.target.value)}
                  placeholder={t("settings.models.ctxPlaceholder")}
                  className="w-full p-2 rounded-lg border border-border bg-card font-mono text-xs"
                />
                <div className="flex items-center gap-1 mt-1 flex-wrap">
                  <span className="text-2xs text-foreground-faint">{t("settings.models.quickFill")}</span>
                  {[
                    { label: "32k", val: "32000" },
                    { label: "64k", val: "64000" },
                    { label: "128k", val: "128000" },
                    { label: "200k", val: "200000" },
                    { label: "256k", val: "256000" },
                    { label: "512k", val: "512000" },
                    { label: "1M", val: "1000000" },
                    { label: "2M", val: "2000000" },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setModelInputCtx(p.val)}
                      className="text-2xs px-1.5 py-0.5 rounded bg-surface-raised hover:bg-muted border border-border-subtle text-foreground-subtle cursor-pointer transition-colors"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="model-input-max-tokens" className="block text-11 text-muted-foreground mb-1 font-medium">
                  {t("settings.models.maxTokensLabel")}
                </label>
                <input
                  id="model-input-max-tokens"
                  type="number"
                  min="1024"
                  max="1000000"
                  step="1024"
                  value={modelInputMaxTokens}
                  onChange={(e) => setModelInputMaxTokens(e.target.value)}
                  placeholder={t("settings.models.maxTokensPlaceholder")}
                  className="w-full p-2 rounded-lg border border-border bg-card font-mono text-xs"
                />
                <div className="flex items-center gap-1 mt-1 flex-wrap">
                  <span className="text-2xs text-foreground-faint">{t("settings.models.quickFill")}</span>
                  {[
                    { label: "4k", val: "4096" },
                    { label: "8k", val: "8192" },
                    { label: "16k", val: "16384" },
                    { label: "32k", val: "32768" },
                    { label: "64k", val: "65536" },
                    { label: "128k", val: "131072" },
                    { label: "256k", val: "262144" },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setModelInputMaxTokens(p.val)}
                      className="text-2xs px-1.5 py-0.5 rounded bg-surface-raised hover:bg-muted border border-border-subtle text-foreground-subtle cursor-pointer transition-colors"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="model-input-supports-reasoning"
                className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-card cursor-pointer hover:bg-muted select-none transition-colors"
              >
                <input
                  id="model-input-supports-reasoning"
                  type="checkbox"
                  checked={modelInputSupportsReasoning}
                  onChange={(e) => setModelInputSupportsReasoning(e.target.checked)}
                  className="rounded border-border text-brand-fg focus:ring-ring w-4 h-4 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1 text-xs font-medium text-foreground">
                    <Sparkles className="w-3.5 h-3.5 text-brand-fg shrink-0" />
                    <span>{t("settings.models.reasoningLabel")}</span>
                  </div>
                  <div className="text-2xs text-foreground-faint mt-0.5">
                    {t("settings.models.reasoningDesc")}
                  </div>
                </div>
              </label>
            </div>

            <div>
              <label
                htmlFor="model-input-supports-vision"
                className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-card cursor-pointer hover:bg-muted select-none transition-colors"
              >
                <input
                  id="model-input-supports-vision"
                  type="checkbox"
                  checked={modelInputSupportsVision}
                  onChange={(e) => setModelInputSupportsVision(e.target.checked)}
                  className="rounded border-border text-brand-fg focus:ring-ring w-4 h-4 cursor-pointer"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1 text-xs font-medium text-foreground">
                    <ImageIcon className="w-3.5 h-3.5 text-brand-fg shrink-0" />
                    <span>{t("settings.models.visionLabel")}</span>
                  </div>
                  <div className="text-2xs text-foreground-faint mt-0.5">
                    {t("settings.models.visionDesc")}
                  </div>
                </div>
              </label>
            </div>

            <div>
              <label
                htmlFor="model-input-enabled"
                className="flex items-center gap-2 p-2 rounded-lg border border-border bg-card cursor-pointer hover:bg-muted select-none transition-colors"
              >
                <input
                  id="model-input-enabled"
                  type="checkbox"
                  checked={modelInputEnabled}
                  onChange={(e) => setModelInputEnabled(e.target.checked)}
                  className="rounded border-border text-brand-fg focus:ring-ring w-4 h-4 cursor-pointer"
                />
                <span className="text-xs font-medium text-foreground">
                  {t("settings.models.enabledLabel")}
                </span>
              </label>
            </div>
          </div>

          {/* 操作行吸附在滚动视口底部：模型参数面板较高时「保存参数」不被弹窗/滚动裁掉 */}
          <div className="sticky bottom-0 z-10 -mx-3 -mb-3 px-3 pb-3 pt-2 rounded-b-xl bg-surface-sunken border-t border-border-subtle flex justify-end gap-2">
            <button
              type="button"
              onClick={handleCancelEdit}
              className="px-2.5 py-1 rounded-md border border-border text-xs hover:bg-muted cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={handleSaveModelItem}
              className="px-3.5 py-1 rounded-md bg-brand-solid text-brand-on-solid text-xs font-medium hover:bg-brand-solid-hover shadow-xs cursor-pointer"
            >
              {editingIndex !== null ? t("settings.models.saveParams") : t("settings.models.add")}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={handleStartAdd}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border-strong text-xs text-foreground-subtle hover:bg-muted transition-colors cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>{t("settings.models.add")}</span>
        </button>
      )}
    </div>
  );
}

export function SettingsModal({
  providerId = CUSTOM_PROVIDER_ID,
  apiKey,
  baseURL,
  model,
  accessToken,
  temperature,
  reasoningEffort = "medium",
  onReasoningEffortChange,
  maxSteps = "",
  fallbackModels = "",
  protocol,
  onProviderChange,
  onApiKeyChange,
  onBaseURLChange,
  onModelChange,
  onAccessTokenChange,
  onTemperatureChange,
  onMaxStepsChange,
  onFallbackModelsChange,
  onProtocolChange,
  onSave,
  onClose,
  providers,
  activeProviderId,
  activeModel,
  onSaveProvider,
  onDeleteProvider,
  /** 当前应用 ID（应用分区 Props 注入） */
  appId,
  currentAppHasDataTools,
  currentAppName,
  /** 当前应用声明的设置分区（client.settingsSections）；空 = 仅平台 tab */
  appSections = [],
  onOpenAppStore,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<string>("model");
  const { presets, loading } = useProviderCatalog();
  /** 界面语言：语言开关即本面板的一部分（宿主词条自持，见 docs/i18n-plan.md） */
  const { locale, setLocale, t } = useLocale();
  /**
   * AI 输出语言覆盖（方案 §5 第三条轴）：null = 跟随界面语言。
   * 不挂订阅——它不影响界面渲染，设置面板写后读即可（与 src/i18n/index.ts 注释一致）。
   */
  const [outputLocale, setOutputLocaleState] = useState<LocaleCode | null>(() =>
    getOutputLocale()
  );
  const handleOutputLocaleChange = (value: LocaleCode | null) => {
    setOutputLocale(value);
    setOutputLocaleState(value);
  };

  // 是否处于提供商添加 / 编辑状态
  const [editingProvider, setEditingProvider] = useState<ConfiguredProvider | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [addMode, setAddMode] = useState<"preset" | "custom">("preset");
  // 确认删除的目标 Provider ID（行内二次确认，不调浏览器原生 confirm）
  const [deletingProviderId, setDeletingProviderId] = useState<string | null>(null);

  // 密码明暗文切换状态
  const [showFormApiKey, setShowFormApiKey] = useState(false);
  const [showSingleApiKey, setShowSingleApiKey] = useState(false);

  // 按厂商/服务类别分组内置预设
  const groupedPresets = React.useMemo(() => {
    const groups: Record<string, typeof LLM_PROVIDER_PRESETS> = {};
    for (const p of LLM_PROVIDER_PRESETS) {
      const g = p.group || t("settings.providerForm.groupOther");
      if (!groups[g]) groups[g] = [];
      groups[g].push(p);
    }
    return groups;
    // t 为模块级稳定引用，仅用于「未分组」回落文案
  }, [t]);

  // 表单临时编辑态
  const [formId, setFormId] = useState("");
  const [formName, setFormName] = useState("");
  const [formType, setFormType] = useState<"builtin" | "custom">("builtin");
  const [formPresetId, setFormPresetId] = useState("");
  const [formApiKey, setFormApiKey] = useState("");
  const [formBaseURL, setFormBaseURL] = useState("");
  // Provider 级自定义请求头（如 OpenCode Go 的 x-opencode-session）
  const [formHeaders, setFormHeaders] = useState<ProviderHeader[]>([]);
  const [formProtocol, setFormProtocol] = useState<LlmProtocol>("openai");
  const [formModels, setFormModels] = useState<ModelDefinition[]>([]);

  // 打开编辑已有 Provider
  const startEditing = (p: ConfiguredProvider) => {
    setEditingProvider(p);
    setIsAddingNew(false);
    setFormId(p.id);
    setFormName(p.name);
    setFormType(p.type);
    // 存量 builtin provider 可能未持久化 presetId：按 id 回退预设身份，模型建议与
    // 「获取可用模型」的 preset 推断才能生效
    setFormPresetId(p.presetId || (p.type === "builtin" ? p.id : ""));
    setFormApiKey(p.apiKey);
    setFormBaseURL(p.baseURL);
    setFormHeaders(p.headers ?? []);
    setFormProtocol(p.protocol);
    setFormModels(dedupeModels(p.models || []));
  };

  // 打开新建 Provider
  const startAdding = () => {
    setIsAddingNew(true);
    setEditingProvider(null);
    setAddMode("preset");
    const defaultPreset = LLM_PROVIDER_PRESETS[0];
    setFormId(defaultPreset.id);
    setFormName(defaultPreset.name);
    setFormType("builtin");
    setFormPresetId(defaultPreset.id);
    setFormApiKey("");
    setFormBaseURL(defaultPreset.baseURL);
    setFormHeaders([]);
    setFormProtocol(defaultPreset.protocol);
    setFormModels(defaultPreset.models);
  };

  // 预设选择变化
  const handlePresetSelect = (presetId: string) => {
    const matched = presets.find((p) => p.id === presetId) || findPreset(presetId);
    if (!matched) return;
    setFormId(matched.id);
    setFormName(matched.name);
    setFormPresetId(matched.id);
    setFormBaseURL(matched.baseURL);
    setFormProtocol(matched.protocol);
    setFormModels(matched.models);
  };

  // 提交保存 Provider
  const handleSaveProviderForm = () => {
    if (!onSaveProvider) return;

    const finalId = formId.trim() || `custom-${Date.now()}`;
    const finalName = formName.trim() || finalId;
    const finalModels = dedupeModels(formModels.length > 0 ? formModels : ["default-model"]);

    const updatedProvider: ConfiguredProvider = {
      id: finalId,
      name: finalName,
      type: formType,
      presetId: formType === "builtin" ? formPresetId : undefined,
      protocol: formProtocol,
      baseURL: formBaseURL.trim(),
      apiKey: formApiKey.trim(),
      // 过滤空行后再存（服务端另有敏感头护栏）
      headers: formHeaders.filter((h) => h.name.trim() && h.value.trim()),
      models: finalModels,
      defaultModel: getModelId(finalModels[0]),
      enabled: true,
    };

    onSaveProvider(updatedProvider);
    setEditingProvider(null);
    setIsAddingNew(false);
  };

  const preset = presets.find((p) => p.id === providerId);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="max-w-[calc(100%-2rem)] sm:max-w-2xl lg:max-w-3xl max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden rounded-2xl bg-card border border-border p-6 gap-4 text-xs"
      >
        <div className="flex items-center justify-between border-b border-border-subtle pb-3 shrink-0">
          <div className="flex items-center gap-2">
            <Sliders className="w-5 h-5 text-brand-fg" />
            <DialogTitle className="font-bold text-sm">{t("settings.title")}</DialogTitle>
          </div>
          <div className="flex items-center gap-2">
            {/* 界面语言开关：语言名称用本族书写（不翻译），仅影响宿主界面 */}
            <div
              role="group"
              aria-label={t("settings.locale.group")}
              title={t("settings.locale.hint")}
              className="flex items-center rounded-lg border border-border-subtle overflow-hidden"
            >
              {SUPPORTED_LOCALES.map((code) => {
                const active = locale === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setLocale(code)}
                    aria-pressed={active}
                    className={`px-2 py-1 text-11 font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-surface-active text-brand-fg"
                        : "text-foreground-faint hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    {LOCALE_LABELS[code]}
                  </button>
                );
              })}
            </div>
            {/* AI 输出语言开关（方案 §5 第三条轴）：跟随界面 / 单独覆盖，写 ginkgo_output_locale */}
            <div
              role="group"
              aria-label={t("settings.outputLocale.label")}
              title={t("settings.outputLocale.hint")}
              className="flex items-center rounded-lg border border-border-subtle overflow-hidden"
            >
              <button
                type="button"
                onClick={() => handleOutputLocaleChange(null)}
                aria-pressed={outputLocale === null}
                className={`px-2 py-1 text-11 font-medium transition-colors cursor-pointer ${
                  outputLocale === null
                    ? "bg-surface-active text-brand-fg"
                    : "text-foreground-faint hover:text-foreground hover:bg-muted"
                }`}
              >
                {t("settings.outputLocale.follow")}
              </button>
              {SUPPORTED_LOCALES.map((code) => {
                const active = outputLocale === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => handleOutputLocaleChange(code)}
                    aria-pressed={active}
                    // 语言名本族书写不翻译；aria-label 带域前缀，与界面语言开关的同名按钮区分
                    aria-label={t("settings.outputLocale.optionAria", {
                      name: LOCALE_LABELS[code],
                    })}
                    className={`px-2 py-1 text-11 font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-surface-active text-brand-fg"
                        : "text-foreground-faint hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    {LOCALE_LABELS[code]}
                  </button>
                );
              })}
            </div>
            <button
              onClick={onClose}
              aria-label={t("settings.close")}
              className="text-foreground-faint hover:text-foreground-subtle cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <Tabs
          value={activeTab}
          onValueChange={setActiveTab}
          className="gap-4 min-h-0 flex-1"
        >
          <TabsList className="w-full h-auto p-1 text-xs font-medium bg-muted flex overflow-x-auto no-scrollbar shrink-0">
            {[
              // 平台 tab 的 label 由词条表解析；应用分区 tab 的 label 属应用领域（L3 自持）
              ...SETTINGS_TABS.map((tab) => ({
                id: tab.id as string,
                label: t(tab.labelKey),
                Icon: tab.Icon,
              })),
              ...appSectionTabs(appSections),
            ].map(({ id, label, Icon }) => (
              <TabsTrigger
                key={id}
                value={id}
                className="flex-1 h-auto py-1.5 gap-1.5 text-xs data-active:font-semibold data-active:text-brand-fg data-active:bg-surface-active data-active:shadow-xs cursor-pointer"
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent
            value="model"
            className="space-y-4 text-xs mt-0 min-h-0 overflow-y-auto pr-0.5"
          >
            {/* 多 Provider 管理视图（参考 dsh 设计）。注意按「props 是否存在」分流：
                providers=[]（首次运行无配置）也必须进本视图展示空态与「添加模型提供商」
                入口——按 length>0 分流会让新用户落入 legacy 单 Provider 表单（模型只能
                手输、预设模型清单全部失效） */}
            {providers ? (
              <div className="space-y-3">
                {isAddingNew || editingProvider ? (
                  /* 新增 / 编辑 Provider 表单视图 */
                  <div className="p-4 rounded-xl border border-border bg-surface-sunken space-y-3.5">
                    {isAddingNew && (
                      <div className="flex gap-2 p-1 bg-muted rounded-lg text-xs font-medium">
                        <button
                          type="button"
                          onClick={() => {
                            setAddMode("preset");
                            setFormType("builtin");
                            const defaultPreset = LLM_PROVIDER_PRESETS[0];
                            setFormId(defaultPreset.id);
                            setFormName(defaultPreset.name);
                            setFormBaseURL(defaultPreset.baseURL);
                            setFormProtocol(defaultPreset.protocol);
                            setFormModels(defaultPreset.models);
                          }}
                          className={`flex-1 py-1.5 text-center rounded-md transition-colors cursor-pointer ${
                            addMode === "preset"
                              ? "bg-card text-foreground font-semibold shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {t("settings.providerForm.presetTab")}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAddMode("custom");
                            setFormType("custom");
                            setFormId("custom-gateway");
                            // 默认显示名是写入 Provider 配置的持久化数据（非界面文案），不做词条化
                            setFormName("自定义网关");
                            setFormBaseURL("https://gateway.example/v1");
                            setFormProtocol("openai");
                            setFormModels([]);
                          }}
                          className={`flex-1 py-1.5 text-center rounded-md transition-colors cursor-pointer ${
                            addMode === "custom"
                              ? "bg-card text-foreground font-semibold shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {t("settings.providerForm.customTab")}
                        </button>
                      </div>
                    )}

                    <div className="text-xs text-muted-foreground">
                      {isAddingNew && addMode === "preset" && t("settings.providerForm.presetDesc")}
                      {isAddingNew && addMode === "custom" && t("settings.providerForm.customDesc")}
                      {!isAddingNew && (
                        <div className="flex items-center gap-2 font-semibold text-foreground-strong text-sm">
                          <span>{editingProvider?.name}</span>
                          {editingProvider?.type === "custom" && (
                            <span className="text-2xs px-1.5 py-0.5 rounded bg-surface-raised border border-border-subtle text-foreground-faint">
                              {t("modelSwitcher.custom")}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 表单字段 */}
                    {isAddingNew && addMode === "preset" && (
                      <div>
                        <label className="block text-muted-foreground mb-1 font-medium">
                          {t("settings.providerForm.providerLabel")}
                        </label>
                        <Select
                          value={formPresetId}
                          onValueChange={handlePresetSelect}
                        >
                          <SelectTrigger className="w-full bg-card">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="max-h-72 text-xs">
                            {Object.entries(groupedPresets).map(([groupName, list]) => (
                              <SelectGroup key={groupName}>
                                <SelectLabel>{groupName}</SelectLabel>
                                {list.map((p) => (
                                  <SelectItem key={p.id} value={p.id}>
                                    {p.name}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            ))}
                            {(() => {
                              const builtinIds = new Set(
                                LLM_PROVIDER_PRESETS.map((p) => p.id)
                              );
                              const rest = presets.filter((p) => !builtinIds.has(p.id));
                              if (!rest.length) return null;
                              return (
                                <SelectGroup>
                                  <SelectLabel>{t("settings.providerForm.moreProviders")}</SelectLabel>
                                  {rest.map((p) => (
                                    <SelectItem key={p.id} value={p.id}>
                                      {p.name}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              );
                            })()}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    {isAddingNew && addMode === "custom" && (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-muted-foreground mb-1 font-medium">
                            Provider ID
                          </label>
                          <input
                            type="text"
                            value={formId}
                            onChange={(e) => setFormId(e.target.value)}
                            placeholder={t("settings.providerForm.idPlaceholder")}
                            className="w-full p-2.5 rounded-lg border border-border bg-card font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-muted-foreground mb-1 font-medium">
                            {t("settings.providerForm.nameLabel")}
                          </label>
                          <input
                            type="text"
                            value={formName}
                            onChange={(e) => setFormName(e.target.value)}
                            placeholder={t("settings.providerForm.namePlaceholder")}
                            className="w-full p-2.5 rounded-lg border border-border bg-card text-xs"
                          />
                        </div>
                      </div>
                    )}

                    {/* API 密钥 */}
                    <div>
                      <label className="block text-muted-foreground mb-1 font-medium flex items-center justify-between">
                        <span>{t("settings.apiKey.label")}</span>
                        {!isAddingNew && (
                          <span className="text-11 text-foreground-faint">
                            {t("settings.apiKey.keepSaved")}
                          </span>
                        )}
                      </label>
                      <div className="relative flex items-center">
                        <input
                          type={showFormApiKey ? "text" : "password"}
                          value={formApiKey}
                          onChange={(e) => setFormApiKey(e.target.value)}
                          placeholder={
                            isAddingNew ? t("settings.apiKey.placeholder") : t("settings.apiKey.keepSaved")
                          }
                          className="w-full p-2.5 pr-9 rounded-lg border border-border bg-card font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowFormApiKey(!showFormApiKey)}
                          className="absolute right-2.5 text-foreground-faint hover:text-foreground p-0.5 cursor-pointer"
                          title={showFormApiKey ? t("settings.apiKey.hide") : t("settings.apiKey.show")}
                          aria-label={showFormApiKey ? t("settings.apiKey.hide") : t("settings.apiKey.show")}
                        >
                          {showFormApiKey ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="flex items-center justify-between pt-1.5 flex-wrap gap-2">
                        <TestConnectionButton
                          baseURL={formBaseURL}
                          apiKey={formApiKey}
                          protocol={formProtocol}
                          model={formModels[0] ? getModelId(formModels[0]) : undefined}
                        />
                        <span className="text-2xs text-foreground-faint">
                          {t("settings.apiKey.localHint")}
                        </span>
                      </div>
                    </div>

                    <ProviderHeadersEditor
                      headers={formHeaders}
                      onChange={setFormHeaders}
                      baseURL={formBaseURL}
                    />

                    {/* 折叠区 / 基础 API 与模型配置 */}
                    <Collapsible defaultOpen={isAddingNew && addMode === "custom"}>
                      <CollapsibleTrigger className="group w-full cursor-pointer select-none py-1 text-muted-foreground font-medium flex items-center gap-1 hover:text-foreground">
                        <ChevronDown className="w-3.5 h-3.5 transition-transform group-data-open:rotate-180" />
                        <span>{t("settings.providerForm.advanced")}</span>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="pt-2.5 space-y-3">
                        <div>
                          <label className="block text-muted-foreground mb-1 font-medium">
                            {t("settings.apiUrl.label")}
                          </label>
                          <input
                            type="text"
                            value={formBaseURL}
                            onChange={(e) => setFormBaseURL(e.target.value)}
                            placeholder="https://..."
                            className="w-full p-2.5 rounded-lg border border-border bg-card font-mono text-xs"
                          />
                        </div>

                        <div>
                          <label className="block text-muted-foreground mb-1 font-medium">
                            {t("settings.providerForm.protocolLabel")}
                          </label>
                          <RadioGroup
                            value={formProtocol}
                            onValueChange={(v) => setFormProtocol(v as LlmProtocol)}
                            className="flex gap-4"
                          >
                            <label className="flex items-center gap-1.5 cursor-pointer text-xs">
                              <RadioGroupItem value="openai" />
                              <span>{t("settings.protocol.openaiCompat")}</span>
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer text-xs">
                              <RadioGroupItem value="anthropic" />
                              <span>Anthropic</span>
                            </label>
                          </RadioGroup>
                        </div>

                        <ModelCatalogEditor
                          models={formModels}
                          onModelsChange={setFormModels}
                          baseURL={formBaseURL}
                          apiKey={formApiKey}
                          protocol={formProtocol}
                          presetId={formPresetId}
                        />
                      </CollapsibleContent>
                    </Collapsible>

                    {/* 按钮行 */}
                    <div className="flex justify-end gap-2 pt-2 border-t border-border-subtle">
                      <button
                        type="button"
                        onClick={() => {
                          setIsAddingNew(false);
                          setEditingProvider(null);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted cursor-pointer"
                      >
                        {t("common.cancel")}
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveProviderForm}
                        className="px-4 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid text-xs font-medium hover:bg-brand-solid-hover shadow-xs cursor-pointer"
                      >
                        {isAddingNew ? t("settings.providerForm.create") : t("common.save")}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* Provider 列表视图（dsh 风格） */
                  <div className="space-y-2">
                    <div className="text-xs text-muted-foreground flex items-center justify-between">
                      <span>{t("settings.providers.hint")}</span>
                      <span className="text-11 text-foreground-faint">
                        {t("settings.providers.count", { count: providers.length })}
                      </span>
                    </div>

                    <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                      {providers.length === 0 ? (
                        <div className="p-6 rounded-xl border border-dashed border-border text-center text-muted-foreground">
                          {t("settings.providers.empty")}
                        </div>
                      ) : null}
                      {providers.map((p) => {
                        const hasKey = Boolean(p.apiKey?.trim());
                        const isCurrentActive = p.id === activeProviderId;

                        return (
                          <div
                            key={p.id}
                            className={`p-3 rounded-xl border transition-colors flex items-center justify-between ${
                              isCurrentActive
                                ? "border-brand-border bg-brand-soft/30"
                                : "border-border bg-surface-sunken hover:bg-surface-raised/40"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  hasKey ? "bg-success-solid" : "bg-foreground-faint"
                                }`}
                                title={hasKey ? t("settings.providers.keySet") : t("settings.providers.keyMissing")}
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-foreground text-xs truncate">
                                    {p.name}
                                  </span>
                                  {p.type === "custom" && (
                                    <span className="text-2xs px-1 py-0.5 rounded bg-surface-raised border border-border-subtle text-foreground-faint">
                                      {t("modelSwitcher.custom")}
                                    </span>
                                  )}
                                  {isCurrentActive && (
                                    <span className="text-2xs px-1.5 py-0.5 rounded-full bg-brand-soft-strong text-brand-fg-strong font-medium">
                                      {t("settings.providers.activeBadge", {
                                        model: activeModel || p.defaultModel || (p.models[0] ? getModelId(p.models[0]) : ""),
                                      })}
                                    </span>
                                  )}
                                </div>
                                <div className="text-11 text-foreground-faint truncate max-w-sm mt-0.5 font-mono">
                                  {p.models?.length > 0
                                    ? p.models.map(getModelId).join(", ")
                                    : t("settings.providers.noModels")}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => startEditing(p)}
                                className="px-2 py-1 text-xs text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors cursor-pointer"
                              >
                                {t("common.edit")}
                              </button>
                              {onDeleteProvider && providers.length > 1 && (
                                deletingProviderId === p.id ? (
                                  <div className="flex items-center gap-1 bg-card px-2 py-0.5 rounded-lg border border-danger-border shadow-xs">
                                    <span className="text-11 text-danger-fg font-medium">{t("settings.providers.confirmDelete")}</span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onDeleteProvider(p.id);
                                        setDeletingProviderId(null);
                                      }}
                                      className="px-2 py-0.5 text-11 bg-danger-solid hover:bg-danger-solid-hover text-danger-on-solid rounded font-medium transition-colors cursor-pointer"
                                    >
                                      {t("common.confirm")}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDeletingProviderId(null)}
                                      className="px-1.5 py-0.5 text-11 border border-border hover:bg-muted text-foreground-subtle rounded transition-colors cursor-pointer"
                                    >
                                      {t("common.cancel")}
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setDeletingProviderId(p.id)}
                                    className="px-2 py-1 text-xs text-danger-fg hover:bg-danger-soft rounded-md transition-colors cursor-pointer"
                                  >
                                    {t("common.delete")}
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={startAdding}
                      className="w-full py-2.5 rounded-xl border border-dashed border-border hover:border-brand-border hover:bg-brand-soft/20 text-xs font-medium text-foreground-subtle hover:text-brand-fg flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t("settings.providers.add")}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* 单 Provider 兼容表单视图（保持现有测试与简单配置用） */
              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="settings-provider"
                    className="block text-muted-foreground mb-1 font-medium flex items-center gap-1"
                  >
                    <Bot className="w-3.5 h-3.5" />
                    <span>
                      Provider
                      {loading && (
                        <span className="text-foreground-faint font-normal">
                          {t("settings.provider.syncing")}
                        </span>
                      )}
                    </span>
                  </label>
                  <Select
                    value={providerId}
                    onValueChange={onProviderChange}
                    name="settings-provider"
                  >
                    <SelectTrigger
                      id="settings-provider"
                      className="w-full h-auto py-2.5 text-xs font-medium bg-surface-sunken border-border"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="text-xs max-h-72">
                      <SelectGroup>
                        <SelectLabel>{t("settings.provider.groupCommon")}</SelectLabel>
                        {LLM_PROVIDER_PRESETS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                      {(() => {
                        const builtinIds = new Set(
                          LLM_PROVIDER_PRESETS.map((p) => p.id)
                        );
                        const rest = presets.filter((p) => !builtinIds.has(p.id));
                        if (!rest.length) return null;
                        return (
                          <SelectGroup>
                            <SelectLabel>{t("settings.provider.allProviders")}</SelectLabel>
                            {rest.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        );
                      })()}
                      <SelectItem value={CUSTOM_PROVIDER_ID}>{t("modelSwitcher.custom")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <label
                    htmlFor="settings-api-key"
                    className="block text-muted-foreground mb-1 font-medium flex items-center gap-1"
                  >
                    <Key className="w-3.5 h-3.5" />
                    <span>API Key</span>
                  </label>
                  <div className="relative flex items-center">
                    <input
                      id="settings-api-key"
                      type={showSingleApiKey ? "text" : "password"}
                      value={apiKey}
                      onChange={(e) => onApiKeyChange(e.target.value)}
                      placeholder={preset?.keyHint ?? "sk-..."}
                      className="w-full p-2.5 pr-9 rounded-lg border border-border bg-surface-sunken font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSingleApiKey(!showSingleApiKey)}
                      className="absolute right-2.5 text-foreground-faint hover:text-foreground p-0.5 cursor-pointer"
                      title={showSingleApiKey ? t("settings.apiKey.hide") : t("settings.apiKey.show")}
                      aria-label={showSingleApiKey ? t("settings.apiKey.hide") : t("settings.apiKey.show")}
                    >
                      {showSingleApiKey ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <div className="pt-2">
                    <TestConnectionButton
                      baseURL={baseURL}
                      apiKey={apiKey}
                      protocol={protocol}
                      model={model}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="settings-model"
                    className="block text-muted-foreground mb-1 font-medium flex items-center gap-1"
                  >
                    <Bot className="w-3.5 h-3.5" />
                    <span>{t("settings.model.manualLabel")}</span>
                  </label>
                  <input
                    id="settings-model"
                    type="text"
                    list={preset ? "settings-model-options" : undefined}
                    value={model}
                    onChange={(e) => onModelChange(e.target.value)}
                    placeholder={
                      preset?.defaultModel ?? "gpt-4o-mini / deepseek-chat"
                    }
                    className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono"
                  />
                  {preset && (
                    <datalist id="settings-model-options">
                      {preset.models.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  )}
                </div>

                {preset ? (
                  <Collapsible className="rounded-lg border border-border-subtle">
                    <CollapsibleTrigger className="group w-full cursor-pointer select-none px-2.5 py-2 text-muted-foreground font-medium flex items-center gap-1">
                      <Globe className="w-3.5 h-3.5" />
                      <span>{t("settings.advanced.endpoint")}</span>
                      <ChevronDown className="w-3.5 h-3.5 ml-auto transition-transform group-data-open:rotate-180" />
                    </CollapsibleTrigger>
                    <CollapsibleContent
                      forceMount
                      className="px-2.5 pb-2.5 space-y-3 data-closed:hidden"
                    >
                      <EndpointFields
                        protocol={protocol}
                        baseURL={baseURL}
                        onProtocolChange={onProtocolChange}
                        onBaseURLChange={onBaseURLChange}
                      />
                    </CollapsibleContent>
                  </Collapsible>
                ) : (
                  <div className="space-y-3">
                    <EndpointFields
                      protocol={protocol}
                      baseURL={baseURL}
                      onProtocolChange={onProtocolChange}
                      onBaseURLChange={onBaseURLChange}
                    />
                  </div>
                )}
              </div>
            )}

            {/* 采样温度 (Temperature) 或 推理等级 (Reasoning Effort) 动态切换 */}
            {isReasoningModel(activeModel || model) ? (
              <div className="p-3.5 rounded-xl border border-border bg-card space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-muted-foreground font-medium flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-brand-fg" />
                    <span>{t("settings.reasoning.levelLabel")}</span>
                  </label>
                  <span className="px-1.5 py-0.5 rounded text-2xs font-medium bg-brand-soft-strong text-brand-fg-strong">
                    {t("settings.reasoning.modelBadge")}
                  </span>
                </div>
                <RadioGroup
                  value={reasoningEffort}
                  onValueChange={(v) =>
                    onReasoningEffortChange?.(v as "low" | "medium" | "high")
                  }
                  className="grid grid-cols-3 gap-2 pt-0.5"
                >
                  <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer hover:bg-muted text-xs">
                    <RadioGroupItem value="low" id="effort-low" />
                    <div>
                      <div className="font-medium text-foreground">{t("reasoning.low.label")}</div>
                      <div className="text-2xs text-foreground-faint">{t("settings.reasoning.lowDesc")}</div>
                    </div>
                  </label>
                  <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer hover:bg-muted text-xs">
                    <RadioGroupItem value="medium" id="effort-medium" />
                    <div>
                      <div className="font-medium text-foreground">{t("reasoning.medium.label")}</div>
                      <div className="text-2xs text-foreground-faint">{t("settings.reasoning.mediumDesc")}</div>
                    </div>
                  </label>
                  <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border cursor-pointer hover:bg-muted text-xs">
                    <RadioGroupItem value="high" id="effort-high" />
                    <div>
                      <div className="font-medium text-foreground">{t("reasoning.high.label")}</div>
                      <div className="text-2xs text-foreground-faint">{t("settings.reasoning.highDesc")}</div>
                    </div>
                  </label>
                </RadioGroup>
                <p className="text-11 text-foreground-faint leading-normal">
                  {t("settings.reasoning.desc")}
                </p>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl border border-border bg-card space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-temperature"
                    className="text-muted-foreground font-medium flex items-center gap-1.5"
                  >
                    <Sliders className="w-3.5 h-3.5 text-brand-fg" />
                    <span>{t("settings.temperature.label")}</span>
                  </label>
                  <span className="font-mono text-foreground font-medium text-xs">
                    {temperature}
                  </span>
                </div>
                <Slider
                  id="settings-temperature"
                  value={[Number(temperature) || 0]}
                  min={0}
                  max={2}
                  step={0.1}
                  onValueChange={([v]) => onTemperatureChange(String(v))}
                  className="w-full"
                />
                <p className="text-11 text-foreground-faint leading-normal">
                  {t("settings.temperature.desc")}
                </p>
              </div>
            )}
          </TabsContent>

          <TabsContent
            value="datasources"
            className="min-h-0 overflow-y-auto pr-0.5 mt-0"
          >
            <DatasourceSettings
              currentAppHasDataTools={currentAppHasDataTools}
              currentAppName={currentAppName}
            />
          </TabsContent>

          <TabsContent
            value="mcp"
            className="min-h-0 overflow-y-auto pr-0.5 mt-0"
          >
            <McpSettings />
          </TabsContent>

          <TabsContent
            value="apps"
            className="min-h-0 overflow-y-auto pr-0.5 mt-0 space-y-4"
          >
            <div className="p-4 rounded-xl border border-border bg-surface-sunken space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-brand-soft text-brand-fg flex items-center justify-center shrink-0">
                    <Boxes className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-foreground text-xs">{t("settings.apps.title")}</h3>
                    <p className="text-11 text-foreground-subtle">
                      {t("settings.apps.desc")}
                    </p>
                  </div>
                </div>
                {onOpenAppStore && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAppStore();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-foreground text-background font-medium hover:bg-foreground-strong text-xs flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                  >
                    <span>{t("settings.apps.openStore")}</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </TabsContent>

          <TabsContent
            value="engine"
            className="min-h-0 overflow-y-auto pr-0.5 mt-0"
          >
            <EngineSettings
              maxSteps={maxSteps}
              onMaxStepsChange={onMaxStepsChange}
              fallbackModels={fallbackModels}
              onFallbackModelsChange={onFallbackModelsChange}
            />
          </TabsContent>

          <TabsContent
            value="governance"
            className="min-h-0 overflow-y-auto pr-0.5 mt-0"
          >
            <GovernanceSettings
              accessToken={accessToken}
              onAccessTokenChange={onAccessTokenChange}
            />
          </TabsContent>

          {/* 应用分区（client.settingsSections 声明）：内容与持久化应用自治，
              即时保存不经底部「保存配置」；请求走宿主签发的带鉴权通道 */}
          {appSectionTabs(appSections).map(({ id, section }) => (
            <TabsContent
              key={id}
              value={id}
              className="min-h-0 overflow-y-auto pr-0.5 mt-0"
            >
              <section.Component
                appId={appId ?? DEFAULT_APP_ID}
                request={authedFetch}
              />
            </TabsContent>
          ))}
        </Tabs>

        <div className="flex justify-end gap-2 pt-2 border-t border-border-subtle shrink-0">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted cursor-pointer"
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={onSave}
            className="px-4 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid text-xs font-medium hover:bg-brand-solid-hover shadow-xs cursor-pointer"
          >
            {t("settings.saveConfig")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

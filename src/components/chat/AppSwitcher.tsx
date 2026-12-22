"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  TrendingUp,
  Bot,
  BarChart3,
  Check,
  ChevronDown,
  LayoutGrid,
  Sparkles,
} from "lucide-react";
import type { AppDefinition } from "@/types/app";
import { listApps, getDefaultApp } from "@/lib/apps/registry";
import { useLocale } from "@/i18n";

interface AppSwitcherProps {
  activeAppId: string;
  onSwitchApp: (appId: string) => void;
  apps?: AppDefinition[];
  /**
   * 当前应用展示定义（宿主组合根解析：含本地化 client 覆盖的 effectiveApp）。
   * 缺省从 apps 列表按 activeAppId 派生（原始目录数据，无本地化覆盖）。
   */
  currentApp?: AppDefinition;
  onOpenAppStore?: () => void;
  /** 有会话正在输出的应用 ID 集合：菜单行与当前应用按钮显示「输出中」 */
  streamingAppIds?: ReadonlySet<string>;
}

function renderAppIcon(iconName: string | undefined, className = "w-4 h-4") {
  switch ((iconName ?? "").toLowerCase()) {
    case "trendingup":
      return <TrendingUp className={className} />;
    case "bot":
      return <Bot className={className} />;
    case "barchart3":
      return <BarChart3 className={className} />;
    case "sparkles":
      return <Sparkles className={className} />;
    default:
      return <LayoutGrid className={className} />;
  }
}

export function AppSwitcher({
  activeAppId,
  onSwitchApp,
  apps = listApps(),
  currentApp: currentAppOverride,
  onOpenAppStore,
  streamingAppIds,
}: AppSwitcherProps) {
  const { t } = useLocale();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const currentApp =
    currentAppOverride ??
    apps.find((a) => a.manifest.id === activeAppId) ??
    getDefaultApp();
  // 当前应用展示字段：本地化覆盖优先（client.appName 等，宿主 localizeClient
  // 已按 messages[locale] 解析），未声明回落 manifest 原文。
  // 切换器菜单行仍渲染列表原始数据——全量本地化待服务端投影专项。
  const currentDisplay = {
    name: currentApp.client.appName ?? currentApp.manifest.name,
    description: currentApp.client.appDescription ?? currentApp.manifest.description,
    category: currentApp.client.appCategory ?? currentApp.manifest.category,
  };

  // 点击外部关闭
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div className="relative w-full" ref={containerRef}>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2.5 p-2 rounded-xl border border-border bg-card hover:bg-muted text-foreground transition-[background-color,border-color,box-shadow] duration-base group text-left"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        data-testid="app-switcher-button"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-surface-inverse text-surface-inverse-foreground flex items-center justify-center shrink-0 shadow-2xs">
            {renderAppIcon(currentApp.manifest.icon, "w-4 h-4")}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-xs leading-none truncate text-foreground">
                {currentDisplay.name}
              </span>
              {currentDisplay.category && (
                <span className="text-2xs px-1.5 py-0.5 bg-brand-soft text-brand-fg rounded font-normal shrink-0">
                  {currentDisplay.category}
                </span>
              )}
              {streamingAppIds?.has(currentApp.manifest.id) && (
                <span
                  data-testid="app-switcher-current-streaming"
                  title={t("appSwitcher.streamingAria", { name: currentDisplay.name })}
                  aria-label={t("appSwitcher.streamingAria", { name: currentDisplay.name })}
                  className="inline-flex items-center gap-1 text-2xs text-brand-fg shrink-0"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-brand-solid animate-pulse" />
                  <span>{t("appSwitcher.streamingBadge")}</span>
                </span>
              )}
            </div>
            <p className="text-11 text-foreground-faint truncate mt-0.5">
              {currentDisplay.description}
            </p>
          </div>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-foreground-subtle shrink-0 transition-transform duration-base ${
            isOpen ? "rotate-180 text-foreground" : "group-hover:text-foreground"
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="listbox"
          data-testid="app-switcher-menu"
          className="absolute left-0 right-0 top-full mt-1.5 z-50 p-1.5 rounded-xl border border-border bg-card shadow-lg backdrop-blur-md animate-in fade-in-0 zoom-in-95 duration-base"
        >
          <div className="px-2 py-1 text-11 font-medium text-foreground-faint">
            {t("appSwitcher.menuTitle")}
          </div>
          <div className="space-y-1 mt-1">
            {apps.map((app) => {
              const isSelected = app.manifest.id === activeAppId;
              return (
                <button
                  key={app.manifest.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onSwitchApp(app.manifest.id);
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                    isSelected
                      ? "bg-brand-soft text-brand-fg font-medium"
                      : "hover:bg-muted text-foreground"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-7 h-7 rounded-md flex items-center justify-center shrink-0 bg-surface-sunken text-foreground"
                    >
                      {renderAppIcon(app.manifest.icon, "w-3.5 h-3.5")}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs leading-none font-medium truncate">
                        {app.manifest.name}
                      </div>
                      <div className="text-2xs text-foreground-subtle truncate mt-0.5">
                        {app.manifest.description}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {streamingAppIds?.has(app.manifest.id) && (
                      <span
                        data-testid={`app-switcher-streaming-${app.manifest.id}`}
                        title={t("appSwitcher.streamingAria", { name: app.manifest.name })}
                        aria-label={t("appSwitcher.streamingAria", { name: app.manifest.name })}
                        className="inline-flex items-center gap-1 text-2xs text-brand-fg"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-brand-solid animate-pulse" />
                        <span>{t("appSwitcher.streamingBadge")}</span>
                      </span>
                    )}
                    {isSelected && (
                      <Check className="w-4 h-4 text-brand-fg shrink-0" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {onOpenAppStore && (
            <div className="border-t border-border mt-1.5 pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  onOpenAppStore();
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                data-testid="open-app-store-button"
              >
                <div className="flex items-center gap-2">
                  <LayoutGrid className="w-3.5 h-3.5 text-brand-fg" />
                  <span className="text-xs font-medium">{t("appSwitcher.openStore")}</span>
                </div>
                <span className="text-2xs bg-surface-sunken px-1.5 py-0.5 rounded text-foreground-faint font-mono border border-border">
                  {apps.length}
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useLocale } from "@/i18n";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Trash2,
  Bot,
  Boxes,
  Palette,
  TrendingUp,
} from "lucide-react";
import type { AppStoreItem, AppUpdateInfo } from "../AppStoreModal";

/** 应用图标渲染（icon 名 → lucide 图标；未知名回落 Boxes） */
function renderAppIcon(iconName: string, className = "w-5 h-5") {
  switch (iconName?.toLowerCase()) {
    case "trendingup":
    case "barchart3":
      return <TrendingUp className={className} />;
    case "bot":
    case "sparkles":
      return <Bot className={className} />;
    case "palette":
      return <Palette className={className} />;
    default:
      return <Boxes className={className} />;
  }
}

export interface AppStoreCardProps {
  app: AppStoreItem;
  /** 批量检查更新结果（无条目 = 无更新/不可知，不渲染更新入口） */
  updateInfo?: AppUpdateInfo;
  /** 更新进行中（全局互斥，其余卡片按钮不因此禁用——只禁目标卡自身） */
  isUpdating: boolean;
  /** 本卡是否为更新中的目标卡 */
  isUpdateTarget: boolean;
  onToggle: (appId: string, enabled: boolean) => void;
  onUninstall: (appId: string) => void;
  onUpdate: (appId: string) => void;
  onRemediate: (app: AppStoreItem) => void;
}

/** 应用中心单卡（图标/徽标/启停/健康/更新/卸载）——从 AppStoreModal 拆出 */
export function AppStoreCard({
  app,
  updateInfo,
  isUpdating,
  isUpdateTarget,
  onToggle,
  onUninstall,
  onUpdate,
  onRemediate,
}: AppStoreCardProps) {
  const { t } = useLocale();
  const isHealthy = app.health.healthy;
  const updateBusy = isUpdating && isUpdateTarget;

  return (
    <div
      className={`p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-3 ${
        app.enabled
          ? "bg-card border-border shadow-2xs"
          : "bg-surface-sunken/40 border-border/60 opacity-70"
      }`}
    >
      <div>
        {/* 卡片头部：图标、名称、徽标 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-surface-sunken border border-border flex items-center justify-center text-foreground shrink-0 shadow-2xs">
              {renderAppIcon(app.icon, "w-4 h-4")}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-semibold text-foreground text-xs leading-none truncate">
                  {app.name}
                </span>
                {app.category && (
                  <span className="text-2xs px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg shrink-0 font-normal">
                    {app.category}
                  </span>
                )}
                {app.builtin && (
                  <span className="text-2xs px-1 py-0.5 rounded bg-surface-sunken text-foreground-faint shrink-0 border border-border">
                    {t("appStore.builtin")}
                  </span>
                )}
                {app.devLinked && (
                  <span
                    className="text-2xs px-1.5 py-0.5 rounded bg-gold-soft text-gold-fg shrink-0 font-normal"
                    title={t("appStore.devLinkedTitle")}
                  >
                    {t("appStore.devLinked")}
                  </span>
                )}
                {app.pendingRestart && (
                  <span
                    className="text-2xs px-1.5 py-0.5 rounded bg-gold-soft text-gold-fg shrink-0 font-normal cursor-help"
                    title={t("appStore.pendingRestartTitle", {
                      disk: app.diskVersion ?? "",
                    })}
                    data-testid="pending-restart-badge"
                  >
                    {t("appStore.pendingRestart", {
                      disk: app.diskVersion ?? "",
                    })}
                  </span>
                )}
                {updateInfo?.hasUpdate && (
                  <span
                    className="text-2xs px-1.5 py-0.5 rounded bg-brand-soft text-brand-fg shrink-0 font-normal"
                    title={t("appStore.updateAvailable", {
                      version: updateInfo.latestVersion ?? "",
                    })}
                    data-testid="update-available-badge"
                  >
                    {t("appStore.updateAvailable", {
                      version: updateInfo.latestVersion ?? "",
                    })}
                  </span>
                )}
              </div>
              <span className="text-2xs text-foreground-faint font-mono mt-0.5 block truncate">
                ID: {app.id} {app.package ? `· ${app.package}` : ""}
                {app.manifest?.version ? ` · v${app.manifest.version}` : ""}
              </span>
            </div>
          </div>

          {/* 启停开关 */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={app.enabled}
              disabled={app.devLinked}
              onClick={() => onToggle(app.id, app.enabled)}
              className={`w-9 h-5 rounded-full transition-colors relative ${
                app.devLinked
                  ? "opacity-50 cursor-not-allowed"
                  : "cursor-pointer"
              } ${app.enabled ? "bg-brand-fg" : "bg-border-strong"}`}
              title={
                app.devLinked
                  ? t("appStore.devLinkedTitle")
                  : app.enabled
                    ? t("datasource.disable")
                    : t("datasource.enable")
              }
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-card shadow-xs transition-transform ${
                  app.enabled ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        </div>

        {/* 描述文本 */}
        <p className="text-11 text-foreground-subtle leading-relaxed mt-2.5 line-clamp-2">
          {app.description || t("appStore.noDescription")}
        </p>
      </div>

      {/* 卡片底部：健康状态与操作按钮 */}
      <div className="border-t border-border-subtle pt-2 flex items-center justify-between text-11">
        {/* 健康指示 */}
        <div className="flex items-center gap-1.5">
          {isHealthy ? (
            <span className="inline-flex items-center gap-1 text-success-fg">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{t("appStore.healthReady")}</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onRemediate(app)}
              className="inline-flex items-center gap-1 text-warning-fg hover:underline cursor-pointer"
              title={t("appStore.remediationHint")}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>
                {app.isRegistered
                  ? // 健康契约三分（AppHealthCheckResult.status）：missing_deps =
                    // 真缺外部依赖（自愈命令）；degraded = 权限/策略降级
                    // （strict default-deny 下工具面被剥离，需补声明/授权）——
                    // 两者原因与修复路径不同，徽标文案必须区分（此前一律
                    // 渲染「依赖缺失」误导用户去装依赖）
                    app.health.status === "missing_deps"
                      ? t("appStore.healthMissing")
                      : t("appStore.healthDegraded")
                  : t("appStore.healthLoadFailed")}
              </span>
            </button>
          )}
        </div>

        {/* 安装来源标签（W3-L1c 审计/展示） */}
        {!app.builtin && app.installSource && (
          <span
            className="px-1.5 py-0.5 rounded border border-border text-11 text-foreground-subtle shrink-0"
            title={t("appStore.installSourceTitle")}
          >
            {app.installSource === "registry"
              ? t("appStore.sourceRegistry")
              : t("appStore.sourceTarball")}
          </span>
        )}

        {/* 更新操作（registry 源且有可用更新；dev-link 中禁用——
            dev 工作流由构建产物直接迭代，不走安装态更新） */}
        {!app.builtin &&
          !app.devLinked &&
          updateInfo?.hasUpdate && (
            <button
              type="button"
              disabled={updateBusy}
              onClick={() => onUpdate(app.id)}
              className={`p-1 rounded-md transition-colors flex items-center gap-1 text-11 ${
                updateBusy
                  ? "text-foreground-faint cursor-not-allowed"
                  : "text-brand-fg hover:bg-brand-soft/40 cursor-pointer"
              }`}
              title={t("appStore.updateAvailable", {
                version: updateInfo.latestVersion ?? "",
              })}
              data-testid="update-app-button"
            >
              {updateBusy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>
                {updateBusy ? t("appStore.updating") : t("appStore.updateAction")}
              </span>
            </button>
          )}

        {/* 卸载操作（仅非内置应用支持；dev-link 中禁用） */}
        {!app.builtin && (
          <button
            type="button"
            disabled={app.devLinked}
            onClick={() => onUninstall(app.id)}
            className={`p-1 rounded-md transition-colors flex items-center gap-1 text-11 ${
              app.devLinked
                ? "text-foreground-faint cursor-not-allowed"
                : "text-danger-fg hover:bg-danger-soft/40 cursor-pointer"
            }`}
            title={app.devLinked ? t("appStore.devLinkedTitle") : t("appStore.uninstallTitle")}
          >
            <Trash2 className="w-3 h-3" />
            <span>{t("appStore.uninstall")}</span>
          </button>
        )}
      </div>
    </div>
  );
}

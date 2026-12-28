"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@ginkgolab/components/ui/dialog";
import {
  Search,
  Plus,
  Loader2,
  Check,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Copy,
  Boxes,
  X,
  RotateCcw,
} from "lucide-react";
import {
  describeAppPermission,
  type AppHealthCheckResult,
  type AppManifest,
} from "@ginkgolab/app-sdk";
import type { EnvCheckReport } from "@ginkgolab/app-sdk";
import { EnvCheckMatrix } from "./EnvCheckMatrix";
import { AppStoreCard } from "./app-store/AppStoreCard";
import { toast } from "@/lib/toast";
import { useLocale } from "@/i18n";

/** /api/apps devLinks 诊断条目（GINKGO_DEV_APPS=1 时返回） */
export interface AppDevLinkInfo {
  appId?: string;
  path: string;
  status: "ready" | "error";
  error?: string;
}

export interface AppStoreItem {
  id: string;
  name: string;
  description: string;
  icon: string;
  category?: string;
  package?: string;
  enabled: boolean;
  builtin: boolean;
  /** 安装来源（W3-L1c）：registry=应用中心安装 / tarball=本地包安装；内置应用无 */
  installSource?: "registry" | "tarball";
  isRegistered: boolean;
  /** 本地开发链接（GINKGO_DEV_APPS=1 且该 app 由 ginkgo dev/link 注入） */
  devLinked?: boolean;
  /** 载入失败原因（未注册时有值） */
  loadError?: string;
  /** 健康检查结果（与 SDK 契约同源，避免本地重复定义漂移） */
  health: AppHealthCheckResult;
  /** 应用清单（版本号展示与 pendingRestart 对照用） */
  manifest?: AppManifest;
  /** 已更新未重启（内存版本 ≠ 盘上版本，重启生效语义徽标） */
  pendingRestart?: boolean;
  /** 盘上新版本（pendingRestart 时有值） */
  diskVersion?: string;
}

/** 批量检查更新结果（POST /api/apps/updates/check 的单条形状） */
export interface AppUpdateInfo {
  appId: string;
  currentVersion?: string;
  latestVersion?: string;
  hasUpdate: boolean;
  skipped?: string;
  error?: string;
}

export interface AppStoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAppsChanged?: () => void;
}

export function AppStoreModal({
  isOpen,
  onClose,
  onAppsChanged,
}: AppStoreModalProps) {
  const { t } = useLocale();
  const [apps, setApps] = useState<AppStoreItem[]>([]);
  const [devLinks, setDevLinks] = useState<AppDevLinkInfo[]>([]);
  // 挂载即视为加载中：避免在 effect 内同步 setState 触发级联渲染
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [isInstalling, setIsInstalling] = useState(false);
  const [installPackageInput, setInstallPackageInput] = useState("");
  const [installError, setInstallError] = useState<string | null>(null);
  const [remediationTarget, setRemediationTarget] = useState<AppStoreItem | null>(null);
  /** 权限握手第一步的产物：待用户确认的权限清单 */
  const [pendingPermissions, setPendingPermissions] = useState<{
    name?: string;
    packageSpec: string;
    permissions: string[];
    /** 更新通道复用同一确认面板：mode=update 时确认走 /update 重试 */
    mode?: "install" | "update";
    appId?: string;
  } | null>(null);
  /** 全权握手第一步的产物（W3-L1）：未声明权限清单的应用 = 本机完整访问权 */
  const [pendingFullAccess, setPendingFullAccess] = useState<{
    name?: string;
    packageSpec: string;
    mode?: "install" | "update";
    appId?: string;
  } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  /** 安装期环境校验报告（底座执行、非阻断；409 与成功响应均可能携带） */
  const [envCheck, setEnvCheck] = useState<EnvCheckReport | null>(null);
  /** 批量检查更新结果（打开应用中心时一次性拉取；失败静默＝无徽标） */
  const [updateInfos, setUpdateInfos] = useState<Record<string, AppUpdateInfo>>({});
  /** 更新中的 appId 与忙碌态 */
  const [isUpdating, setIsUpdating] = useState(false);
  const [updateTarget, setUpdateTarget] = useState<string | null>(null);
  /**
   * 应用中心内联确认弹窗（替代浏览器 window.confirm——原生弹窗阻塞主线程、
   * 无法样式化也不进主题体系）。onConfirm 闭包自带动作上下文，确认即执行。
   */
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    testId: string;
    onConfirm: () => void;
  } | null>(null);

  /** 打开应用中心时批量检查更新（只读；registry 源；TTL 缓存在服务端） */
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    fetch("/api/apps/updates/check", { method: "POST", signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { updates?: AppUpdateInfo[] } | null) => {
        if (!data?.updates) return;
        const map: Record<string, AppUpdateInfo> = {};
        for (const info of data.updates) map[info.appId] = info;
        setUpdateInfos(map);
      })
      .catch(() => {
        // 静默：检查失败只是没有升级徽标（离线/私有源不可达是常态）
      });
    return () => controller.abort();
  }, [isOpen, apps]);

  /** 取数唯一实现（挂载 effect 与手动刷新共用，避免两份 fetch 逻辑漂移） */
  const loadApps = useCallback(
    async (
      signal?: AbortSignal
    ): Promise<{ apps: AppStoreItem[]; devLinks: AppDevLinkInfo[] }> => {
    const res = await fetch("/api/apps", signal ? { signal } : undefined);
    if (!res.ok) {
      throw new Error(t("appStore.loadFailedHttp", { status: res.status }));
    }
    const data = (await res.json()) as {
      apps?: AppStoreItem[];
      devLinks?: AppDevLinkInfo[];
    };
    return { apps: data.apps ?? [], devLinks: data.devLinks ?? [] };
  }, [t]);

  /** 手动刷新（按钮/安装完成后） */
  const fetchApps = useCallback(async () => {
    setIsLoading(true);
    try {
      const { apps: items, devLinks: links } = await loadApps();
      setApps(items);
      setDevLinks(links);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoading(false);
    }
  }, [loadApps]);

  // 弹窗打开时加载（setState 只在 promise 回调里；关闭弹窗即中止请求）
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    loadApps(controller.signal)
      .then(({ apps: items, devLinks: links }) => {
        setApps(items);
        setDevLinks(links);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        toast.error(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [isOpen, loadApps]);

  // 启停应用
  const handleToggle = async (appId: string, currentEnabled: boolean) => {
    const nextEnabled = !currentEnabled;
    try {
      const res = await fetch(`/api/apps/${appId}/toggle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(data.error || t("appStore.toggleFailedHttp", { status: res.status }));
        return;
      }
      setApps((prev) =>
        prev.map((a) => (a.id === appId ? { ...a, enabled: nextEnabled } : a))
      );
      onAppsChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  // 卸载应用（确认弹窗 + 执行体分离：确认弹窗只负责收集用户意图）
  const handleUninstall = (appId: string) => {
    setConfirmAction({
      title: t("appStore.uninstall"),
      body: t("appStore.uninstallConfirm", { id: appId }),
      confirmLabel: t("appStore.uninstall"),
      testId: "confirm-uninstall-button",
      onConfirm: () => void runUninstall(appId),
    });
  };

  const runUninstall = async (appId: string) => {
    setConfirmAction(null);
    try {
      const res = await fetch(`/api/apps/${appId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(data.error || t("appStore.uninstallFailedHttp", { status: res.status }));
        return;
      }
      setApps((prev) => prev.filter((a) => a.id !== appId));
      toast.success(t("appStore.toastUninstalled"));
      onAppsChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  /**
   * 动态安装包（两段握手）。
   *
   * 声明了 permissions 的第三方包不会直接启用：服务端返回 409 + 权限清单，
   * 用户在弹窗内确认后才带上 acknowledgedPermissions 重试。
   */
  const postInstall = useCallback(
    async (
      packageSpec: string,
      acknowledgedPermissions?: string[],
      acknowledgedFullAccess?: boolean
    ) => {
      const res = await fetch("/api/apps/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packageSpec,
          enableImmediately: true,
          ...(acknowledgedPermissions
            ? { acknowledgedPermissions }
            : {}),
          ...(acknowledgedFullAccess ? { acknowledgedFullAccess: true } : {}),
        }),
      });
      return { res, data: await res.json() };
    },
    []
  );

  const handleInstallSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const pkg = installPackageInput.trim();
    if (!pkg) return;

    setIsInstalling(true);
    setInstallError(null);
    setPendingPermissions(null);
    setPendingFullAccess(null);
    setEnvCheck(null);

    try {
      const { res, data } = await postInstall(pkg);

      // 全权握手（W3-L1）：未声明权限清单 → 409 + fullAccess，渲染警告面板
      if (res.status === 409 && data.fullAccess === true) {
        setPendingFullAccess({ name: data.name, packageSpec: pkg });
        return;
      }
      if (res.status === 409 && Array.isArray(data.requiredPermissions)) {
        // 环境校验矩阵随 409 下发：权限确认与环境提示同屏完成
        setEnvCheck(data.envCheck ?? null);
        setPendingPermissions({
          name: data.name,
          packageSpec: pkg,
          permissions: data.requiredPermissions,
        });
        return;
      }
      if (!res.ok) {
        if (data.envCheck) setEnvCheck(data.envCheck);
        setInstallError(data.error || t("appStore.installFailed"));
        return;
      }
      setEnvCheck(data.envCheck ?? null);
      setInstallPackageInput("");
      await fetchApps();
      onAppsChanged?.();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsInstalling(false);
    }
  };

  /** 用户确认"本机完整访问权"后重试（mode=update 走 /update，否则走安装） */
  const handleConfirmFullAccess = async () => {
    if (!pendingFullAccess) return;
    if (pendingFullAccess.mode === "update" && pendingFullAccess.appId) {
      setIsUpdating(true);
      setInstallError(null);
      try {
        const res = await fetch(`/api/apps/${pendingFullAccess.appId}/update`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ acknowledgedFullAccess: true }),
        });
        const data = (await res.json()) as { toVersion?: string; error?: string };
        if (!res.ok) {
          setInstallError(data.error || t("appStore.updateFailedHttp", { status: res.status }));
          return;
        }
        toast.success(t("appStore.updateSuccess", { version: data.toVersion ?? "" }));
        setPendingFullAccess(null);
        await fetchApps();
        onAppsChanged?.();
      } catch (err) {
        setInstallError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsUpdating(false);
      }
      return;
    }
    setIsInstalling(true);
    setInstallError(null);
    try {
      const { res, data } = await postInstall(
        pendingFullAccess.packageSpec,
        undefined,
        true
      );
      if (data.envCheck) setEnvCheck(data.envCheck);
      if (!res.ok) {
        setInstallError(data.error || t("appStore.installFailedShort"));
        return;
      }
      setPendingFullAccess(null);
      setInstallPackageInput("");
      await fetchApps();
      onAppsChanged?.();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsInstalling(false);
    }
  };

  /** 更新入口：确认后 POST /update（409 握手复用同一确认面板） */
  // 更新应用（确认弹窗 + 执行体分离）
  const handleUpdate = (appId: string) => {
    const app = apps.find((a) => a.id === appId);
    const info = updateInfos[appId];
    const target = info?.latestVersion ?? "latest";
    setConfirmAction({
      title: t("appStore.updateAction"),
      body: t("appStore.updateConfirm", {
        name: app?.name ?? appId,
        version: target,
      }),
      confirmLabel: t("appStore.updateAction"),
      testId: "confirm-update-button",
      onConfirm: () => void runUpdate(appId),
    });
  };

  const runUpdate = async (appId: string) => {
    setConfirmAction(null);
    setIsUpdating(true);
    setUpdateTarget(appId);
    setInstallError(null);
    try {
      const res = await fetch(`/api/apps/${appId}/update`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as {
        success?: boolean;
        toVersion?: string;
        name?: string;
        error?: string;
        fullAccess?: boolean;
        requiredPermissions?: string[];
      };
      if (res.status === 409 && data.fullAccess === true) {
        setPendingFullAccess({ name: data.name, packageSpec: "", mode: "update", appId });
        return;
      }
      if (res.status === 409 && Array.isArray(data.requiredPermissions)) {
        setPendingPermissions({
          name: data.name,
          packageSpec: "",
          permissions: data.requiredPermissions,
          mode: "update",
          appId,
        });
        return;
      }
      if (!res.ok) {
        setInstallError(data.error || t("appStore.updateFailedHttp", { status: res.status }));
        return;
      }
      toast.success(t("appStore.updateSuccess", { version: data.toVersion ?? "" }));
      await fetchApps();
      onAppsChanged?.();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsUpdating(false);
      setUpdateTarget(null);
    }
  };

  /** 用户确认权限后重试（mode=update 走 /update，否则走安装） */
  const handleConfirmPermissions = async () => {
    if (!pendingPermissions) return;
    if (pendingPermissions.mode === "update" && pendingPermissions.appId) {
      // 更新两段握手第二步：带「旧集合 ∪ 新增」重试
      setIsUpdating(true);
      setInstallError(null);
      try {
        const res = await fetch(`/api/apps/${pendingPermissions.appId}/update`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ acknowledgedPermissions: pendingPermissions.permissions }),
        });
        const data = (await res.json()) as { toVersion?: string; error?: string };
        if (!res.ok) {
          setInstallError(data.error || t("appStore.updateFailedHttp", { status: res.status }));
          return;
        }
        toast.success(t("appStore.updateSuccess", { version: data.toVersion ?? "" }));
        setPendingPermissions(null);
        await fetchApps();
        onAppsChanged?.();
      } catch (err) {
        setInstallError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsUpdating(false);
      }
      return;
    }
    setIsInstalling(true);
    setInstallError(null);
    try {
      const { res, data } = await postInstall(
        pendingPermissions.packageSpec,
        pendingPermissions.permissions
      );
      // 重试时服务端会重跑环境校验，刷新矩阵
      if (data.envCheck) setEnvCheck(data.envCheck);
      if (!res.ok) {
        setInstallError(data.error || t("appStore.installFailedShort"));
        return;
      }
      setPendingPermissions(null);
      setInstallPackageInput("");
      await fetchApps();
      onAppsChanged?.();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsInstalling(false);
    }
  };

  // 复制自愈安装命令
  const handleCopyRemediation = (guide: string) => {
    void navigator.clipboard.writeText(guide).then(() => {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    });
  };

  // 提取可用分类
  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const a of apps) {
      if (a.category) set.add(a.category);
    }
    return Array.from(set);
  }, [apps]);

  // 分类胶囊是随应用列表推导的，选中项可能在列表变化后消失
  // （如该分类下的应用被卸载）——此处在渲染期直接收敛到「全部」。
  // 不用 effect 去 setState：派生值没有级联渲染，也不会先渲染一帧空列表。
  const activeCategory =
    selectedCategory === "all" ||
    selectedCategory === "installed" ||
    categories.includes(selectedCategory)
      ? selectedCategory
      : "all";

  // 过滤后的列表
  const filteredApps = useMemo(() => {
    return apps.filter((app) => {
      // 类别过滤
      if (activeCategory === "installed" && !app.enabled) return false;
      if (
        activeCategory !== "all" &&
        activeCategory !== "installed" &&
        app.category !== activeCategory
      ) {
        return false;
      }
      // 关键词过滤
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = app.name.toLowerCase().includes(q);
        const matchDesc = app.description.toLowerCase().includes(q);
        const matchId = app.id.toLowerCase().includes(q);
        return matchName || matchDesc || matchId;
      }
      return true;
    });
  }, [apps, activeCategory, searchQuery]);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="max-w-[calc(100%-2rem)] sm:max-w-3xl lg:max-w-4xl max-h-[85vh] flex flex-col rounded-2xl bg-card border border-border p-6 gap-4 text-xs overflow-hidden"
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between border-b border-border pb-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-brand-soft text-brand-fg flex items-center justify-center shrink-0">
              <Boxes className="w-4 h-4" />
            </div>
            <div>
              <DialogTitle className="font-bold text-sm text-foreground flex items-center gap-2">
                {t("appStore.title")}
                <span className="text-11 font-normal px-2 py-0.5 rounded-full bg-surface-sunken text-foreground-subtle border border-border">
                  {t("appStore.enabledCount", {
                    enabled: apps.filter((a) => a.enabled).length,
                    total: apps.length,
                  })}
                </span>
              </DialogTitle>
              <p className="text-11 text-foreground-subtle mt-0.5">
                {t("appStore.subtitle")}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void fetchApps()}
              disabled={isLoading}
              title={t("appStore.refresh")}
              className="p-1.5 rounded-lg border border-border text-foreground-subtle hover:text-foreground hover:bg-surface-sunken transition-colors cursor-pointer"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={onClose}
              aria-label={t("common.close")}
              className="text-foreground-subtle hover:text-foreground cursor-pointer p-1"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* dev-link 状态面板（仅 ginkgo dev 进程返回非空清单时渲染） */}
        {devLinks.length > 0 && (
          <div
            className="rounded-xl border border-gold-border bg-gold-soft/50 px-3 py-2 text-11 shrink-0"
            data-testid="app-store-dev-links"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground flex items-center gap-1.5">
                <FlaskConical className="w-3.5 h-3.5 text-gold-fg" />
                {t("appStore.devLinkPanelTitle")}
              </span>
              <span className="text-foreground-faint">{t("appStore.devLinkPanelHint")}</span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {devLinks.map((link) => (
                <li key={link.path} className="flex items-start gap-1.5 min-w-0">
                  {link.status === "ready" ? (
                    <CheckCircle2 className="w-3 h-3 mt-0.5 text-success-fg shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3 h-3 mt-0.5 text-warning-fg shrink-0" />
                  )}
                  <span className="min-w-0">
                    <span className="font-mono text-foreground-subtle break-all">
                      {link.path}
                    </span>
                    {link.appId && (
                      <span className="text-foreground-faint"> · {link.appId}</span>
                    )}
                    {link.status === "error" && link.error && (
                      <span className="block text-warning-fg break-all">{link.error}</span>
                    )}
                    {link.status === "ready" && (
                      <span className="text-foreground-faint">
                        {" "}
                        · {t("appStore.devLinkReady")}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 搜索与分类栏 */}
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between shrink-0">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-foreground-subtle" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("appStore.searchPlaceholder")}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-border bg-surface-sunken text-foreground placeholder:text-foreground-faint text-xs focus:outline-hidden focus:border-border-strong transition-colors"
            />
          </div>

          {/* 分类胶囊按钮 */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              onClick={() => setSelectedCategory("all")}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeCategory === "all"
                  ? "bg-brand-soft text-brand-fg border border-brand-border"
                  : "bg-surface-sunken text-foreground-subtle hover:text-foreground border border-border"
              }`}
            >
              {t("appStore.filterAll")}
            </button>
            <button
              type="button"
              onClick={() => setSelectedCategory("installed")}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeCategory === "installed"
                  ? "bg-brand-soft text-brand-fg border border-brand-border"
                  : "bg-surface-sunken text-foreground-subtle hover:text-foreground border border-border"
              }`}
            >
              {t("appStore.filterEnabled")}
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeCategory === cat
                    ? "bg-brand-soft text-brand-fg border border-brand-border"
                    : "bg-surface-sunken text-foreground-subtle hover:text-foreground border border-border"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* 动态安装自定义 npm 包工具栏 */}
        <form
          onSubmit={handleInstallSubmit}
          className="p-2.5 rounded-xl border border-border bg-surface-sunken/60 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0"
        >
          <div className="flex-1 flex items-center gap-2">
            <span className="font-semibold text-foreground shrink-0 text-xs flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" />
              {t("appStore.installLabel")}
            </span>
            <input
              type="text"
              value={installPackageInput}
              onChange={(e) => setInstallPackageInput(e.target.value)}
              placeholder={t("appStore.installPlaceholder")}
              className="flex-1 px-2.5 py-1 rounded-md border border-border bg-card text-foreground placeholder:text-foreground-faint text-xs focus:outline-hidden"
            />
          </div>
          <button
            type="submit"
            disabled={isInstalling || !installPackageInput.trim()}
            className="px-3 py-1 rounded-md bg-foreground text-background font-medium hover:bg-foreground-strong disabled:opacity-50 transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
          >
            {isInstalling ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>{t("appStore.installing")}</span>
              </>
            ) : (
              <span>{t("appStore.installAction")}</span>
            )}
          </button>
        </form>

        {/* 环境校验矩阵（应用声明、底座执行，非阻断提示） */}
        {envCheck && <EnvCheckMatrix report={envCheck} />}

        {/* 全权确认（W3-L1 两段握手第二步）：未声明权限清单 = 本机完整访问权 */}
        {pendingFullAccess && (
          <div
            className="p-3.5 rounded-xl border border-danger-border bg-danger-soft/30 text-xs space-y-2.5 shrink-0"
            data-testid="full-access-confirm-panel"
          >
            <div className="flex items-center gap-1.5 font-semibold text-danger-fg">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {t("appStore.fullAccessTitle", {
                  name: pendingFullAccess.name || pendingFullAccess.packageSpec,
                })}
              </span>
            </div>
            <p className="text-foreground-subtle">{t("appStore.fullAccessBody")}</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleConfirmFullAccess()}
                disabled={isInstalling}
                className="px-3 py-1 rounded-md bg-foreground text-background font-medium hover:bg-foreground-strong disabled:opacity-50 transition-colors cursor-pointer"
                data-testid="confirm-full-access-button"
              >
                {t("appStore.fullAccessConfirm")}
              </button>
              <button
                type="button"
                onClick={() => setPendingFullAccess(null)}
                className="px-3 py-1 rounded-md border border-border text-foreground-subtle hover:text-foreground transition-colors cursor-pointer"
              >
                {t("appStore.fullAccessCancel")}
              </button>
            </div>
          </div>
        )}

        {/* 权限确认（两段握手第二步） */}
        {pendingPermissions && (
          <div
            className="p-3.5 rounded-xl border border-warning-border bg-warning-soft/30 text-xs space-y-2.5 shrink-0"
            data-testid="permission-confirm-panel"
          >
            <div className="flex items-center gap-1.5 font-semibold text-warning-fg">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {t("appStore.permissionTitle", {
                  name: pendingPermissions.name || pendingPermissions.packageSpec,
                })}
              </span>
            </div>
            <ul className="space-y-1 pl-1">
              {pendingPermissions.permissions.map((permission) => (
                <li key={permission} className="flex items-start gap-1.5 text-foreground-subtle">
                  <span className="mt-1 w-1 h-1 rounded-full bg-foreground-faint shrink-0" />
                  <span>
                    <code className="text-foreground font-mono text-11">{permission}</code>
                    <span className="ml-1.5">{describeAppPermission(permission)}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-11 text-foreground-faint">
              {t("appStore.permissionNote")}
            </p>
            {/* 将剥离能力清单说明（TASK-116 strict default-deny）：授权集收敛决定装配面 */}
            <p
              className="text-11 text-warning-fg"
              data-testid="permission-strip-note"
            >
              {t("appStore.permissionStripNote")}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleConfirmPermissions()}
                disabled={isInstalling}
                className="px-3 py-1 rounded-md bg-foreground text-background font-medium hover:bg-foreground-strong disabled:opacity-50 transition-colors cursor-pointer"
                data-testid="confirm-permissions-button"
              >
                {t("appStore.permissionConfirm")}
              </button>
              <button
                type="button"
                onClick={() => setPendingPermissions(null)}
                className="px-3 py-1 rounded-md border border-border text-foreground-subtle hover:text-foreground transition-colors cursor-pointer"
              >
                {t("common.cancel")}
              </button>
            </div>
          </div>
        )}

        {installError && (
          <div className="p-2.5 rounded-lg bg-danger-soft/40 border border-danger-border text-danger-fg text-11 flex items-center justify-between">
            <span>{installError}</span>
            <button
              onClick={() => setInstallError(null)}
              className="p-0.5 hover:opacity-80"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* 应用卡片网格列表 */}
        <div className="flex-1 overflow-y-auto space-y-3 pr-1">
          {isLoading && apps.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center text-foreground-subtle gap-2">
              <Loader2 className="w-6 h-6 animate-spin" />
              <span>{t("appStore.loading")}</span>
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="py-12 text-center text-foreground-subtle">
              {t("appStore.empty")}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {filteredApps.map((app) => (
                <AppStoreCard
                  key={app.id}
                  app={app}
                  updateInfo={updateInfos[app.id]}
                  isUpdating={isUpdating}
                  isUpdateTarget={updateTarget === app.id}
                  onToggle={(appId, enabled) => void handleToggle(appId, enabled)}
                  onUninstall={(appId) => void handleUninstall(appId)}
                  onUpdate={(appId) => void handleUpdate(appId)}
                  onRemediate={setRemediationTarget}
                />
              ))}
            </div>
          )}
        </div>

        {/* 应用中心内联确认弹窗（更新/卸载共用；不用浏览器 confirm） */}
        {confirmAction && (
          <Dialog
            open
            onOpenChange={(open) => !open && setConfirmAction(null)}
          >
            <DialogContent
              showCloseButton={false}
              className="max-w-[calc(100%-2rem)] sm:max-w-md rounded-2xl bg-card border border-border p-5 gap-3 text-xs"
            >
              <DialogTitle className="font-bold text-sm text-foreground">
                {confirmAction.title}
              </DialogTitle>
              <DialogDescription className="text-foreground-subtle text-xs leading-relaxed">
                {confirmAction.body}
              </DialogDescription>
              <DialogFooter className="gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-3 py-1.5 rounded-md border border-border text-foreground-subtle hover:text-foreground transition-colors cursor-pointer"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  data-testid={confirmAction.testId}
                  onClick={confirmAction.onConfirm}
                  className="px-3 py-1.5 rounded-md bg-foreground text-background font-medium hover:bg-foreground-strong transition-colors cursor-pointer"
                >
                  {confirmAction.confirmLabel}
                </button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}

        {/* 依赖自愈 / 能力降级指引弹窗（标题按健康契约 status 区分） */}
        {remediationTarget && (
          <div className="p-3.5 rounded-xl border border-warning-border bg-warning-soft/30 text-xs space-y-2.5 animate-in fade-in-0 duration-base">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-warning-fg flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                {t(
                  remediationTarget.health.status === "degraded"
                    ? "appStore.remediationTitleDegraded"
                    : "appStore.remediationTitle",
                  {
                    name: remediationTarget.name,
                  }
                )}
              </span>
              <button
                type="button"
                onClick={() => setRemediationTarget(null)}
                className="text-foreground-subtle hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-11 text-foreground-subtle">
              {remediationTarget.health.message || t("appStore.remediationFallback")}
            </p>
            {remediationTarget.loadError && (
              <p className="text-11 text-danger-fg font-mono break-all">
                {remediationTarget.loadError}
              </p>
            )}
            {/* 指引块仅在「有独立指引内容」时渲染：宿主在权限降级等场景会把
                message 与 remediationGuide 填成同一段文案，去重避免同文两遍 */}
            {remediationTarget.health.remediationGuide &&
              remediationTarget.health.remediationGuide !==
                remediationTarget.health.message && (
              <div className="flex items-center justify-between p-2 rounded-lg bg-surface-sunken border border-border font-mono text-11">
                <code>{remediationTarget.health.remediationGuide}</code>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyRemediation(
                      remediationTarget.health.remediationGuide || ""
                    )
                  }
                  className="px-2 py-0.5 rounded bg-card hover:bg-surface-raised border border-border text-foreground transition-colors flex items-center gap-1 shrink-0 cursor-pointer text-2xs"
                >
                  {copiedCmd ? (
                    <>
                      <Check className="w-3 h-3 text-success-fg" />
                      <span className="text-success-fg">
                        {t("chat.markdown.copied")}
                      </span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>{t("chat.markdown.copy")}</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

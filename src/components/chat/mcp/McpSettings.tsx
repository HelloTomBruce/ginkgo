"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Puzzle,
  Plus,
  Trash2,
  Pencil,
  Power,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  ChevronDown,
  Sliders,
  Wrench,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@ginkgolab/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@ginkgolab/components/ui/radio-group";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ginkgolab/components/ui/collapsible";
import { toast } from "@ginkgolab/components/ui/toast";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { AlertDialog } from "@ginkgolab/components/ui/alert-dialog";
import type { StoredMcpServer } from "@/lib/mcpStore";
import { useHarnessSettings } from "@/hooks/useHarnessSettings";
import { useLocale } from "@/i18n";

interface ServerStatusItem extends StoredMcpServer {
  status?: {
    serverId: string;
    connected: boolean;
    transport: "stdio" | "sse" | "streamable_http";
    toolCount: number;
    error?: string;
  };
}

interface FormState {
  mode: "create" | "edit";
  id: string;
  name: string;
  transport: "sse" | "stdio" | "streamable_http";
  url: string;
  headersJson: string;
  command: string;
  argsText: string;
  envText: string;
  cwd: string;
  timeoutSeconds: number;
  allowedToolsText: string;
}

const INITIAL_FORM: FormState = {
  mode: "create",
  id: "",
  name: "",
  transport: "sse",
  url: "",
  headersJson: "",
  command: "npx",
  argsText: "",
  envText: "",
  cwd: "",
  timeoutSeconds: 30,
  allowedToolsText: "",
};

export function McpSettings() {
  const { t } = useLocale();
  const [servers, setServers] = useState<ServerStatusItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(INITIAL_FORM);
  const [probingServerId, setProbingServerId] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<{
    serverId: string;
    ok: boolean;
    latencyMs: number;
    actualTransport?: "stdio" | "sse" | "streamable_http";
    tools: Array<{ name: string; description?: string }>;
    instructions?: string;
    serverName?: string;
    serverVersion?: string;
    error?: string;
  } | null>(null);
  const [formProbing, setFormProbing] = useState(false);
  const [formProbeResult, setFormProbeResult] = useState<{
    ok: boolean;
    latencyMs: number;
    actualTransport?: "stdio" | "sse" | "streamable_http";
    tools: Array<{ name: string; description?: string }>;
    instructions?: string;
    serverName?: string;
    serverVersion?: string;
    error?: string;
  } | null>(null);

  const { settings, updateMcpRuntime } = useHarnessSettings();
  const [runtimeExpanded, setRuntimeExpanded] = useState(false);

  const fetchServers = useCallback(async () => {
    try {
      const res = await fetch("/api/mcp");
      if (!res.ok) throw new Error(t("settings.mcp.fetchListFailed"));
      const data = await res.json();
      setServers(data.servers || []);
    } catch (err) {
      console.error(err);
      toast.error(err instanceof Error ? err.message : t("settings.mcp.fetchFailed"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [t]);

  useEffect(() => {
    let active = true;
    fetch("/api/mcp")
      .then((res) => {
        if (!res.ok) throw new Error(t("settings.mcp.fetchListFailed"));
        return res.json();
      })
      .then((data) => {
        if (active) setServers(data.servers || []);
      })
      .catch((err) => {
        if (active) {
          console.error(err);
          toast.error(err instanceof Error ? err.message : t("settings.mcp.fetchFailed"));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      active = false;
    };
    // t 为模块级词条函数（语言切换后引用稳定），仅用于首载错误提示
  }, [t]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchServers();
  };

  const handleToggleEnable = async (server: ServerStatusItem) => {
    const updated = {
      ...server,
      enabled: server.enabled === false ? true : false,
    };
    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated),
      });
      if (!res.ok) throw new Error(t("settings.mcp.updateFailed"));
      await fetchServers();
      toast.success(
        updated.enabled
          ? t("settings.mcp.toastEnabled", { name: server.name || server.id })
          : t("settings.mcp.toastDisabled", { name: server.name || server.id })
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("settings.mcp.updateFailed"));
    }
  };

  /** 待删除的服务 id（AlertDialog 受控态——替代浏览器原生 confirm） */
  const [pendingDeleteId, setPendingDeleteId] = React.useState<string | null>(null);
  /** 删除在途：确认钮禁用 + aria-busy，失败留在弹窗内 */
  const [deleting, setDeleting] = React.useState(false);

  const handleDelete = (id: string) => {
    setPendingDeleteId(id);
  };

  const confirmDelete = async () => {
    const id = pendingDeleteId;
    if (!id) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/mcp?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(t("settings.mcp.deleteFailed"));
      await fetchServers();
      toast.success(t("settings.mcp.toastDeleted"));
      if (probeResult?.serverId === id) {
        setProbeResult(null);
      }
      setPendingDeleteId(null); // 成功才关窗；失败留在弹窗内（错误已 toast）
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("settings.mcp.deleteFailed"));
    } finally {
      setDeleting(false);
    }
  };

  const handleOpenCreate = () => {
    setForm(INITIAL_FORM);
    setFormProbeResult(null);
    setFormOpen(true);
  };

  const handleOpenEdit = (server: ServerStatusItem) => {
    let argsText = "";
    let envText = "";
    if (server.transport === "stdio") {
      argsText = (server.args || []).join(" ");
      envText = server.env
        ? Object.entries(server.env)
            .map(([k, v]) => `${k}=${v}`)
            .join("\n")
        : "";
    }

    const headersJson =
      server.headers && Object.keys(server.headers).length > 0
        ? JSON.stringify(server.headers, null, 2)
        : "";

    setForm({
      mode: "edit",
      id: server.id,
      name: server.name || server.id,
      transport: server.transport,
      url: server.transport !== "stdio" ? server.url || "" : "",
      headersJson,
      command: server.transport === "stdio" ? server.command || "npx" : "npx",
      argsText,
      envText,
      cwd: server.cwd || "",
      timeoutSeconds: server.timeoutMs ? Math.round(server.timeoutMs / 1000) : 30,
      allowedToolsText: (server.allowedTools || []).join(", "),
    });
    setFormProbeResult(null);
    setFormOpen(true);
  };

  const buildServerConfigFromForm = (): StoredMcpServer => {
    const base: StoredMcpServer = {
      id: form.id.trim(),
      name: form.name.trim() || form.id.trim(),
      transport: form.transport,
      timeoutMs: form.timeoutSeconds * 1000,
      allowedTools: form.allowedToolsText
        ? form.allowedToolsText.split(/[,，\s]+/).filter(Boolean)
        : undefined,
    };

    if (form.transport === "stdio") {
      const parsedEnv: Record<string, string> = {};
      form.envText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .forEach((line) => {
          const eqIdx = line.indexOf("=");
          const colonIdx = line.indexOf(":");
          const idx = eqIdx > 0 ? eqIdx : colonIdx;
          if (idx > 0) {
            const k = line.slice(0, idx).trim();
            const v = line.slice(idx + 1).trim();
            if (k) parsedEnv[k] = v;
          }
        });

      base.command = form.command.trim();
      base.args = form.argsText.split(/\s+/).filter(Boolean);
      base.env = Object.keys(parsedEnv).length > 0 ? parsedEnv : undefined;
      base.cwd = form.cwd.trim() || undefined;
    } else {
      base.url = form.url.trim();
      if (form.headersJson.trim()) {
        try {
          const parsed = JSON.parse(form.headersJson.trim());
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error(t("settings.mcp.headersMustBeObject"));
          }
          const parsedHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(parsed)) {
            parsedHeaders[k] = String(v);
          }
          base.headers = parsedHeaders;
        } catch (err) {
          throw new Error(
            t("settings.mcp.headersParseFailed", {
              error: err instanceof Error ? err.message : t("settings.mcp.formatInvalid"),
            })
          );
        }
      }
    }

    return base;
  };

  const handleFormProbe = async () => {
    let config: StoredMcpServer;
    try {
      config = buildServerConfigFromForm();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("settings.mcp.configInvalid"));
      return;
    }

    if (!config.id) {
      toast.error(t("settings.mcp.probeMissingId"));
      return;
    }
    if (config.transport !== "stdio" && !config.url) {
      toast.error(t("settings.mcp.probeMissingUrl"));
      return;
    }
    if (config.transport === "stdio" && !config.command) {
      toast.error(t("settings.mcp.probeMissingCommand"));
      return;
    }

    setFormProbing(true);
    setFormProbeResult(null);
    try {
      const res = await fetch("/api/mcp/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
        // UI 侧保险（30s > 服务端探活上限 15s + 收尾缓冲）：后端异常挂起时
        // 也不允许「测试连接」永久 loading
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      setFormProbeResult(data);
      if (data.ok) {
        if (data.actualTransport && data.actualTransport !== "stdio") {
          setForm((prev) => ({ ...prev, transport: data.actualTransport }));
        }
        toast.success(
          t("settings.mcp.probeSuccess", {
            latencyMs: data.latencyMs,
            count: data.tools?.length || 0,
          })
        );
      } else {
        toast.error(
          t("settings.mcp.probeFailed", {
            error: data.error || t("settings.mcp.unknownError"),
          })
        );
      }
    } catch (err) {
      setFormProbeResult({
        ok: false,
        latencyMs: 0,
        tools: [],
        error: err instanceof Error ? err.message : t("settings.mcp.requestFailed"),
      });
      toast.error(t("settings.mcp.probeRequestError"));
    } finally {
      setFormProbing(false);
    }
  };

  const handleSaveForm = async () => {
    let config: StoredMcpServer;
    try {
      config = buildServerConfigFromForm();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("settings.mcp.configInvalid"));
      return;
    }

    if (!config.id) {
      toast.error(t("settings.mcp.saveMissingId"));
      return;
    }
    if (config.transport !== "stdio" && !config.url) {
      toast.error(t("settings.mcp.saveMissingUrl"));
      return;
    }
    if (config.transport === "stdio" && !config.command) {
      toast.error(t("settings.mcp.saveMissingCommand"));
      return;
    }

    try {
      const res = await fetch("/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || t("settings.mcp.saveFailed"));
      }
      toast.success(t("settings.mcp.toastSaved"));
      setFormOpen(false);
      await fetchServers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("settings.mcp.saveConfigFailed"));
    }
  };

  const handleProbeExisting = async (server: ServerStatusItem) => {
    setProbingServerId(server.id);
    try {
      const res = await fetch("/api/mcp/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(server),
        // UI 侧保险（30s > 服务端探活上限 15s + 收尾缓冲）
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      setProbeResult({
        serverId: server.id,
        ...data,
      });
      if (data.ok) {
        toast.success(
          t("settings.mcp.probeOkNamed", {
            name: server.name || server.id,
            latencyMs: data.latencyMs,
          })
        );
      } else {
        toast.error(
          t("settings.mcp.probeFailedNamed", {
            name: server.name || server.id,
            error: data.error,
          })
        );
      }
    } catch {
      toast.error(t("settings.mcp.probeNetworkFailed"));
    } finally {
      setProbingServerId(null);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* 头部与操作区 */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-semibold text-foreground flex items-center gap-1.5 text-sm">
            <Puzzle className="w-4 h-4 text-brand-fg" />
            <span>{t("settings.mcp.title")}</span>
          </h3>
          <p className="text-11 text-foreground-subtle mt-0.5">
            {t("settings.mcp.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={refreshing || loading}
            className="p-1.5 rounded-lg border border-border text-foreground-subtle hover:bg-muted cursor-pointer"
            title={t("settings.mcp.refreshTitle")}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid hover:bg-brand-solid-hover font-medium cursor-pointer shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t("settings.mcp.register")}</span>
          </button>
        </div>
      </div>

      {/* 运行时参数折叠区 */}
      <Collapsible
        open={runtimeExpanded}
        onOpenChange={setRuntimeExpanded}
        className="rounded-xl border border-border bg-card p-3"
      >
        <CollapsibleTrigger className="flex items-center justify-between w-full text-left font-medium text-foreground cursor-pointer">
          <div className="flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-brand-fg" />
            <span>{t("settings.mcp.runtimeTitle")}</span>
          </div>
          <ChevronDown
            className={`w-3.5 h-3.5 text-foreground-faint transition-transform ${
              runtimeExpanded ? "rotate-180" : ""
            }`}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-3 mt-2 border-t border-border-subtle grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-11 text-muted-foreground mb-1">
              {t("settings.mcp.runtimeTimeout")}
            </label>
            <input
              type="number"
              min="5"
              max="300"
              value={settings.mcpRuntime.defaultTimeoutSeconds}
              onChange={(e) =>
                updateMcpRuntime({ defaultTimeoutSeconds: Number(e.target.value) || 30 })
              }
              className="w-full p-2 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-11 text-muted-foreground mb-1">
              {t("settings.mcp.runtimePoolSize")}
            </label>
            <input
              type="number"
              min="1"
              max="20"
              value={settings.mcpRuntime.maxPoolSize}
              onChange={(e) =>
                updateMcpRuntime({ maxPoolSize: Number(e.target.value) || 5 })
              }
              className="w-full p-2 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-11 text-muted-foreground mb-1">
              {t("settings.mcp.runtimeRetries")}
            </label>
            <input
              type="number"
              min="0"
              max="5"
              value={settings.mcpRuntime.maxReconnectRetries}
              onChange={(e) =>
                updateMcpRuntime({ maxReconnectRetries: Number(e.target.value) || 3 })
              }
              className="w-full p-2 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
            />
          </div>
        </CollapsibleContent>
      </Collapsible>

      {/* 服务器列表 */}
      {loading ? (
        <div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
          <Spinner label={t("common.loading")} className="text-brand-fg" />
          <span>{t("settings.mcp.loading")}</span>
        </div>
      ) : servers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border-strong p-8 text-center bg-surface-sunken">
          <Puzzle className="w-8 h-8 text-foreground-faint mx-auto mb-2" />
          <p className="font-medium text-foreground mb-1">{t("settings.mcp.emptyTitle")}</p>
          <p className="text-foreground-subtle text-11 max-w-sm mx-auto mb-4">
            {t("settings.mcp.emptyDesc")}
          </p>
          <button
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid hover:bg-brand-solid-hover text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t("settings.mcp.emptyAction")}</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {servers.map((server) => {
            const isEnabled = server.enabled !== false;
            const isProbing = probingServerId === server.id;
            const hasProbeResult = probeResult?.serverId === server.id;

            return (
              <div
                key={server.id}
                className={`rounded-xl border transition-all ${
                  isEnabled
                    ? "border-border bg-card shadow-xs"
                    : "border-border-subtle bg-surface-sunken opacity-75"
                } p-3.5`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-foreground text-sm">
                        {server.name || server.id}
                      </span>
                      <span className="font-mono text-11 text-foreground-faint">
                        ({server.id})
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-2xs font-mono font-medium ${
                          server.transport === "stdio"
                            ? "bg-brand-soft-strong text-brand-fg-strong"
                            : "bg-sky-soft-strong text-sky-fg-strong"
                        }`}
                      >
                        {server.transport === "stdio" ? t("settings.mcp.badgeStdio") : t("settings.mcp.badgeHttp")}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-2xs font-medium ${
                          isEnabled
                            ? "bg-success-soft text-success-fg"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isEnabled ? "bg-success-solid" : "bg-foreground-faint"
                          }`}
                        />
                        {isEnabled ? t("settings.mcp.statusEnabled") : t("settings.mcp.statusDisabled")}
                      </span>
                    </div>

                    <div className="text-11 text-foreground-subtle font-mono truncate">
                      {server.transport === "stdio" ? (
                        <span>
                          {server.command} {(server.args || []).join(" ")}
                        </span>
                      ) : (
                        <span>{server.url}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      onClick={() => handleProbeExisting(server)}
                      disabled={isProbing}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border text-11 hover:bg-muted text-foreground-subtle cursor-pointer transition-colors"
                      title={t("settings.mcp.probeTitle")}
                    >
                      {isProbing ? (
                        <Spinner label={t("common.loading")} size="sm" className="size-3 text-brand-fg" />
                      ) : (
                        <Wrench className="w-3 h-3 text-brand-fg" />
                      )}
                      <span>{t("settings.mcp.probeButton")}</span>
                    </button>
                    <button
                      onClick={() => handleToggleEnable(server)}
                      className={`p-1.5 rounded-lg border border-border cursor-pointer transition-colors ${
                        isEnabled
                          ? "text-success-fg hover:bg-success-soft"
                          : "text-foreground-faint hover:bg-muted"
                      }`}
                      title={isEnabled ? t("settings.mcp.disableTitle") : t("settings.mcp.enableTitle")}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleOpenEdit(server)}
                      className="p-1.5 rounded-lg border border-border text-foreground-subtle hover:bg-muted cursor-pointer"
                      title={t("settings.mcp.editTitle")}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleDelete(server.id)}
                      aria-label={t("settings.mcp.deleteTitle")}
                      className="p-1.5 rounded-lg border border-border text-danger-fg hover:bg-danger-soft cursor-pointer"
                      title={t("settings.mcp.deleteTitle")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* 探活结果卡片 */}
                {hasProbeResult && (
                  <div className="mt-3 pt-3 border-t border-border-subtle">
                    {probeResult.ok ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-11">
                          <span className="flex items-center gap-1 text-success-fg font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {t("settings.mcp.probeOk", {
                              latencyMs: probeResult.latencyMs,
                              transport: probeResult.actualTransport
                                ? ` · ${probeResult.actualTransport === "streamable_http" ? "Streamable HTTP" : probeResult.actualTransport.toUpperCase()}`
                                : "",
                            })}
                          </span>
                          <span className="text-foreground-faint">
                            {t("settings.mcp.toolsCount", { count: probeResult.tools.length })}
                          </span>
                        </div>
                        {probeResult.tools.length > 0 && (
                          <div className="max-h-36 overflow-y-auto space-y-1.5 p-2 rounded-lg bg-surface-sunken border border-border-subtle">
                            {probeResult.tools.map((tool) => (
                              <div
                                key={tool.name}
                                className="flex items-start justify-between gap-2"
                              >
                                <span className="font-mono text-xs text-brand-fg font-medium">
                                  {tool.name}
                                </span>
                                <span className="text-11 text-foreground-faint truncate max-w-xs">
                                  {tool.description || t("settings.mcp.noDescription")}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="p-2.5 rounded-lg bg-danger-soft border border-danger-border flex items-start gap-2 text-danger-fg text-11">
                        <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        <div>
                          <p className="font-medium">{t("settings.mcp.probeFailedTitle")}</p>
                          <p className="font-mono text-2xs mt-0.5 text-danger-fg-strong">
                            {probeResult.error}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 注册 / 编辑弹窗 */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-2xl lg:max-w-3xl p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Puzzle className="w-4 h-4 text-brand-fg" />
              <span>
                {form.mode === "create"
                  ? t("settings.mcp.dialogCreateTitle")
                  : t("settings.mcp.dialogEditTitle", { name: form.name || form.id })}
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-1 text-xs max-h-[75vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-muted-foreground mb-1 font-medium">
                  {t("settings.mcp.idLabel")}
                </label>
                <input
                  type="text"
                  value={form.id}
                  disabled={form.mode === "edit"}
                  onChange={(e) => setForm({ ...form, id: e.target.value })}
                  placeholder={t("settings.mcp.idPlaceholder")}
                  className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-muted-foreground mb-1 font-medium">
                  {t("settings.mcp.nameLabel")}
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={t("settings.mcp.namePlaceholder")}
                  className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken text-xs"
                />
              </div>
            </div>

            {/* 传输协议单选 */}
            <fieldset>
              <legend className="block text-muted-foreground mb-1 font-medium">
                {t("settings.mcp.transportLegend")}
              </legend>
              <RadioGroup
                value={form.transport === "stdio" ? "stdio" : "sse"}
                onValueChange={(v) => setForm({ ...form, transport: v as "sse" | "stdio" })}
                className="grid grid-cols-2 gap-3"
              >
                <label className="flex items-center gap-2.5 p-3 rounded-xl border border-border cursor-pointer hover:bg-muted">
                  <RadioGroupItem value="sse" />
                  <div>
                    <div className="font-medium text-foreground">SSE / Streamable HTTP</div>
                    <div className="text-2xs text-foreground-faint">{t("settings.mcp.transportSseDesc")}</div>
                  </div>
                </label>
                <label className="flex items-center gap-2.5 p-3 rounded-xl border border-border cursor-pointer hover:bg-muted">
                  <RadioGroupItem value="stdio" />
                  <div>
                    <div className="font-medium text-foreground">{t("settings.mcp.transportStdio")}</div>
                    <div className="text-2xs text-foreground-faint">{t("settings.mcp.transportStdioDesc")}</div>
                  </div>
                </label>
              </RadioGroup>
            </fieldset>

            {/* HTTP / SSE 字段 */}
            {form.transport !== "stdio" ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-muted-foreground mb-1 font-medium">
                    {t("settings.mcp.urlLabel")}
                  </label>
                  <input
                    type="text"
                    value={form.url}
                    onChange={(e) => setForm({ ...form, url: e.target.value })}
                    placeholder={t("settings.mcp.urlPlaceholder")}
                    className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="mcp-headers-json"
                      className="block text-muted-foreground font-medium"
                    >
                      {t("settings.mcp.headersLabel")}
                    </label>
                    <div className="flex items-center gap-2">
                      {form.headersJson.trim() && (
                        <span
                          className={`text-2xs font-mono ${
                            (() => {
                              try {
                                const p = JSON.parse(form.headersJson);
                                return typeof p === "object" && p !== null && !Array.isArray(p)
                                  ? "text-success-fg"
                                  : "text-danger-fg";
                              } catch {
                                return "text-danger-fg";
                              }
                            })()
                          }`}
                        >
                          {(() => {
                            try {
                              const p = JSON.parse(form.headersJson);
                              if (typeof p === "object" && p !== null && !Array.isArray(p)) {
                                return t("settings.mcp.headersValid", {
                                count: Object.keys(p).length,
                              });
                              }
                              return t("settings.mcp.headersNotObject");
                            } catch {
                              return t("settings.mcp.headersSyntaxError");
                            }
                          })()}
                        </span>
                      )}
                      {form.headersJson.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            try {
                              const p = JSON.parse(form.headersJson);
                              setForm({ ...form, headersJson: JSON.stringify(p, null, 2) });
                            } catch {
                              toast.error(t("settings.mcp.beautifyFailed"));
                            }
                          }}
                          className="text-2xs text-brand-fg hover:underline cursor-pointer"
                        >
                          {t("settings.mcp.beautify")}
                        </button>
                      )}
                    </div>
                  </div>
                  <textarea
                    id="mcp-headers-json"
                    rows={4}
                    value={form.headersJson}
                    onChange={(e) => setForm({ ...form, headersJson: e.target.value })}
                    placeholder={`{\n  "Authorization": "Bearer <your-token>",\n  "X-API-Key": "secret-key"\n}`}
                    className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs leading-relaxed"
                  />
                  <p className="text-2xs text-foreground-faint mt-1">
                    {t("settings.mcp.headersHint")}
                  </p>
                </div>
              </div>
            ) : (
              /* Stdio 字段 */
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-1">
                    <label className="block text-muted-foreground mb-1 font-medium">
                      {t("settings.mcp.commandLabel")}
                    </label>
                    <input
                      type="text"
                      value={form.command}
                      onChange={(e) => setForm({ ...form, command: e.target.value })}
                      placeholder="npx / uvx / docker / python"
                      className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-muted-foreground mb-1 font-medium">
                      {t("settings.mcp.argsLabel")}
                    </label>
                    <input
                      type="text"
                      value={form.argsText}
                      onChange={(e) => setForm({ ...form, argsText: e.target.value })}
                      placeholder="-y @modelcontextprotocol/server-postgres postgresql://..."
                      className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-muted-foreground mb-1 font-medium">
                    {t("settings.mcp.cwdLabel")}
                  </label>
                  <input
                    type="text"
                    value={form.cwd}
                    onChange={(e) => setForm({ ...form, cwd: e.target.value })}
                    placeholder={t("settings.mcp.cwdPlaceholder")}
                    className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                  />
                </div>

                <div>
                  <label className="block text-muted-foreground mb-1 font-medium flex items-center justify-between">
                    <span>{t("settings.mcp.envLabel")}</span>
                    <span className="font-mono text-foreground-faint text-2xs">
                      {t("settings.mcp.envCount", {
                        count: form.envText.split("\n").filter((l) => l.includes("=")).length,
                      })}
                    </span>
                  </label>
                  <textarea
                    rows={3}
                    value={form.envText}
                    onChange={(e) => setForm({ ...form, envText: e.target.value })}
                    placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN=ghp_xxxx\nAPI_HOST=127.0.0.1\nDATABASE_URL=postgresql://..."}
                    className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs leading-relaxed"
                  />
                  <p className="text-2xs text-foreground-faint mt-1">
                    {t("settings.mcp.envHint")}
                  </p>
                </div>
              </div>
            )}

            {/* 高级选项 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-muted-foreground mb-1 font-medium">
                  {t("settings.mcp.timeoutLabel")}
                </label>
                <input
                  type="number"
                  min="5"
                  max="300"
                  value={form.timeoutSeconds}
                  onChange={(e) =>
                    setForm({ ...form, timeoutSeconds: Number(e.target.value) || 30 })
                  }
                  className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-muted-foreground mb-1 font-medium">
                  {t("settings.mcp.allowedToolsLabel")}
                </label>
                <input
                  type="text"
                  value={form.allowedToolsText}
                  onChange={(e) => setForm({ ...form, allowedToolsText: e.target.value })}
                  placeholder={t("settings.mcp.allowedToolsPlaceholder")}
                  className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs"
                />
              </div>
            </div>

            {/* 弹窗内探活与测试 */}
            <div className="pt-2 border-t border-border-subtle">
              <div className="flex items-center justify-between mb-2">
                <span className="text-11 text-muted-foreground">
                  {t("settings.mcp.probeBeforeSave")}
                </span>
                <button
                  type="button"
                  onClick={handleFormProbe}
                  disabled={formProbing}
                  className="flex items-center gap-1 px-3 py-1 rounded-lg border border-border bg-card hover:bg-muted text-xs font-medium cursor-pointer"
                >
                  {formProbing ? (
                    <Spinner label={t("common.loading")} size="sm" className="text-brand-fg" />
                  ) : (
                    <Wrench className="w-3.5 h-3.5 text-brand-fg" />
                  )}
                  <span>{t("settings.mcp.probeAndScan")}</span>
                </button>
              </div>

              {formProbeResult && (
                <div className="mt-2">
                  {formProbeResult.ok ? (
                    <div className="p-2.5 rounded-lg bg-success-soft border border-success-border text-success-fg text-11 space-y-1">
                      <div className="flex items-center justify-between font-medium">
                        <span className="flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {t("settings.mcp.formProbeOk", {
                            latencyMs: formProbeResult.latencyMs,
                            transport: formProbeResult.actualTransport
                              ? ` · ${formProbeResult.actualTransport === "streamable_http" ? "Streamable HTTP" : formProbeResult.actualTransport.toUpperCase()}`
                              : "",
                          })}
                        </span>
                        <span>
                          {t("settings.mcp.formToolsCount", {
                            count: formProbeResult.tools.length,
                          })}
                        </span>
                      </div>
                      {formProbeResult.tools.length > 0 && (
                        <div className="max-h-24 overflow-y-auto space-y-1 font-mono text-2xs text-success-fg-strong">
                          {formProbeResult.tools.map((tool) => (
                            <div key={tool.name}>• {tool.name}</div>
                          ))}
                        </div>
                      )}
                      {formProbeResult.instructions && (
                        // 可审计性（评审 Optional）：第三方使用说明将注入系统
                        // 提示——保存前明示给用户，不做黑盒
                        <div className="pt-1.5 border-t border-success-border/60 space-y-0.5">
                          <p className="text-2xs font-medium">
                            {t("settings.mcp.probeInstructionsTitle")}
                          </p>
                          <p className="whitespace-pre-wrap break-words text-2xs opacity-90 max-h-24 overflow-y-auto">
                            {formProbeResult.instructions}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-danger-soft border border-danger-border text-danger-fg text-11 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="font-medium">{t("settings.mcp.formProbeFailedTitle")}</p>
                        <p className="font-mono text-2xs text-danger-fg-strong">
                          {formProbeResult.error}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="gap-2 pt-2 border-t border-border-subtle">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={handleSaveForm}
              className="px-4 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid hover:bg-brand-solid-hover text-xs font-medium cursor-pointer"
            >
              {t("common.save")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={pendingDeleteId != null}
        onOpenChange={(v) => !v && !deleting && setPendingDeleteId(null)}
        tone="danger"
        title={t("settings.mcp.deleteTitle")}
        description={t("settings.mcp.deleteConfirm", { id: pendingDeleteId ?? "" })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        busy={deleting}
        onConfirm={confirmDelete}
      />
    </div>
  );
}

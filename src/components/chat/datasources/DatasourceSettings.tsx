"use client";

import React, { useRef, useState } from "react";
import {
  Database,
  FileSpreadsheet,
  Pencil,
  Plus,
  Power,
  Trash2,
  Upload,
} from "lucide-react";
import { Hint } from "@ginkgolab/components/ui/hint";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ginkgolab/components/ui/dialog";
import type {
  DataSourceDescriptor,
  SupportedDbType,
} from "@ginkgolab/datasources";
import { authHeaders } from "@/lib/auth";
import { toast } from "@ginkgolab/components/ui/toast";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { t, useLocale, type MessageKey } from "@/i18n";
import { useDatasources } from "./useDatasources";
import { FileSourcePanel } from "./FileSourcePanel";
import { SchemaCardStatus } from "./SchemaCardStatus";

type SourceKind = "db" | "file";

interface FormState {
  mode: "create" | "edit";
  id: string;
  name: string;
  kind: SourceKind;
  dbType: SupportedDbType;
  connectionString: string;
  connPreview: string;
}

const CLOSED_FORM: null = null;

/** 各 dbType 的连接串占位符词条键（渲染处 t() 取词，见方案 §3.1） */
const DB_CONNECTION_PLACEHOLDER_KEYS: Record<FormState["dbType"], MessageKey> = {
  postgres: "datasource.connPlaceholder.postgres",
  mysql: "datasource.connPlaceholder.mysql",
  sqlite: "datasource.connPlaceholder.sqlite",
  clickhouse: "datasource.connPlaceholder.clickhouse",
};

/**
 * 已知 dbType 的展示文案词条键。选项列表从能力包的 `SUPPORTED_DB_TYPES` 派生：
 * 能力包新增 dialect 时下拉自动出现（先用裸值兜底），架构守卫会催补正式 label，
 * 不再双处维护。
 */
const DB_TYPE_LABEL_KEYS: Record<SupportedDbType, MessageKey> = {
  postgres: "datasource.dbType.postgres",
  mysql: "datasource.dbType.mysql",
  sqlite: "datasource.dbType.sqlite",
  clickhouse: "datasource.dbType.clickhouse",
};

const DB_TYPE_OPTIONS = (Object.keys(DB_TYPE_LABEL_KEYS) as SupportedDbType[]).map(
  (value) => ({
    value,
    labelKey: DB_TYPE_LABEL_KEYS[value],
  })
);

function kindBadge(source: DataSourceDescriptor): string {
  if (source.kind === "file") return t("datasource.kind.file");
  if (source.kind === "db") {
    if (source.dbType === "mysql") return "MySQL";
    if (source.dbType === "sqlite") return "SQLite";
    if (source.dbType === "clickhouse") return "ClickHouse";
    return "PostgreSQL";
  }
  return t("datasource.kind.db");
}

function badgeClass(source: DataSourceDescriptor): string {
  if (source.kind === "db") {
    return "bg-sky-soft-strong text-sky-fg-strong";
  }
  return "bg-warning-soft-strong text-warning-fg-strong";
}

export interface DatasourceSettingsProps {
  /**
   * 当前应用是否声明了数据源能力（`requiresDataTools`）。
   * 仅用于**展示作用域提示**，不影响此 Tab 的可用性——数据源是平台全局资产，
   * 在任何应用下都可配置（配置结果对声明了能力的数据类应用生效）。
   */
  currentAppHasDataTools?: boolean;
  /** 当前应用名，用于提示文案 */
  currentAppName?: string;
}

export function DatasourceSettings({
  currentAppHasDataTools,
  currentAppName,
}: DatasourceSettingsProps) {
  const { t } = useLocale();
  const { sources, health, loading, refreshing, createSource, updateSource, removeSource } =
    useDatasources();
  const [form, setForm] = useState<FormState | typeof CLOSED_FORM>(CLOSED_FORM);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  /** 行内操作 pending：启停/删除涉及 PATCH/DELETE，秒级耗时必须有反馈 */
  const [pending, setPending] = useState<{
    id: string;
    action: "toggle" | "delete";
  } | null>(null);

  const handleFilesSelected = (files: File[]) => {
    setSelectedFiles((prev) => [...prev, ...files]);
    if (files.length > 0 && form) {
      const first = files[0];
      const baseName = first.name.replace(/\.[^/.]+$/, "");
      const safeId = baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      setForm((curr) => {
        if (!curr) return curr;
        return {
          ...curr,
          name: curr.name || baseName,
          id: curr.id || (safeId ? `file-${safeId}` : `file-${Date.now().toString(36)}`),
        };
      });
    }
  };

  const openCreate = () => {
    setErrors([]);
    setSelectedFiles([]);
    setDragOver(false);
    setForm({
      mode: "create",
      id: "",
      name: "",
      kind: "db",
      dbType: "postgres",
      connectionString: "",
      connPreview: "",
    });
  };

  const openEdit = (s: DataSourceDescriptor) => {
    setErrors([]);
    const maskedConn = s.kind === "db" ? (s.maskedConnectionString ?? "") : "";
    setForm({
      mode: "edit",
      id: s.id,
      name: s.name,
      kind: s.kind,
      dbType: s.dbType ?? "postgres",
      // db 连接串支持回显已配置的连接串（含脱敏串），方便查看与编辑
      connectionString: maskedConn,
      connPreview: maskedConn,
    });
  };

  const closeForm = () => {
    setForm(CLOSED_FORM);
    setErrors([]);
    setSelectedFiles([]);
    setDragOver(false);
    setSaving(false);
  };

  const submit = async () => {
    if (!form || saving) return;
    setSaving(true);
    try {
      if (form.mode === "create") {
        const body: Record<string, unknown> = {
          id: form.id.trim(),
          name: form.name.trim(),
          kind: form.kind,
        };
        if (form.kind === "db") {
          body.dbType = form.dbType;
          body.connectionString = form.connectionString.trim();
        }
        // file：若选择了文件，创建完成后立即上传
        const result = await createSource(body);
        if (result.ok) {
          if (form.kind === "file" && selectedFiles.length > 0) {
            try {
              const formData = new FormData();
              for (const f of selectedFiles) formData.append("files", f);
              const uploadRes = await fetch(`/api/datasources/${body.id}/file`, {
                method: "POST",
                headers: { ...authHeaders() },
                body: formData,
              });
              if (!uploadRes.ok) {
                const errBody = (await uploadRes.json().catch(() => null)) as {
                  error?: string;
                } | null;
                setErrors([
                  errBody?.error ?? t("datasource.error.uploadAfterCreate"),
                ]);
                setSaving(false);
                return;
              }
            } catch (err) {
              setErrors([err instanceof Error ? err.message : t("datasource.error.uploadFailed")]);
              setSaving(false);
              return;
            }
          }
          closeForm();
        } else {
          setErrors(result.errors ?? [t("datasource.error.createFailed")]);
        }
        return;
      }

      // 编辑模式：
      // - db: 若连接串未修改（仍等于初始回显值）或留空，则不提交 connectionString，保留服务端凭证；若修改且含 *** 则拦截
      const patch: Record<string, unknown> = { name: form.name.trim() };
      if (form.kind === "db") {
        patch.dbType = form.dbType;
        const conn = form.connectionString.trim();
        const originalConn = form.connPreview.trim();
        if (conn && conn !== originalConn) {
          if (conn.includes("***")) {
            setErrors([t("datasource.error.maskedConnection")]);
            return;
          }
          patch.connectionString = conn;
        }
      }

      const result = await updateSource(form.id, patch);
      if (result.ok) closeForm();
      else setErrors(result.errors ?? [t("datasource.error.updateFailed")]);
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (s: DataSourceDescriptor) => {
    setPending({ id: s.id, action: "toggle" });
    try {
      await updateSource(s.id, { enabled: !(s.enabled !== false) });
    } finally {
      setPending(null);
    }
  };

  const remove = async (id: string) => {
    setPending({ id, action: "delete" });
    try {
      await removeSource(id);
    } catch (err) {
      toast(err instanceof Error ? err.message : t("datasource.error.deleteFailed"), "error");
    } finally {
      setPending(null);
    }
  };

  const inputClass =
    "w-full p-2.5 rounded-lg border border-border bg-surface-sunken font-mono text-xs focus:outline-none focus:ring-1 focus:ring-border-strong";
  const labelClass = "block text-muted-foreground mb-1 font-medium text-xs";

  return (
    <div className="space-y-4 text-xs">
      {/* 作用域提示：数据源是平台全局资产；当前应用是否声明了消费能力由应用声明驱动 */}
      <div
        className={`flex items-start gap-2 p-2.5 rounded-lg border text-11 ${
          currentAppHasDataTools
            ? "bg-success-soft/40 border-success-border text-success-fg"
            : "bg-brand-soft/40 border-brand-border text-brand-fg"
        }`}
        data-testid="datasource-scope-hint"
      >
        <Database className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        {currentAppHasDataTools ? (
          <span>
            <b>{t("datasource.scope.global")}</b>
            {currentAppName
              ? t("datasource.scope.declaredNamed", { name: currentAppName })
              : t("datasource.scope.declared")}
            {t("datasource.scope.declaredSuffix")}
          </span>
        ) : (
          <span>
            <b>{t("datasource.scope.global")}</b>
            {currentAppName
              ? t("datasource.scope.undeclaredNamed", { name: currentAppName })
              : t("datasource.scope.undeclared")}
            {t("datasource.scope.undeclaredSuffix")}
          </span>
        )}
      </div>

      {/* 源列表 */}
      <div className="space-y-2">
        {loading && sources.length === 0 && (
          <div className="text-11 text-foreground-faint">{t("datasource.loading")}</div>
        )}
        {refreshing && sources.length > 0 && (
          <div className="text-2xs text-foreground-faint flex items-center gap-1">
            <Spinner label={t("common.loading")} size="sm" className="size-3" />
            <span>{t("datasource.checkingHealth")}</span>
          </div>
        )}
        {sources.map((s) => {
          const h = health[s.id];
          const enabled = s.enabled !== false;
          const busy = pending?.id === s.id;
          const busyToggle = busy && pending.action === "toggle";
          const busyDelete = busy && pending.action === "delete";
          return (
            <div
              key={s.id}
              className="border border-border rounded-lg px-3 py-2 space-y-2"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    h === undefined
                      ? "bg-surface-raised"
                      : h.ok
                        ? "bg-success-solid"
                        : "bg-danger-solid"
                  }`}
                  title={h?.error || ""}
                />
                <span className="flex-1 truncate text-foreground-subtle">
                  {s.name}
                </span>
                <span
                  className={`text-2xs px-2 py-0.5 rounded font-medium shrink-0 ${badgeClass(s)}`}
                >
                  {kindBadge(s)}
                </span>
                <span className="text-foreground-faint font-mono text-2xs shrink-0">
                  {h === undefined ? "..." : h.ok ? `${h.latencyMs}ms` : t("datasource.health.error")}
                </span>
                <button
                  type="button"
                  onClick={() => void toggleEnabled(s)}
                  disabled={busy}
                  aria-busy={busyToggle}
                  aria-label={t("datasource.toggleAria", { name: s.id })}
                  title={enabled ? t("datasource.disable") : t("datasource.enable")}
                  className={`p-1 rounded transition-colors ${
                    enabled
                      ? "text-success-fg hover:bg-muted"
                      : "text-foreground-faint hover:bg-muted"
                  }`}
                >
                  {busyToggle ? (
                    <Spinner label={t("common.loading")} size="sm" />
                  ) : (
                    <Power className="w-3.5 h-3.5" />
                  )}
                </button>
                <Hint label={t("common.edit")}>
                  <button
                    type="button"
                    onClick={() => openEdit(s)}
                    disabled={busy}
                    aria-label={t("datasource.editAria", { name: s.id })}
                    className="p-1 rounded text-foreground-faint hover:text-foreground-subtle hover:bg-muted disabled:opacity-50"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </Hint>
                <Hint label={t("common.delete")}>
                  <button
                    type="button"
                    onClick={() => void remove(s.id)}
                    disabled={busy}
                    aria-busy={busyDelete}
                    aria-label={t("datasource.deleteAria", { name: s.id })}
                    className="p-1 rounded text-foreground-faint hover:text-danger-fg hover:bg-muted disabled:opacity-50"
                  >
                    {busyDelete ? (
                      <Spinner label={t("common.loading")} size="sm" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </Hint>
              </div>

              {s.kind === "file" && <FileSourcePanel sourceId={s.id} />}
              <SchemaCardStatus sourceId={s.id} />
            </div>
          );
        })}
      </div>

      {/* 添加按钮 */}
      <button
        type="button"
        onClick={openCreate}
        className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg border border-dashed border-border-strong text-muted-foreground hover:bg-surface-sunken transition-colors"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>{t("datasource.add")}</span>
      </button>

      {/* 弹窗编辑 / 创建表单 */}
      {form && (
        <Dialog open onOpenChange={(open) => !open && closeForm()}>
          <DialogContent
            className="max-w-lg sm:max-w-lg p-5 flex flex-col gap-4 overflow-hidden z-[60]"
            overlayClassName="z-[60] bg-black/40 backdrop-blur-xs"
          >
            <DialogHeader>
              <DialogTitle className="font-bold text-sm text-foreground">
                {form.mode === "create"
                  ? t("datasource.add")
                  : t("datasource.editTitle", { name: form.name || form.id })}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {form.mode === "create" ? t("datasource.createDesc") : t("datasource.editDesc")}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3.5 max-h-[60vh] overflow-y-auto pr-1 text-xs">
              {form.mode === "create" && (
                <div className="grid grid-cols-2 gap-2">
                  <label
                    htmlFor="ds-kind-db"
                    className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-surface-sunken cursor-pointer hover:border-border-strong transition-colors"
                  >
                    <input
                      id="ds-kind-db"
                      type="radio"
                      name="ds-kind"
                      checked={form.kind === "db"}
                      onChange={() => setForm({ ...form, kind: "db" })}
                    />
                    <span className="font-medium text-foreground-subtle">{t("datasource.kindDb")}</span>
                  </label>
                  <label
                    htmlFor="ds-kind-file"
                    className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-surface-sunken cursor-pointer hover:border-border-strong transition-colors"
                  >
                    <input
                      id="ds-kind-file"
                      type="radio"
                      name="ds-kind"
                      checked={form.kind === "file"}
                      onChange={() => setForm({ ...form, kind: "file" })}
                    />
                    <span className="font-medium text-foreground-subtle">{t("datasource.kindFile")}</span>
                  </label>
                </div>
              )}

              {form.mode === "create" && (
                <div>
                  <label htmlFor="ds-id" className={labelClass}>
                    {t("datasource.idLabel")}
                  </label>
                  <input
                    id="ds-id"
                    type="text"
                    value={form.id}
                    onChange={(e) => setForm({ ...form, id: e.target.value })}
                    placeholder="mysql-orders / crm-db"
                    className={inputClass}
                  />
                </div>
              )}

              <div>
                <label htmlFor="ds-name" className={labelClass}>
                  {t("datasource.nameLabel")}
                </label>
                <input
                  id="ds-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={t("datasource.namePlaceholder")}
                  className={inputClass}
                />
              </div>

              {form.kind === "db" && (
                <>
                  <div>
                    <label htmlFor="ds-dbtype" className={labelClass}>
                      {t("datasource.dbTypeLabel")}
                    </label>
                    <select
                      id="ds-dbtype"
                      name="ds-dbtype"
                      value={form.dbType}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          dbType: e.target.value as FormState["dbType"],
                        })
                      }
                      className="w-full p-2.5 rounded-lg border border-border bg-surface-sunken text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-border-strong cursor-pointer"
                    >
                      {DB_TYPE_OPTIONS.map(({ value, labelKey }) => (
                        <option key={value} value={value}>
                          {t(labelKey)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ds-conn" className={labelClass}>
                      {form.dbType === "sqlite"
                        ? t("datasource.connLabelSqlite")
                        : t("datasource.connLabel")}
                    </label>
                    <input
                      id="ds-conn"
                      type="password"
                      autoComplete="off"
                      value={form.connectionString}
                      onChange={(e) =>
                        setForm({ ...form, connectionString: e.target.value })
                      }
                      placeholder={
                        form.mode === "edit" && form.connPreview
                          ? t("datasource.connPlaceholderKeep", { conn: form.connPreview })
                          : t(DB_CONNECTION_PLACEHOLDER_KEYS[form.dbType] ?? "datasource.connPlaceholder.postgres")
                      }
                      className={inputClass}
                    />
                  </div>
                  <div className="text-11 text-foreground-faint flex items-center gap-1.5 pt-0.5">
                    <Database className="w-3.5 h-3.5 shrink-0" />
                    <span>{t("datasource.dbReadonlyHint")}</span>
                  </div>
                </>
              )}

              {form.kind === "file" && (
                <div className="space-y-3">
                  {form.mode === "edit" ? (
                    <div className="border border-border rounded-lg p-3 bg-surface-sunken space-y-2">
                      <div className="text-xs font-medium text-foreground">{t("datasource.fileManageTitle")}</div>
                      <FileSourcePanel sourceId={form.id} />
                    </div>
                  ) : (
                    <div>
                      <div className={labelClass}>
                        {t("datasource.filePickLabel")}
                      </div>
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOver(true);
                        }}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDragOver(false);
                          if (e.dataTransfer.files?.length) {
                            handleFilesSelected(Array.from(e.dataTransfer.files));
                          }
                        }}
                        onClick={() => fileInputRef.current?.click()}
                        className={`border-2 border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors ${
                          dragOver
                            ? "border-primary bg-primary/5"
                            : "border-border hover:border-border-strong bg-surface-sunken"
                        }`}
                      >
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          accept=".csv,.tsv,.xlsx,.xls,.parquet,.json"
                          className="hidden"
                          onChange={(e) => {
                            if (e.target.files?.length) {
                              handleFilesSelected(Array.from(e.target.files));
                            }
                          }}
                        />
                        <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
                          <Upload className="w-5 h-5 text-foreground-faint" />
                          <span className="text-xs font-medium text-foreground">
                            {t("datasource.dropzone.title")}
                          </span>
                          <span className="text-11 text-foreground-faint">
                            {t("datasource.dropzone.hint")}
                          </span>
                        </div>
                      </div>

                      {selectedFiles.length > 0 && (
                        <div className="mt-2.5 space-y-1.5">
                          <div className="text-11 font-medium text-foreground-subtle">
                            {t("datasource.selectedFiles", { count: selectedFiles.length })}
                          </div>
                          <div className="max-h-28 overflow-y-auto space-y-1">
                            {selectedFiles.map((file, idx) => (
                              <div
                                key={`${file.name}-${idx}`}
                                className="flex items-center justify-between p-2 rounded bg-card border border-border text-11"
                              >
                                <div className="flex items-center gap-1.5 truncate">
                                  <FileSpreadsheet className="w-3.5 h-3.5 text-success-fg shrink-0" />
                                  <span className="truncate text-foreground">{file.name}</span>
                                  <span className="text-foreground-faint shrink-0">
                                    ({(file.size / 1024).toFixed(1)} KB)
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedFiles((prev) =>
                                      prev.filter((_, i) => i !== idx)
                                    );
                                  }}
                                  className="text-foreground-faint hover:text-danger-fg ml-2 shrink-0 p-0.5"
                                  title={t("datasource.removeFile")}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="text-11 text-foreground-faint flex items-center gap-1.5 pt-1.5">
                        <Database className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {t("datasource.fileEngineHint")}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {errors.length > 0 && (
                <div className="text-11 text-danger-fg space-y-1 p-2 rounded-lg bg-danger-soft border border-danger-border">
                  {errors.map((e) => (
                    <div key={e}>· {e}</div>
                  ))}
                </div>
              )}
            </div>

            <DialogFooter className="flex justify-end gap-2 pt-2 border-t border-border-subtle">
              <button
                type="button"
                onClick={closeForm}
                className="px-3 py-1.5 rounded-lg border border-border text-xs hover:bg-muted"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={saving}
                className="px-4 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid text-xs font-medium hover:bg-brand-solid-hover shadow-xs disabled:opacity-50 flex items-center gap-1"
              >
                {saving && <Spinner label={t("common.loading")} size="sm" className="size-3" />}
                <span>{t("common.save")}</span>
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

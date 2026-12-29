"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { FileSpreadsheet, Upload } from "lucide-react";
import type { FileSourceManifest } from "@ginkgolab/datasources";
import { authHeaders } from "@/lib/auth";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { useLocale } from "@/i18n";
import { useDatasourceList } from "./useDatasources";

/** 模块级 fetch：effect 与上传后复用；失败静默为 null（面板显示「尚未上传」） */
async function fetchManifest(
  sourceId: string
): Promise<FileSourceManifest | null> {
  try {
    const res = await fetch(`/api/datasources/${sourceId}/file`, {
      headers: { ...authHeaders() },
    });
    const body = (await res.json()) as {
      manifest?: FileSourceManifest | null;
    };
    return body.manifest ?? null;
  } catch {
    return null;
  }
}

/**
 * 文件源上传面板：manifest 展示 + CSV/Excel/Parquet/JSON 上传（完全覆盖语义）。
 * 注意上传请求不能带 Content-Type: application/json，
 * multipart boundary 由 fetch 自动设置，仅透传鉴权头。
 */
export function FileSourcePanel({ sourceId }: { sourceId: string }) {
  const { t } = useLocale();
  // 上传成功后经 hook 广播刷新列表健康状态（与同面板其它变更同语义）
  const { refresh } = useDatasourceList();
  const [manifest, setManifest] = useState<FileSourceManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // 初始加载：setState 只发生在 promise 回调中（与 useDatasourceList 同模式）
  useEffect(() => {
    let cancelled = false;
    fetchManifest(sourceId).then((m) => {
      if (cancelled) return;
      setManifest(m);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [sourceId]);

  const upload = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setUploading(true);
      setError(null);
      try {
        const form = new FormData();
        for (const f of list) form.append("files", f);
        const res = await fetch(`/api/datasources/${sourceId}/file`, {
          method: "POST",
          headers: { ...authHeaders() },
          body: form,
        });
        const body = (await res.json().catch(() => null)) as {
          manifest?: FileSourceManifest;
          error?: string;
        } | null;
        if (res.status === 201 && body?.manifest) {
          setManifest(body.manifest);
          void refresh();
        } else {
          setError(body?.error ?? t("datasource.file.uploadFailedHttp", { status: res.status }));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t("datasource.file.uploadFailed"));
      } finally {
        setUploading(false);
        if (inputRef.current) inputRef.current.value = "";
      }
    },
    [sourceId, refresh, t]
  );

  return (
    <div className="space-y-2">
      {/* 已灌表清单 */}
      {loading ? (
        <div className="text-2xs text-foreground-faint flex items-center gap-1">
          <Spinner label={t("common.loading")} size="sm" className="size-3" />
          <span>{t("datasource.file.loading")}</span>
        </div>
      ) : manifest && manifest.tables.length > 0 ? (
        <div className="space-y-1">
          {manifest.tables.map((tbl) => (
            <div
              key={tbl.table}
              className="flex items-center gap-1.5 text-2xs text-muted-foreground"
            >
              <FileSpreadsheet className="w-3 h-3 shrink-0 text-success-fg" />
              <span className="font-mono font-medium text-foreground-subtle">
                {tbl.table}
              </span>
              <span>
                {t("datasource.file.tableMeta", { rows: tbl.rowCount, cols: tbl.columns.length })}
                {tbl.sheet ? t("datasource.file.tableSheet", { name: tbl.sheet }) : ""}
              </span>
            </div>
          ))}
          <div className="text-2xs text-foreground-faint">
            {manifest.files.map((f) => f.name).join(t("datasource.file.listSep"))} ·{" "}
            {new Date(manifest.ingestedAt).toLocaleString()}
          </div>
        </div>
      ) : (
        <div className="text-2xs text-foreground-faint">{t("datasource.file.empty")}</div>
      )}

      {/* 上传区（点击选择或拖入） */}
      <div
        role="button"
        tabIndex={0}
        aria-label={t("datasource.file.uploadAria", { name: sourceId })}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void upload(e.dataTransfer.files);
        }}
        className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border border-dashed text-2xs transition-colors cursor-pointer ${
          dragOver
            ? "border-brand-border-strong bg-brand-soft text-brand-fg"
            : "border-border-strong text-muted-foreground hover:bg-surface-sunken"
        }`}
      >
        {uploading ? (
          <>
            <Spinner label={t("common.loading")} size="sm" className="size-3" />
            <span>{t("datasource.file.uploading")}</span>
          </>
        ) : (
          <>
            <Upload className="w-3 h-3" />
            <span>
              {manifest ? t("datasource.file.reupload") : t("datasource.file.uploadHint")}
            </span>
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.xlsx,.parquet,.json,.ndjson"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void upload(e.target.files);
          }}
        />
      </div>

      {error && (
        <div className="text-2xs text-danger-fg">
          · {error}
        </div>
      )}
    </div>
  );
}

"use client";

/**
 * 宿主内置通用文件产物工作台。
 *
 * 兜底渲染位：应用声明了工作台插槽但无 WorkspaceComponent（hasWorkspace + clientEntry
 * 但未提供 WorkspaceComponent 时（典型场景：npm 安装的第三方应用，客户端组件
 * 不可序列化无法投影），由本组件接管——文件列表经 /api/workspace 只读投影，
 * .html 以 iframe srcdoc 放映，二进制走 raw=true 下载通道。
 * 零应用领域语义：不感知任何具体应用的产物类型。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  File,
  FileText,
  FolderOpen,
  RefreshCw,
  Download,
  Maximize2,
  Minimize2,
  X,
} from "lucide-react";
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";
import { useLocale } from "@/i18n";

interface WorkspaceFileItem {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  updatedAt?: number;
}

function formatSize(bytes?: number): string {
  if (typeof bytes !== "number" || Number.isNaN(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesWorkbenchPanel({
  onClose,
  sessionId,
  appId,
  isStreaming,
  isExpanded,
  onToggleExpand,
  workspaceTitle,
  request,
}: AppWorkspaceProps & { workspaceTitle?: string }) {
  const { t } = useLocale();
  const sid = typeof sessionId === "string" ? sessionId : "default";
  const app = typeof appId === "string" ? appId : "app";
  const fetcher = request ?? fetch;

  const [files, setFiles] = useState<WorkspaceFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [content, setContent] = useState<string>("");
  const [contentIsBinary, setContentIsBinary] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);

  const fileOnlyList = useMemo(
    () =>
      files
        .filter((f) => f.type === "file")
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [files]
  );

  // 读取选中文件内容（宿主薄壳已做路径安全归一）
  const fetchContent = useCallback(
    async (target: string | null) => {
      await Promise.resolve();
      if (!target) {
        setContent("");
        setContentIsBinary(false);
        return;
      }
      try {
        setContentLoading(true);
        const res = await fetcher(
          `/api/workspace?appId=${encodeURIComponent(app)}&sessionId=${encodeURIComponent(sid)}&filePath=${encodeURIComponent(target)}`
        );
        const data = res.ok ? await res.json() : null;
        if (data && typeof data.content === "string") {
          setContent(data.content);
          setContentIsBinary(Boolean(data.isBinary));
        }
      } catch (err) {
        console.error("[FilesWorkbenchPanel] 读取文件失败:", err);
      } finally {
        setContentLoading(false);
      }
    },
    [app, sid, fetcher]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await fetchContent(selectedPath);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPath, fetchContent]);

  const fetchFiles = useCallback(async () => {
    await Promise.resolve();
    try {
      setLoading(true);
      const res = await fetcher(
        `/api/workspace?appId=${encodeURIComponent(app)}&sessionId=${encodeURIComponent(sid)}`
      );
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data.files) ? (data.files as WorkspaceFileItem[]) : [];
      setFiles(list);
      // 解析选中项并同步重取内容（刷新按钮同时刷新列表与预览，避免旧内容残留）
      const resolved = (() => {
        const current = selectedPath;
        if (current && list.some((f) => f.type === "file" && f.path === current)) {
          return current;
        }
        return list.find((f) => f.type === "file")?.path ?? null;
      })();
      setSelectedPath(resolved);
      await fetchContent(resolved);
    } catch (err) {
      console.error("[FilesWorkbenchPanel] 加载文件列表失败:", err);
    } finally {
      setLoading(false);
    }
  }, [app, sid, selectedPath, fetchContent, fetcher]);

  // 初始化加载
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await fetchFiles();
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchFiles]);

  // 流式完成瞬间（isStreaming true -> false）自动对账刷新（agent 刚写完产物）
  const prevStreamingRef = useRef(Boolean(isStreaming));
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled && prevStreamingRef.current && !isStreaming) {
        await fetchFiles();
      }
      prevStreamingRef.current = Boolean(isStreaming);
    })();
    return () => {
      cancelled = true;
    };
  }, [isStreaming, fetchFiles]);


  const isHtml = selectedPath?.toLowerCase().endsWith(".html") ?? false;
  const downloadUrl = selectedPath
    ? `/api/workspace?appId=${encodeURIComponent(app)}&sessionId=${encodeURIComponent(sid)}&filePath=${encodeURIComponent(selectedPath)}&raw=true`
    : null;
  const selectedItem = fileOnlyList.find((f) => f.path === selectedPath) ?? null;
  // 下载文案的通用兜底名（无选中记录时用词条，不留裸中文字面量）
  const selectedName = selectedItem?.name ?? t("workbench.fileFallback");

  return (
    <div className="flex flex-col h-full bg-card border-l border-border select-none min-w-0">
      {/* 顶部工具栏 */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/40 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FolderOpen className="w-4 h-4 text-brand-fg shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate">
            {workspaceTitle || t("workbench.defaultTitle")}
          </span>
          {fileOnlyList.length > 0 && (
            <span className="text-2xs bg-muted px-1.5 rounded-full text-foreground-subtle shrink-0">
              {t("workbench.fileCount", { count: fileOnlyList.length })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {downloadUrl && (
            <a
              href={downloadUrl}
              download
              className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
              title={t("workbench.downloadNamed", { name: selectedName })}
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          )}
          <button
            type="button"
            onClick={() => void fetchFiles()}
            disabled={loading}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
            title={t("workbench.refresh")}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
              title={isExpanded ? t("workbench.restore") : t("workbench.maximize")}
            >
              {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-foreground-subtle hover:text-foreground hover:bg-muted rounded-md transition-colors"
            title={t("workbench.close")}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* 左侧文件列表 */}
        <div className="w-56 border-r border-border flex flex-col bg-muted/20 shrink-0">
          <div className="px-3 py-2 text-11 font-medium text-foreground-subtle uppercase tracking-wider border-b border-border">
            {t("workbench.filesTitle")}
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {fileOnlyList.length === 0 ? (
              <div className="text-center py-8 text-xs text-foreground-subtle px-2">
                {t("workbench.emptyFiles")}
              </div>
            ) : (
              fileOnlyList.map((item) => {
                const isSelected = item.path === selectedPath;
                return (
                  <div
                    key={item.path}
                    onClick={() => setSelectedPath(item.path)}
                    className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-brand-soft text-brand-fg font-medium"
                        : "hover:bg-muted text-foreground-subtle hover:text-foreground"
                    }`}
                    title={item.path}
                  >
                    {/\.(md|txt)$/i.test(item.path) ? (
                      <FileText className="w-3.5 h-3.5 text-brand-fg shrink-0" />
                    ) : (
                      <File className="w-3.5 h-3.5 text-foreground-faint shrink-0" />
                    )}
                    <span className="truncate">{item.path}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 右侧预览 */}
        <div className="flex-1 flex flex-col min-w-0 bg-card overflow-hidden">
          {selectedPath ? (
            <>
              <div className="px-4 py-2 border-b border-border bg-muted/10 flex items-center justify-between text-xs text-foreground-subtle">
                <span className="font-mono text-foreground font-medium truncate">
                  {selectedPath}
                </span>
                {selectedItem?.size !== undefined && (
                  <span className="shrink-0">{formatSize(selectedItem.size)}</span>
                )}
              </div>
              <div className="flex-1 min-h-0 overflow-hidden bg-surface-sunken">
                {contentLoading ? (
                  <div className="flex items-center justify-center h-full text-xs text-foreground-subtle">
                    {t("workbench.loadingContent")}
                  </div>
                ) : contentIsBinary ? (
                  <div className="flex flex-col items-center justify-center h-full p-8 text-center">
                    <File className="w-12 h-12 stroke-[1.2] mb-3 text-foreground-faint" />
                    <p className="text-sm font-medium text-foreground mb-1">{t("workbench.binaryTitle")}</p>
                    <p className="text-xs max-w-sm text-foreground-subtle mb-3">
                      {t("workbench.binaryDesc")}
                    </p>
                    {downloadUrl && (
                      <a
                        href={downloadUrl}
                        download
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-solid text-brand-on-solid text-xs font-medium hover:opacity-90"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {t("workbench.downloadNamed", { name: selectedName })}
                      </a>
                    )}
                  </div>
                ) : isHtml && content ? (
                  <iframe
                    key={`${selectedPath}-${content.length}`}
                    title={t("workbench.previewNamed", { name: selectedItem?.name ?? selectedPath })}
                    srcDoc={content}
                    sandbox="allow-scripts"
                    className="w-full h-full border-0"
                  />
                ) : (
                  <div className="h-full overflow-auto text-xs text-foreground leading-relaxed">
                    <pre className="p-4 whitespace-pre-wrap break-all font-mono leading-5">
                      <code>{content}</code>
                    </pre>
                  </div>
                )}
              </div>
              <div className="px-4 py-1.5 border-t border-border bg-muted/10 text-11 text-foreground-faint">
                {t("workbench.readonlyNote")}
              </div>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-foreground-subtle">
              <FolderOpen className="w-12 h-12 stroke-[1.2] mb-3 text-foreground-faint" />
              <p className="text-sm font-medium text-foreground mb-1">{t("workbench.ready")}</p>
              <p className="text-xs max-w-sm text-foreground-subtle">
                {t("workbench.readyDesc")}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

"use client";

/**
 * 预览 Tab：L4 活预览（HyperFrames Studio 实时可交互预览）。
 * 形态为**独立窗口**（跨源嵌入受 Studio 安全策略限制，不走 iframe）：
 * 链接由服务端动作网关产出（会话级状态目录隔离，fragment 即本会话工程），
 * 客户端不做二次改写。
 */
export function PreviewPanel({
  previewUrl,
  previewLoading,
  error,
  onLoad,
  onStop,
  onCopy,
  copied,
}: {
  previewUrl: string | null;
  previewLoading: boolean;
  error: string | null;
  onLoad: () => void;
  onStop: () => void;
  onCopy: () => void;
  copied: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 h-full">
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-foreground-subtle">
          L4 活预览：HyperFrames Studio 实时可交互预览（独立窗口形态——跨源嵌入受其安全策略限制）。工程改动后点「刷新链接」获取最新入口。
        </span>
        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onLoad}
            disabled={previewLoading}
            className="px-2.5 py-1 rounded-md border border-border text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40 text-[11px]"
          >
            {previewLoading ? "启动中…" : previewUrl ? "刷新链接" : "启动预览"}
          </button>
          {previewUrl && (
            <button
              type="button"
              onClick={onStop}
              className="px-2.5 py-1 rounded-md border border-border text-foreground-subtle hover:text-foreground hover:bg-muted transition-colors text-[11px]"
            >
              停止预览
            </button>
          )}
        </span>
      </div>
      {error && <div className="text-danger-fg text-xs">{error}</div>}
      {previewUrl ? (
        <div className="rounded-md border border-border bg-muted/30 px-4 py-4 space-y-3">
          <div className="text-foreground font-medium text-sm">预览服务运行中</div>
          <div className="font-mono text-[11px] text-foreground-subtle truncate">{previewUrl}</div>
          <div className="flex items-center gap-2 pt-1">
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener"
              className="px-3 py-1.5 rounded-md bg-foreground text-background text-xs font-medium hover:opacity-90 transition-opacity"
            >
              在新窗口打开实时预览
            </a>
            <button
              type="button"
              onClick={onCopy}
              className="px-3 py-1.5 rounded-md border border-border text-foreground-subtle hover:text-foreground transition-colors text-xs"
            >
              {copied ? "已复制" : "复制链接"}
            </button>
          </div>
          <div className="text-[11px] text-foreground-subtle">
            实时预览在独立窗口体验最佳（完整 Studio 编辑器：拖动时间线、逐帧检查、改文案即刻刷新）。工程改动后回到对话继续，或点「刷新链接」查看最新状态。
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-foreground-subtle rounded-md border border-border bg-muted/30 px-4 text-center">
          {previewLoading
            ? "预览服务启动中（首次需编译工程，约数秒）…"
            : "点「启动预览」在新窗口打开实时可交互预览（HyperFrames Studio）"}
        </div>
      )}
    </div>
  );
}

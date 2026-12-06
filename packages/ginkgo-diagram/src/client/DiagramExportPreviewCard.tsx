"use client";

/**
 * diagram_export 的对话流内嵌图片卡（能力包通用组件——与 DiagramToolPreviewCard 同构）。
 *
 * 渲染安全（Stored-XSS 防线，单点收敛在本包）：
 *   - 位图（png 等）：直接 `<img src={previewUrl}&raw=true>`——服务端
 *     `/api/workspace` 的 raw 分支按 image/png 输出二进制（浏览器截图预览同款通路）；
 *   - SVG：服务端刻意不提供 image/svg+xml 内联类型（Stored-XSS 防线，raw 分支
 *     回落 octet-stream），改走 JSON `content` 文本通道拉原文后 encodeURIComponent
 *     成 dataUri 交 `<img>`——img 上下文不执行 SVG 脚本，与 ArtifactViewer 同款安全模式；
 *   - 禁止 dangerouslySetInnerHTML 注入未清洗 SVG。
 *   - 无 previewUrl（会话无 ID）或加载失败：展示 outputPath，引导右侧工作台查看。
 */

import { useEffect, useState } from "react";

/** 宿主传入的工具状态最小结构（应用包禁止 import 宿主 `@/`） */
interface ToolInvocationLike {
  toolName?: string;
  state?: "call" | "result" | "partial-call";
  result?: unknown;
}

interface DiagramExportResultShape {
  ok?: boolean;
  format?: string;
  outputPath?: string;
  bytes?: number;
  previewUrl?: string;
}

function asExportResult(result: unknown): DiagramExportResultShape | null {
  if (typeof result !== "object" || result === null) return null;
  const candidate = result as DiagramExportResultShape;
  if (candidate.ok !== true || typeof candidate.outputPath !== "string") return null;
  return candidate;
}

/** 服务端 raw 分支放行的位图 MIME；SVG 不在内（走 JSON 文本通道） */
const RASTER_FORMATS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);

function formatBytes(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function DiagramExportPreviewCard({ tool }: { tool: unknown }) {
  const invocation = tool as ToolInvocationLike;
  const result = asExportResult(invocation.result);
  const format = (result?.format ?? "").toLowerCase();
  const outputPath = result?.outputPath ?? "";
  const previewUrl = result?.previewUrl;
  const isRaster = RASTER_FORMATS.has(format);

  const [svgSrc, setSvgSrc] = useState<{ url: string; src: string } | null>(null);
  const [failure, setFailure] = useState<{ url: string; message: string } | null>(null);

  useEffect(() => {
    if (!previewUrl || isRaster) return;
    let cancelled = false;
    fetch(previewUrl)
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // /api/workspace 的只读投影是 JSON（{ path, size, content }）；SVG 是文本文件
        return (await response.json()) as { content?: unknown };
      })
      .then((data) => {
        if (cancelled) return;
        if (typeof data.content !== "string") {
          throw new Error("工作区只读投影缺少 content 字段");
        }
        setSvgSrc({
          url: previewUrl,
          src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.content)}`,
        });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFailure({
            url: previewUrl,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewUrl, isRaster]);

  // 工具尚无结果（调用中）或结果形态不符：交给宿主兜底卡片
  if (!result) return null;

  const rasterSrc = previewUrl && isRaster ? `${previewUrl}&raw=true` : undefined;
  const imageSrc = rasterSrc ?? (svgSrc && svgSrc.url === previewUrl ? svgSrc.src : undefined);
  const loadError = failure && failure.url === previewUrl ? failure.message : null;
  const sizeLabel = formatBytes(result.bytes);
  const downloadName = outputPath.split("/").pop() ?? "export";

  return (
    <figure className="m-0 flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3">
      <figcaption className="flex items-center gap-2 text-xs">
        <span className="rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand-fg">
          {format.toUpperCase() || "导出"}
        </span>
        <span className="truncate text-foreground-subtle">{outputPath}</span>
        <span className="ml-auto shrink-0 text-foreground-faint">{sizeLabel ?? ""}</span>
      </figcaption>
      {imageSrc ? (
        <>
          {/* img + raw URL / dataUri：禁止 dangerouslySetInnerHTML 注入未清洗 SVG；
              next/image 会走优化器拉取动态会话 URL（无意义），故显式豁免 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            alt={`导出图片：${outputPath}`}
            src={imageSrc}
            loading="lazy"
            className="max-h-96 w-auto max-w-full self-center rounded-lg border border-border bg-card"
          />
          {rasterSrc ? (
            <a
              href={rasterSrc}
              download={downloadName}
              className="self-start rounded px-1.5 py-0.5 text-xs text-foreground-subtle hover:bg-muted hover:text-foreground"
            >
              下载 {downloadName}
            </a>
          ) : null}
        </>
      ) : loadError ? (
        <p className="m-0 text-xs text-foreground-subtle">
          预览加载失败（{loadError}）；文件仍可在右侧工作台查看。
        </p>
      ) : previewUrl ? (
        <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-border text-xs text-foreground-subtle">
          加载中…
        </div>
      ) : (
        <p className="m-0 text-xs text-foreground-subtle">
          本会话不支持内嵌预览；可在右侧工作台查看 {outputPath}。
        </p>
      )}
    </figure>
  );
}

export default DiagramExportPreviewCard;

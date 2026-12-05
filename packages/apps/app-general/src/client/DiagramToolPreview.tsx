"use client";

/**
 * diagram_check 的对话流内嵌预览卡（app-general 领域适配层）。
 *
 * 职责边界：
 *   - `diagram_check` 工具**不返回 HTML 原文**（避免占用模型上下文），只返回
 *     `previewUrl`（工作区只读路径）；本组件按需拉取，拿到后交给
 *     `@ginkgolab/diagram/client` 的通用 `DiagramPreviewCard` 渲染。
 *   - 领域语义（工具名、卡片标题、拉取路径）住在应用包，能力包只提供通用原语
 *     （宿主零领域红线）。
 *   - 渲染安全由能力包保证：`<iframe sandbox="allow-scripts">` 无 allow-same-origin。
 */

import { useEffect, useState } from "react";
import { DiagramPreviewCard } from "@ginkgolab/diagram/client";

/**
 * 宿主传入的工具状态最小结构（应用包禁止 import 宿主 `@/`，
 * 故此处只声明本组件真正消费的字段）。
 */
interface ToolInvocationLike {
  toolName?: string;
  state?: "call" | "result" | "partial-call";
  result?: unknown;
}

interface DiagramCheckResultShape {
  ok?: boolean;
  relativePath?: string;
  previewUrl?: string;
  findings?: { source: string; message: string }[];
}

function asCheckResult(result: unknown): DiagramCheckResultShape | null {
  if (typeof result !== "object" || result === null) return null;
  const candidate = result as DiagramCheckResultShape;
  if (typeof candidate.ok !== "boolean") return null;
  return candidate;
}

export function DiagramToolPreview({ tool }: { tool: unknown }) {
  const invocation = tool as ToolInvocationLike;
  const check = asCheckResult(invocation.result);
  const previewUrl = check?.previewUrl;
  const [loaded, setLoaded] = useState<{ url: string; html: string } | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ url: string; message: string } | null>(null);

  useEffect(() => {
    if (!previewUrl) return;
    let cancelled = false;
    fetch(previewUrl)
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // /api/workspace 的只读投影是 JSON（{ path, size, content }），不是 raw HTML
        return (await response.json()) as { content?: unknown };
      })
      .then((data) => {
        if (cancelled) return;
        if (typeof data.content !== "string") {
          throw new Error("工作区只读投影缺少 content 字段");
        }
        setLoaded({ url: previewUrl, html: data.content });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadFailure({
            url: previewUrl,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewUrl]);

  // 派生而非在 effect 内重置：URL 变化时旧结果自然失效
  const html = loaded && loaded.url === previewUrl ? loaded.html : undefined;
  const loadError = loadFailure && loadFailure.url === previewUrl ? loadFailure.message : null;

  // 工具尚无结果（调用中）或结果形态不符：交给宿主兜底卡片
  if (!check) return null;

  return (
    <div className="flex flex-col gap-1">
      <DiagramPreviewCard
        check={{
          ok: check.ok === true,
          relativePath: check.relativePath ?? "",
          findings: check.findings,
        }}
        html={html}
      />
      {loadError ? (
        <p className="m-0 text-xs text-foreground-subtle">
          预览加载失败（{loadError}）；文件仍可在右侧工作台查看。
        </p>
      ) : null}
    </div>
  );
}

export default DiagramToolPreview;

/**
 * 预览原语（客户端安全子集，供 index 聚合出口与对话流卡片复用）。
 *
 * 安全红线（与宿主 FilesWorkbenchPanel / DeckArtifactsPanel 约定一致）：
 *   - 工作区 HTML 一律 `<iframe sandbox="allow-scripts" srcDoc>` 渲染，
 *     **严禁 allow-same-origin**——srcdoc iframe 继承宿主 origin，一旦授予
 *     即可访问宿主 Cookie/LocalStorage；
 *   - 独立 SVG 用 `<img src={dataUri}>`，禁止 dangerouslySetInnerHTML 注入。
 *
 * 组件只用语义 token class（bg-card / text-foreground-subtle / bg-brand-soft），
 * 颜色运行期从宿主 theme.css 继承；本包不得依赖宿主 src/。
 */

"use client";

import { useState, type CSSProperties } from "react";

export interface HtmlArtifactPreviewProps {
  /** 自包含 HTML 原文（来自工作区只读拉取或工具返回） */
  html: string;
  /** 可访问标题（iframe title 必填） */
  title: string;
  /** 预览框高度（缺省 360px；支持数字 px 或 CSS 长度字符串） */
  height?: number | string;
  className?: string;
  style?: CSSProperties;
}

/** 沙箱 iframe 通用预览容器：工作台与放大弹窗复用 */
export function HtmlArtifactPreview({ html, title, height = 360, className, style }: HtmlArtifactPreviewProps) {
  // srcdoc 内容放进受控状态不必要；直接渲染。沙箱禁 same-origin 是硬约束。
  return (
    <iframe
      className={className}
      style={{
        width: "100%",
        height: typeof height === "number" ? `${height}px` : height,
        border: "1px solid var(--border, #e1e3dd)",
        borderRadius: 8,
        background: "#fff",
        ...style,
      }}
      title={title}
      sandbox="allow-scripts"
      srcDoc={html}
      loading="lazy"
    />
  );
}

export interface DiagramCheckSummary {
  ok: boolean;
  relativePath: string;
  findings?: { source: string; message: string }[];
}

export interface DiagramPreviewCardProps {
  /** diagram_check 工具返回的摘要（或宿主组装的等价结构） */
  check: DiagramCheckSummary;
  /** HTML 原文；缺省时仅渲染状态卡（宿主按 previewUrl 拉取后传入） */
  html?: string;
  /** 预览高度（缺省 320px） */
  height?: number;
  /** 工具栏右侧自定义动作（如「放大弹窗」「新窗口打开」） */
  actions?: React.ReactNode;
}

/** 对话流内嵌预览卡：校验状态徽章 + 沙箱预览 + 下载 */
export function DiagramPreviewCard({ check, html, height = 320, actions }: DiagramPreviewCardProps) {
  const [showSource, setShowSource] = useState(false);
  // 下载：点击时即时创建 Blob URL、派发后即回收——无常驻 state，长会话零泄漏
  const handleDownload = () => {
    if (!html) return;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = check.relativePath.split("/").pop() || "diagram.html";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border p-3"
      style={{ borderColor: "var(--border, #e1e3dd)", background: "var(--card, #fff)" }}
    >
      <div className="flex items-center gap-2 text-xs">
        <span
          className="rounded-full px-2 py-0.5 font-medium"
          style={
            check.ok
              ? { background: "var(--brand-soft, rgba(31,110,98,0.08))", color: "var(--brand-fg, #1f6e62)" }
              : { background: "var(--danger-soft, rgba(176,32,32,0.10))", color: "var(--danger-fg, #b02020)" }
          }
        >
          {check.ok ? "校验通过" : `待修复 · ${check.findings?.length ?? 0} 项`}
        </span>
        <span className="truncate text-foreground-subtle" style={{ color: "var(--foreground-subtle, #52605b)" }}>
          {check.relativePath}
        </span>
        <span className="flex-1" />
        {html ? (
          <button
            type="button"
            className="rounded px-1.5 py-0.5 hover:bg-muted"
            style={{ color: "var(--foreground-subtle, #52605b)" }}
            onClick={() => setShowSource((value) => !value)}
          >
            {showSource ? "预览" : "源码"}
          </button>
        ) : null}
        {html ? (
          <button
            type="button"
            className="rounded px-1.5 py-0.5 hover:bg-muted"
            style={{ color: "var(--foreground-subtle, #52605b)" }}
            onClick={handleDownload}
          >
            下载
          </button>
        ) : null}
        {actions}
      </div>
      {!check.ok && check.findings ? (
        <ul className="m-0 max-h-24 list-inside overflow-y-auto rounded-lg bg-muted/60 p-2 text-xs" style={{ color: "var(--foreground-subtle, #52605b)" }}>
          {check.findings.slice(0, 8).map((finding, index) => (
            <li key={index} className="truncate">
              [{finding.source}] {finding.message}
            </li>
          ))}
        </ul>
      ) : null}
      {html ? (
        showSource ? (
          <pre className="m-0 max-h-80 overflow-auto rounded-lg bg-muted/60 p-2 text-xs" style={{ margin: 0 }}>
            {html}
          </pre>
        ) : (
          <HtmlArtifactPreview html={html} title={`图表预览：${check.relativePath}`} height={height} />
        )
      ) : null}
    </div>
  );
}

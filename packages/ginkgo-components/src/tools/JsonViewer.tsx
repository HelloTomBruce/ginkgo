"use client";

import React, { useMemo, useState } from "react";
import { Braces, ChevronDown, ChevronRight, Play } from "lucide-react";
import { CopyButton } from "../ui/copy-button";

export interface JsonViewerProps {
  /** 卡片标题（缺省「JSON 详情」） */
  title?: string;
  /** 任意数据载荷（与 args / result 互斥或补充） */
  data?: unknown;
  /** 工具调用入参 */
  args?: unknown;
  /** 工具执行结果 */
  result?: unknown;
  /** 是否正在运行中 */
  isRunning?: boolean;
  /** 是否发生错误 */
  isError?: boolean;
  /** 初始是否展开卡片内容（默认 true） */
  defaultOpen?: boolean;
  className?: string;
}

const MAX_STRING_LEN = 2000;
const MAX_ENTRIES_PER_NODE = 100;

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function tryParseJson(value: unknown): { parsed: unknown; isJson: boolean } {
  if (typeof value !== "string") {
    return { parsed: value, isJson: value !== undefined };
  }
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return { parsed: JSON.parse(trimmed), isJson: true };
    } catch {
      return { parsed: value, isJson: false };
    }
  }
  return { parsed: value, isJson: false };
}

interface JsonTreeNodeProps {
  label?: string;
  value: unknown;
  depth?: number;
  isLast?: boolean;
}

function JsonPrimitive({ value }: { value: unknown }) {
  if (value === null) {
    return <span className="text-foreground-faint italic">null</span>;
  }
  if (typeof value === "boolean") {
    return <span className="text-brand-fg font-medium">{String(value)}</span>;
  }
  if (typeof value === "number") {
    return <span className="text-info-fg">{String(value)}</span>;
  }
  if (typeof value === "string") {
    const display =
      value.length > MAX_STRING_LEN ? `${value.slice(0, MAX_STRING_LEN)}…` : value;
    return <span className="text-success-fg break-all">{JSON.stringify(display)}</span>;
  }
  return <span className="text-foreground-subtle">{String(value)}</span>;
}

/** 递归树形 JSON 节点（默认前两层展开，深层按需点击展开） */
function JsonTreeNode({ label, value, depth = 0, isLast = true }: JsonTreeNodeProps) {
  const isArray = Array.isArray(value);
  const isObject = typeof value === "object" && value !== null && !isArray;
  const isExpandable = isArray || isObject;

  const entries = useMemo(() => {
    if (isArray) {
      return (value as unknown[]).map((v, i) => [String(i), v] as const);
    }
    if (isObject) {
      return Object.entries(value as Record<string, unknown>);
    }
    return [];
  }, [isArray, isObject, value]);

  const [expanded, setExpanded] = useState(depth < 2);
  const [showAllEntries, setShowAllEntries] = useState(false);
  const comma = isLast ? "" : ",";
  const visibleEntries = showAllEntries
    ? entries
    : entries.slice(0, MAX_ENTRIES_PER_NODE);
  const hiddenCount = entries.length - visibleEntries.length;

  if (!isExpandable) {
    return (
      <div className="leading-5 pl-3">
        {label !== undefined && (
          <span className="text-foreground-strong font-medium mr-1">
            {JSON.stringify(label)}:
          </span>
        )}
        <JsonPrimitive value={value} />
        <span className="text-foreground-faint">{comma}</span>
      </div>
    );
  }

  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  if (entries.length === 0) {
    return (
      <div className="leading-5 pl-3">
        {label !== undefined && (
          <span className="text-foreground-strong font-medium mr-1">
            {JSON.stringify(label)}:
          </span>
        )}
        <span className="text-foreground-subtle">
          {openBracket}
          {closeBracket}
        </span>
        <span className="text-foreground-faint">{comma}</span>
      </div>
    );
  }

  return (
    <div className="leading-5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1 hover:bg-muted/60 rounded px-1 -ml-1 text-left cursor-pointer"
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDown className="w-3 h-3 text-foreground-faint shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-foreground-faint shrink-0" />
        )}
        {label !== undefined && (
          <span className="text-foreground-strong font-medium">
            {JSON.stringify(label)}:
          </span>
        )}
        <span className="text-foreground-subtle">{openBracket}</span>
        {!expanded && (
          <span className="text-[10px] text-foreground-faint px-1 bg-muted rounded">
            {isArray ? `${entries.length} 项` : `${entries.length} 键`}
          </span>
        )}
        {!expanded && (
          <span className="text-foreground-subtle">
            {closeBracket}
            {comma}
          </span>
        )}
      </button>
      {expanded && (
        <div className="pl-4 border-l border-border-subtle ml-1.5">
          {visibleEntries.map(([k, v], idx) => (
            <JsonTreeNode
              key={`${k}-${idx}`}
              label={isArray ? undefined : k}
              value={v}
              depth={depth + 1}
              isLast={hiddenCount === 0 && idx === visibleEntries.length - 1}
            />
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllEntries(true)}
              className="my-0.5 px-1.5 py-0.5 text-[10px] font-sans rounded bg-muted hover:bg-surface-raised text-brand-fg cursor-pointer"
            >
              显示全部（剩余 {hiddenCount} 项）
            </button>
          )}
          <div className="text-foreground-subtle">
            {closeBracket}
            <span className="text-foreground-faint">{comma}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function JsonSection({ label, value }: { label: string; value: unknown }) {
  const { parsed, isJson } = useMemo(() => tryParseJson(value), [value]);
  const rawText = useMemo(() => safeStringify(parsed), [parsed]);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] font-sans font-medium text-foreground-faint uppercase tracking-wider">
        <span>{label}</span>
        <CopyButton text={rawText} label="复制" />
      </div>
      <div className="p-2.5 rounded-lg bg-surface-sunken border border-border-subtle overflow-x-auto max-h-72 overflow-y-auto text-[11px] font-mono select-text">
        {isJson ? (
          <JsonTreeNode value={parsed} />
        ) : (
          <pre className="whitespace-pre-wrap break-all text-foreground-subtle leading-5">
            {rawText}
          </pre>
        )}
      </div>
    </div>
  );
}

/**
 * 格式化 JSON 树形折叠预览卡片（供 BuiltinToolRendererType "json" 使用）。
 */
export function JsonViewer({
  title = "JSON 详情",
  data,
  args,
  result,
  isRunning = false,
  isError = false,
  defaultOpen = true,
  className = "",
}: JsonViewerProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  const hasArgs =
    args !== undefined &&
    args !== null &&
    (typeof args !== "object" || Object.keys(args as object).length > 0);
  const hasResult = result !== undefined;
  const hasData = data !== undefined;
  const hasContent = hasArgs || hasResult || hasData;

  const copyPayload = useMemo(() => {
    if (!isOpen && !hasContent) return "";
    if (hasData) return safeStringify(data);
    return safeStringify({
      ...(hasArgs ? { args } : {}),
      ...(hasResult ? { result } : {}),
    });
  }, [isOpen, hasContent, hasData, data, hasArgs, hasResult, args, result]);

  return (
    <div
      className={`rounded-xl border border-border bg-card overflow-hidden text-xs shadow-xs ${className}`}
    >
      <div
        onClick={() => hasContent && setIsOpen((v) => !v)}
        className={`flex items-center justify-between px-3.5 py-2 bg-muted/40 border-b border-border-subtle select-none transition-colors ${
          hasContent ? "cursor-pointer hover:bg-muted/70" : ""
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {hasContent ? (
            <button
              type="button"
              aria-label={isOpen ? "收起 JSON" : "展开 JSON"}
              className="p-0.5 text-foreground-subtle hover:text-foreground transition-colors"
            >
              {isOpen ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          ) : (
            <Braces className="w-3.5 h-3.5 text-brand-fg shrink-0" />
          )}
          <span className="font-semibold text-foreground-strong truncate">{title}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isRunning ? (
            <span className="text-[10px] bg-brand-soft text-brand-fg px-1.5 py-0.5 rounded font-medium animate-pulse flex items-center gap-1">
              <Play className="w-2.5 h-2.5 fill-current" />
              运行中...
            </span>
          ) : isError ? (
            <span className="text-[10px] bg-danger-soft text-danger-fg px-1.5 py-0.5 rounded font-medium">
              异常
            </span>
          ) : (
            <span className="text-[10px] bg-success-soft text-success-fg px-1.5 py-0.5 rounded font-medium">
              已完成
            </span>
          )}
          {hasContent && <CopyButton text={copyPayload} variant="icon" label="复制 JSON" />}
        </div>
      </div>

      {isOpen && hasContent && (
        <div className="p-3 space-y-2.5">
          {hasData && <JsonSection label="数据载荷" value={data} />}
          {hasArgs && <JsonSection label="输入参数 (Args)" value={args} />}
          {hasResult && <JsonSection label="执行结果 (Result)" value={result} />}
        </div>
      )}
    </div>
  );
}

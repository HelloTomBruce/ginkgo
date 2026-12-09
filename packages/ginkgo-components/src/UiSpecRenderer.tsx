"use client";

import React, { useRef } from "react";
import { Renderer } from "@openuidev/react-lang";
import { normalizeRendererAction, type RendererAction } from "@ginkgolab/app-sdk";
import { analyticsLibrary, ErrorBoundary } from "./index";
import { Activity, CheckCircle2, Loader2 } from "lucide-react";

/** 客户端本地工具集合类型（如宿主的 clientTools） */
export type UiSpecToolMap = Record<string, (args: Record<string, unknown>) => Promise<unknown>>;

/**
 * 工具提供者上下文：宿主在应用根部挂载一次，所有 UiSpecRenderer 实例
 * （含应用包插槽组件内的渲染）自动获得客户端本地工具，无需逐层透传。
 */
const UiSpecToolProviderContext = React.createContext<UiSpecToolMap | null>(null);

export function UiSpecToolProvider({
  tools,
  children,
}: {
  tools: UiSpecToolMap;
  children: React.ReactNode;
}) {
  return (
    <UiSpecToolProviderContext.Provider value={tools}>
      {children}
    </UiSpecToolProviderContext.Provider>
  );
}

/**
 * 渲染动作：与宿主共用协议层同一份定义（`@ginkgolab/app-sdk` 的 `RendererAction`）。
 * 这里只做别名与再导出，不再本地实现——避免"组件归一化"与"宿主归一化"两套规则漂移。
 */
export type UiSpecAction = RendererAction;

/**
 * 上游 `ActionEvent` → {@link UiSpecAction}。
 * 关键契约：**不再压平**——`type` 必须原样保留，否则「确认类动作」在宿主侧
 * 无法与普通消息区分（曾导致 Plan 确认后档位不切换）。
 * 无可读文案时返回空 prompt，由宿主忽略（不把 JSON 塞给模型）。
 */
export const normalizeUiSpecAction = normalizeRendererAction;

interface UiSpecRendererProps {
  content: string;
  isStreaming?: boolean;
  /**
   * 流式状态条文案（可选）：应用按围栏内容声明（AppClientContract.streamingHint），
   * 缺省回落领域中性文案——渲染器不按应用猜措辞。
   */
  streamingLabel?: string;
  /** 交互动作回调：收到结构化动作（prompt + type），由宿主决定发送与模式语义 */
  onAction?: (action: UiSpecAction) => void;
  showObservabilityBadge?: boolean;
  /** 覆盖上下文的工具集合（缺省取 UiSpecToolProviderContext） */
  toolProvider?: UiSpecToolMap;
  /** 应用声明的看板组件库（缺省兜底为 analyticsLibrary） */
  library?: unknown;
}

/**
 * 流式内容平滑节流：在流式生成期间将超高频 AST 重解析降频到最高 ~8fps（约 120ms 一次），
 * 彻底释放主线程 CPU，防止包含多图表的复杂报表在流式解析期导致整个页面卡死。
 * 流式结束时（isStreaming=false）立即同步 100% 最新内容。
 */
function useStreamingThrottled(content: string, isStreaming: boolean, intervalMs = 120): string {
  const [throttled, setThrottled] = React.useState(content);
  const contentRef = React.useRef(content);
  const lastUpdateRef = React.useRef(0);
  const timerRef = React.useRef<NodeJS.Timeout | null>(null);

  React.useEffect(() => {
    contentRef.current = content;
    if (!isStreaming) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;

    if (elapsed >= intervalMs) {
      setThrottled(contentRef.current);
      lastUpdateRef.current = now;
    } else if (!timerRef.current) {
      timerRef.current = setTimeout(() => {
        setThrottled(contentRef.current);
        lastUpdateRef.current = Date.now();
        timerRef.current = null;
      }, intervalMs - elapsed);
    }

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [content, isStreaming, intervalMs]);

  // 非流式状态下直接呈现最新内容，零副作用；流式状态下使用节流后的 AST 内容
  return isStreaming ? throttled : content;
}

/**
 * UiSpec 官方声明式组件视觉渲染器（平台渲染引擎，应用包可直接复用）
 * 集成：
 * 1. Client-Side ToolProvider (客户端本地工具，经 UiSpecToolProviderContext 或 prop 注入)
 * 2. Observability Metrics (静态只读指标，零状态副作用)
 * 3. 流式渐进式 Loading 指示条
 * 4. Error Boundary (全链路安全边界)
 */
export const UiSpecRenderer: React.FC<UiSpecRendererProps> = React.memo(function UiSpecRenderer({
  content,
  isStreaming = false,
  streamingLabel = "正在生成可视化内容…",
  onAction,
  showObservabilityBadge = true,
  toolProvider,
  library,
}) {
  const renderContent = useStreamingThrottled(content, isStreaming);
  const onActionRef = useRef(onAction);
  React.useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  const contextTools = React.useContext(UiSpecToolProviderContext);
  const tools = toolProvider ?? contextTools ?? undefined;

  const handleAction = React.useCallback((event: unknown) => {
    const handler = onActionRef.current;
    if (!handler) return;
    const action = normalizeUiSpecAction(event);
    // 既无文案又无类型的动作（如纯 open_url）不进入对话流
    if (!action.prompt && !action.type) return;
    handler(action);
  }, []);

  const handleError = React.useCallback((errors: unknown) => {
    // 仅在开发调试环境下输出 notice，防止控制台刷屏
    if (process.env.NODE_ENV === "development" && errors && Array.isArray(errors) && errors.length > 0) {
      console.warn("[UiSpec Lang Parser/Render Notice]:", errors);
    }
  }, []);

  if (!renderContent || !renderContent.trim()) return null;

  // 渲染时优先采用应用声明注入的组件库，未指定时兜底 analyticsLibrary
  const effectiveLibrary = (library as Parameters<typeof Renderer>[0]["library"]) ?? analyticsLibrary;

  return (
    // resetKey=renderContent：流式中间态解析失败后，新 token 到达时自动复位重试
    <ErrorBoundary name="UiSpecRenderer" resetKey={renderContent}>
      <div className="w-full space-y-3 animate-surface-appear">
        {/* 流式生成进行中的 Loading 状态条 */}
        {isStreaming && (
          <div className="flex items-center justify-between px-3 py-2 bg-surface-sunken border border-border rounded-lg text-xs text-foreground-subtle">
            <div className="flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-foreground-faint" />
              <span className="font-medium">{streamingLabel}</span>
            </div>
            <span className="text-[10px] bg-surface-raised text-foreground-faint px-2 py-0.5 rounded-full font-mono">
              Live Streaming
            </span>
          </div>
        )}

        <Renderer
          library={effectiveLibrary}
          response={renderContent}
          isStreaming={isStreaming}
          toolProvider={tools}
          publishObservability={false}
          onError={handleError}
          onAction={handleAction}
        />

        {/* 流式完成后的只读指标展示 (纯静态计算，无 setState 副作用) */}
        {showObservabilityBadge && !isStreaming && (
          <div className="pt-2 flex items-center justify-between text-[10px] text-foreground-faint font-mono border-t border-border-subtle">
            <div className="flex items-center gap-1.5">
              <Activity className="w-3 h-3 text-success-fg" />
              <span>AST 字符: {content.length}</span>
              <span>•</span>
              <span>Visual Components: Active</span>
            </div>
            <div className="flex items-center gap-1 text-success-fg">
              <CheckCircle2 className="w-3 h-3" />
              <span>Client Tools Ready</span>
            </div>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
});

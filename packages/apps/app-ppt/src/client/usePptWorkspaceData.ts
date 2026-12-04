"use client";

/**
 * 演示工坊工作台数据层（与视图解耦）。
 *
 * 两个数据源都是**只读投影**：
 * - deck_status：应用动作网关聚合沙箱内三件套（spec/html/pptx）+ preview 状态；
 * - style_list：服务端 STYLE_PROFILES 的风格档投影。
 * 已编译 HTML 与 .pptx 下载均经宿主 `/api/workspace` 只读端点（通过宿主注入的带鉴权 `request`）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeStyle, type StyleItem, type StyleItemRaw } from "./styleLibrary";

export type WorkspaceRequestFn = (
  path: string,
  init?: RequestInit
) => Promise<Response>;

export interface DeckArtifactFile {
  path: string;
  updatedAt: number;
}

export interface DeckStatusItem {
  deckId: string;
  spec: DeckArtifactFile | null;
  html: DeckArtifactFile | null;
  pptx: DeckArtifactFile | null;
  preview?: DeckArtifactFile | null;
  needsCompile: boolean;
}

/** 统一的动作网关调用（应用动作经 /api/apps/[appId]/action 中转） */
async function callAppAction(
  fetcher: WorkspaceRequestFn,
  appId: string,
  action: string,
  sessionId: string
): Promise<Record<string, unknown> | null> {
  const res = await fetcher(`/api/apps/${encodeURIComponent(appId)}/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, payload: {}, sessionId }),
  });
  if (!res.ok) return null;
  return (await res.json()) as Record<string, unknown>;
}

export interface PptWorkspaceData {
  decks: DeckStatusItem[];
  decksLoading: boolean;
  selectedDeckId: string | null;
  selectDeck: (deckId: string) => void;
  selectedDeck: DeckStatusItem | null;
  /** 选中 deck 的已编译 HTML 或版式预览 HTML（无产物时为空串） */
  htmlContent: string;
  htmlLoading: boolean;
  /** 当前右侧是否处于「版式预览」兜底态（正式 html 尚未编译） */
  isLayoutsPreview: boolean;
  refreshDecks: () => Promise<void>;
  downloadPptx: () => Promise<void>;
  downloadingPptx: boolean;
  downloadError: string | null;
  styles: StyleItem[];
  refreshStyles: () => Promise<void>;
}

export function usePptWorkspaceData(
  appId: string,
  sessionId: string,
  isStreaming: boolean | undefined,
  /** 需要风格库时才拉取（只有切到风格库视图才触发） */
  needStyles: boolean,
  /** 宿主注入的带鉴权请求函数（缺省回落 globalThis.fetch） */
  request?: WorkspaceRequestFn
): PptWorkspaceData {
  const fetcher: WorkspaceRequestFn = useMemo(
    () => request ?? ((input, init) => fetch(input, init)),
    [request]
  );

  const [decks, setDecks] = useState<DeckStatusItem[]>([]);
  const [decksLoading, setDecksLoading] = useState(false);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [htmlContent, setHtmlContent] = useState("");
  const [htmlLoading, setHtmlLoading] = useState(false);
  const [downloadingPptx, setDownloadingPptx] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [styles, setStyles] = useState<StyleItem[]>([]);

  // 会话/应用切换边界守卫：确保慢请求回包不会污染新会话状态
  const sessionKey = `${appId}::${sessionId}`;
  const sessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    sessionKeyRef.current = sessionKey;
  }, [sessionKey]);

  const fetchStyles = useCallback(async () => {
    const keyAtStart = sessionKey;
    try {
      const data = await callAppAction(fetcher, appId, "style_list", sessionId);
      if (sessionKeyRef.current !== keyAtStart) return;
      if (Array.isArray(data?.styles)) {
        setStyles((data.styles as StyleItemRaw[]).map(normalizeStyle));
      }
    } catch (err) {
      console.error("[PptWorkspace] 加载风格库失败:", err);
    }
  }, [fetcher, appId, sessionId, sessionKey]);

  const fetchDecks = useCallback(async () => {
    const keyAtStart = sessionKey;
    // 微任务边界后才 setState（effect 内同步 setState 会触发级联渲染告警）
    await Promise.resolve();
    if (sessionKeyRef.current !== keyAtStart) return;
    try {
      setDecksLoading(true);
      const data = await callAppAction(fetcher, appId, "deck_status", sessionId);
      if (sessionKeyRef.current !== keyAtStart) return;
      if (!Array.isArray(data?.decks)) {
        setDecks([]);
        setSelectedDeckId(null);
        setHtmlContent("");
        return;
      }
      const next = data.decks as DeckStatusItem[];
      setDecks(next);
      setSelectedDeckId((prev) =>
        prev && next.some((d) => d.deckId === prev) ? prev : (next[0]?.deckId ?? null)
      );
    } catch (err) {
      if (sessionKeyRef.current !== keyAtStart) return;
      console.error("[PptWorkspace] 加载幻灯片产物失败:", err);
      setDecks([]);
      setSelectedDeckId(null);
      setHtmlContent("");
    } finally {
      if (sessionKeyRef.current === keyAtStart) {
        setDecksLoading(false);
      }
    }
  }, [fetcher, appId, sessionId, sessionKey]);

  // 会话切换时立即重置旧状态并重新拉取
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setDecks([]);
      setSelectedDeckId(null);
      setHtmlContent("");
      setDownloadingPptx(false);
      setDownloadError(null);
      await fetchDecks();
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchDecks]);

  // 首次进入风格库视图时拉取风格档投影
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled && needStyles && styles.length === 0) await fetchStyles();
    })();
    return () => {
      cancelled = true;
    };
  }, [needStyles, styles.length, fetchStyles]);

  // 流式结束瞬间（true → false）自动对账：agent 刚编译完产物
  const prevStreamingRef = useRef(Boolean(isStreaming));
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled && prevStreamingRef.current && !isStreaming) await fetchDecks();
      prevStreamingRef.current = Boolean(isStreaming);
    })();
    return () => {
      cancelled = true;
    };
  }, [isStreaming, fetchDecks]);

  const selectedDeck = useMemo(
    () => decks.find((d) => d.deckId === selectedDeckId) ?? null,
    [decks, selectedDeckId]
  );
  const selectedHtmlPath =
    selectedDeck?.html?.path ?? selectedDeck?.preview?.path ?? null;
  const isLayoutsPreview = Boolean(
    selectedDeck && !selectedDeck.html && selectedDeck.preview
  );

  // 读取选中 deck 的已编译 HTML 或版式预览 HTML（路径安全由宿主只读端点收敛）
  useEffect(() => {
    let cancelled = false;
    const keyAtStart = sessionKey;
    void (async () => {
      await Promise.resolve();
      if (cancelled || sessionKeyRef.current !== keyAtStart) return;
      if (!selectedHtmlPath) {
        setHtmlContent("");
        return;
      }
      try {
        setHtmlLoading(true);
        const res = await fetcher(
          `/api/workspace?appId=${encodeURIComponent(appId)}&sessionId=${encodeURIComponent(sessionId)}&filePath=${encodeURIComponent(selectedHtmlPath)}`
        );
        const data = res.ok ? await res.json() : null;
        if (
          !cancelled &&
          sessionKeyRef.current === keyAtStart &&
          data &&
          typeof data.content === "string"
        ) {
          setHtmlContent(data.content);
        } else if (!cancelled && sessionKeyRef.current === keyAtStart && !res.ok) {
          setHtmlContent("");
        }
      } catch (err) {
        if (!cancelled && sessionKeyRef.current === keyAtStart) {
          console.error("[PptWorkspace] 读取 deck HTML 失败:", err);
        }
      } finally {
        if (!cancelled && sessionKeyRef.current === keyAtStart) {
          setHtmlLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedHtmlPath, appId, sessionId, sessionKey, fetcher]);

  const downloadPptx = useCallback(async () => {
    const pptxPath = selectedDeck?.pptx?.path;
    if (!pptxPath || downloadingPptx) return;
    const keyAtStart = sessionKey;
    setDownloadingPptx(true);
    setDownloadError(null);
    try {
      const res = await fetcher(
        `/api/workspace?appId=${encodeURIComponent(appId)}&sessionId=${encodeURIComponent(sessionId)}&filePath=${encodeURIComponent(pptxPath)}&raw=true`
      );
      if (!res.ok) {
        throw new Error(`下载失败（HTTP ${res.status}）`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${selectedDeck.deckId}.pptx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      if (sessionKeyRef.current === keyAtStart) {
        setDownloadError(err instanceof Error ? err.message : "PPTX 下载失败");
      }
    } finally {
      if (sessionKeyRef.current === keyAtStart) {
        setDownloadingPptx(false);
      }
    }
  }, [selectedDeck, downloadingPptx, fetcher, appId, sessionId, sessionKey]);

  return {
    decks,
    decksLoading,
    selectedDeckId,
    selectDeck: setSelectedDeckId,
    selectedDeck,
    htmlContent,
    htmlLoading,
    isLayoutsPreview,
    refreshDecks: fetchDecks,
    downloadPptx,
    downloadingPptx,
    downloadError,
    styles,
    refreshStyles: fetchStyles,
  };
}

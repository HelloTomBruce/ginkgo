"use client";

/**
 * 演示工坊工作台数据层（与视图解耦）。
 *
 * 两个数据源都是**只读投影**：
 * - deck_status：应用动作网关聚合沙箱内三件套（spec/html/pptx）状态；
 * - style_list：服务端 STYLE_PROFILES 的风格档投影。
 * 已编译 HTML 经宿主通用 /api/workspace 只读端点读取，供 iframe srcdoc 放映。
 *
 * 抽为独立 hook 的原因：原 PptWorkspace 单文件承担数据获取 + 两套视图渲染
 * （623 行 / 17 hooks）。数据获取与视图无耦合，分开后薄壳只做组合。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeStyle, type StyleItem, type StyleItemRaw } from "./styleLibrary";

export interface DeckArtifactFile {
  path: string;
  updatedAt: number;
}

export interface DeckStatusItem {
  deckId: string;
  spec: DeckArtifactFile | null;
  html: DeckArtifactFile | null;
  pptx: DeckArtifactFile | null;
  needsCompile: boolean;
}

/** 统一的动作网关调用（应用动作经 /api/apps/[appId]/action 中转） */
async function callAppAction(
  appId: string,
  action: string,
  sessionId: string
): Promise<Record<string, unknown> | null> {
  const res = await fetch(`/api/apps/${encodeURIComponent(appId)}/action`, {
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
  /** 选中 deck 的已编译 HTML（无产物时为空串） */
  htmlContent: string;
  htmlLoading: boolean;
  refreshDecks: () => Promise<void>;
  styles: StyleItem[];
  refreshStyles: () => Promise<void>;
}

export function usePptWorkspaceData(
  appId: string,
  sessionId: string,
  isStreaming: boolean | undefined,
  /** 需要风格库时才拉取（只有切到风格库视图才触发） */
  needStyles: boolean
): PptWorkspaceData {
  const [decks, setDecks] = useState<DeckStatusItem[]>([]);
  const [decksLoading, setDecksLoading] = useState(false);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [htmlContent, setHtmlContent] = useState("");
  const [htmlLoading, setHtmlLoading] = useState(false);
  const [styles, setStyles] = useState<StyleItem[]>([]);

  const fetchStyles = useCallback(async () => {
    try {
      const data = await callAppAction(appId, "style_list", sessionId);
      if (Array.isArray(data?.styles)) {
        setStyles((data.styles as StyleItemRaw[]).map(normalizeStyle));
      }
    } catch (err) {
      console.error("[PptWorkspace] 加载风格库失败:", err);
    }
  }, [appId, sessionId]);

  const fetchDecks = useCallback(async () => {
    // 微任务边界后才 setState（effect 内同步 setState 会触发级联渲染告警）
    await Promise.resolve();
    try {
      setDecksLoading(true);
      const data = await callAppAction(appId, "deck_status", sessionId);
      if (!Array.isArray(data?.decks)) return;
      const next = data.decks as DeckStatusItem[];
      setDecks(next);
      setSelectedDeckId((prev) =>
        prev && next.some((d) => d.deckId === prev) ? prev : (next[0]?.deckId ?? null)
      );
    } catch (err) {
      console.error("[PptWorkspace] 加载幻灯片产物失败:", err);
    } finally {
      setDecksLoading(false);
    }
  }, [appId, sessionId]);

  // 初始化加载
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await fetchDecks();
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
  const selectedHtmlPath = selectedDeck?.html?.path ?? null;

  // 读取选中 deck 的已编译 HTML（路径安全由宿主只读端点收敛）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (!selectedHtmlPath) {
        setHtmlContent("");
        return;
      }
      try {
        setHtmlLoading(true);
        const res = await fetch(
          `/api/workspace?appId=${encodeURIComponent(appId)}&sessionId=${encodeURIComponent(sessionId)}&filePath=${encodeURIComponent(selectedHtmlPath)}`
        );
        const data = res.ok ? await res.json() : null;
        if (!cancelled && data && typeof data.content === "string") {
          setHtmlContent(data.content);
        }
      } catch (err) {
        if (!cancelled) console.error("[PptWorkspace] 读取 deck HTML 失败:", err);
      } finally {
        if (!cancelled) setHtmlLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedHtmlPath, appId, sessionId]);

  return {
    decks,
    decksLoading,
    selectedDeckId,
    selectDeck: setSelectedDeckId,
    selectedDeck,
    htmlContent,
    htmlLoading,
    refreshDecks: fetchDecks,
    styles,
    refreshStyles: fetchStyles,
  };
}

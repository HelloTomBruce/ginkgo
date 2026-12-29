"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Table2 } from "lucide-react";
import { Hint } from "@ginkgolab/components/ui/hint";
import { authHeaders } from "@/lib/auth";
import { toast } from "@ginkgolab/components/ui/toast";
import { Spinner } from "@ginkgolab/components/ui/spinner";
import { useLocale } from "@/i18n";
import { formatSessionTime } from "../SessionListItem";

type CardState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "ready"; generatedAt: number; stale: boolean };

/**
 * 源条目结构卡状态行：显示「结构卡 · 生成于 xx」+ 手动刷新。
 * 刷新走 202 后台语义：POST 后轮询 GET 直至卡时间戳更新（上限 ~6 次）。
 */
export function SchemaCardStatus({ sourceId }: { sourceId: string }) {
  const { t } = useLocale();
  const [state, setState] = useState<CardState>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/datasources/${encodeURIComponent(sourceId)}/schema-card`,
        { headers: { ...authHeaders() }, cache: "no-store" }
      );
      if (res.status === 404) {
        setState({ status: "none" });
        return null;
      }
      if (!res.ok) return null;
      const body = (await res.json()) as {
        generatedAt?: number;
        stale?: boolean;
      };
      if (typeof body.generatedAt !== "number") return null;
      const next: CardState = {
        status: "ready",
        generatedAt: body.generatedAt,
        stale: Boolean(body.stale),
      };
      setState(next);
      return next;
    } catch {
      return null;
    }
  }, [sourceId]);

  // 初始加载：setState 只发生在 promise 回调中（避免 effect 内同步 setState）
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/datasources/${encodeURIComponent(sourceId)}/schema-card`, {
      headers: { ...authHeaders() },
      cache: "no-store",
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 404) {
          setState({ status: "none" });
          return;
        }
        if (!res.ok) return;
        const body = (await res.json().catch(() => null)) as {
          generatedAt?: number;
          stale?: boolean;
        } | null;
        if (typeof body?.generatedAt === "number") {
          setState({
            status: "ready",
            generatedAt: body.generatedAt,
            stale: Boolean(body.stale),
          });
          return;
        }
        setState({ status: "none" });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "none" });
      });
    return () => {
      cancelled = true;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [sourceId]);

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    const prevGeneratedAt =
      state.status === "ready" ? state.generatedAt : null;
    try {
      const res = await fetch(
        `/api/datasources/${encodeURIComponent(sourceId)}/schema-card/refresh`,
        { method: "POST", headers: { ...authHeaders() } }
      );
      if (res.status === 202) {
        toast(t("datasource.schema.toast.rebuildStarted"), "info");
        // 轮询直至时间戳更新（重建完成）或次数耗尽
        let attempts = 0;
        const poll = async () => {
          attempts++;
          const next = await load();
          const done =
            next !== null &&
            next.status === "ready" &&
            !next.stale &&
            next.generatedAt !== prevGeneratedAt;
          if (done) {
            toast(t("datasource.schema.toast.updated"), "success");
            setRefreshing(false);
            return;
          }
          if (attempts >= 6) {
            setRefreshing(false);
            return;
          }
          pollTimer.current = setTimeout(() => void poll(), 800);
        };
        pollTimer.current = setTimeout(() => void poll(), 800);
      } else {
        toast(t("datasource.schema.toast.rebuildFailed"), "error");
        setRefreshing(false);
      }
    } catch {
      toast(t("datasource.schema.toast.rebuildNetworkError"), "error");
      setRefreshing(false);
    }
  }, [refreshing, state, sourceId, load, t]);

  const label =
    state.status === "loading"
      ? t("datasource.schema.loading")
      : state.status === "none"
        ? t("datasource.schema.none")
        : `${t("datasource.schema.ready", { time: formatSessionTime(state.generatedAt) })}${state.stale ? t("datasource.schema.rebuilding") : ""}`;

  return (
    <div className="flex items-center gap-2 text-2xs text-foreground-faint">
      <Table2 className="w-3 h-3 shrink-0" />
      <span className="flex-1 truncate">{label}</span>
      <Hint label={t("datasource.schema.refreshHint")}>
        <button
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label={t("datasource.schema.refreshAria", { name: sourceId })}
          className="p-1 rounded text-foreground-faint hover:text-brand-fg hover:bg-brand-soft disabled:opacity-50 transition-colors"
        >
          {refreshing ? (
            <Spinner label={t("common.loading")} size="sm" className="size-3" />
          ) : (
            <RefreshCw className="w-3 h-3" />
          )}
        </button>
      </Hint>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AppPresetQuery } from "@ginkgolab/app-sdk";

export interface PresetQueryView {
  id: string;
  title: string;
  query: string;
}

/**
 * 推荐列表（声明式单轨）：应用经 resolvePresetQueries 插槽提供运行时解析
 * （如方法卡合并集），未声明则回落静态 presetQueries。宿主零应用语义。
 * 未声明 resolver 时不触发任何 setState（避免 effect 内同步 setState 级联渲染）。
 */
export function usePresetQueries(options: {
  /** 当前应用定义（插槽与静态声明来源） */
  app: { client: { resolvePresetQueries?: () => Promise<AppPresetQuery[]>; presetQueries?: AppPresetQuery[] } };
  /** 当前应用 ID（插槽解析结果按 appId 绑定，切换应用后丢弃过期解析） */
  appId: string;
  /** 推荐项选中后的填入目标（只填输入框不直接发送，用户可修改后自行提交） */
  setInput: (value: string) => void;
}): { presetQueries: PresetQueryView[]; handlePresetSelect: (preset: string) => void } {
  const { app, appId, setInput } = options;
  const [runtimePresets, setRuntimePresets] = useState<{
    appId: string;
    list: AppPresetQuery[];
  } | null>(null);
  useEffect(() => {
    const resolve = app.client.resolvePresetQueries;
    if (!resolve) return;
    let cancelled = false;
    resolve()
      .then((list) => {
        if (!cancelled) setRuntimePresets({ appId, list });
      })
      .catch(() => {
        if (!cancelled) setRuntimePresets({ appId, list: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [app, appId]);
  const presetQueries = useMemo(() => {
    const fromSlot =
      runtimePresets && runtimePresets.appId === appId
        ? runtimePresets.list
        : null;
    const source =
      fromSlot && fromSlot.length > 0
        ? fromSlot
        : app.client.presetQueries ?? [];
    return source.map((p, idx) => ({
      id: p.id ?? `preset-${idx}`,
      title: p.category ?? p.text,
      query: p.text,
    }));
  }, [runtimePresets, app, appId]);
  // 推荐项只填入输入框不直接发送：用户可修改后自行提交
  // （提交时走常规 plan-first/execute 判定，与手输一致）
  const handlePresetSelect = useCallback(
    (msg: string) => {
      setInput(msg);
    },
    [setInput]
  );
  return { presetQueries, handlePresetSelect };
}

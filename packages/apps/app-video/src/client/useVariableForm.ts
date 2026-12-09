"use client";

/**
 * G2b 变量表单 hook（自 VideoWorkspace.tsx 抽出）：确定性编辑工程变量的
 * 草稿状态机——读取声明清单 → 草稿填充（保留未保存编辑）→ 保存写回
 * （零 LLM 往返）→ 故事板重拉 + 草稿对齐新 default。
 */
import { useCallback, useState } from "react";
import type { ActionRequest, ActionResponse, VariableGroup } from "./workspaceTypes";

export function useVariableForm(
  callAction: (action: string, payload?: Record<string, unknown>) => Promise<ActionResponse | null>,
  setError: (msg: string | null) => void,
  reloadSnapshots: () => Promise<void>
) {
  const [varGroups, setVarGroups] = useState<VariableGroup[]>([]);
  const [varWarnings, setVarWarnings] = useState<string[]>([]);
  /** 草稿：key = `${file}#${id}`，值统一字符串（boolean 用 "true"/"false"，保存时还原） */
  const [varDraft, setVarDraft] = useState<Record<string, string>>({});
  const [varLoading, setVarLoading] = useState(false);
  const [varSaving, setVarSaving] = useState(false);
  /** 保存结果提示（含 re-snapshot 数与降级警告） */
  const [varSavedMsg, setVarSavedMsg] = useState<string | null>(null);

  /** 变量表单加载：声明清单 → 草稿（已有草稿保留用户未保存编辑；不清保存消息——保存成功路径会复用它对齐草稿） */
  const loadVariables = useCallback(async () => {
    setVarLoading(true);
    const r = await callAction("video_list_variables");
    if (r?.ok) {
      setVarGroups(r.groups ?? []);
      setVarWarnings(r.warnings ?? []);
      setVarDraft((prev) => {
        const next = { ...prev };
        for (const g of r.groups ?? []) {
          for (const v of g.vars) {
            const key = `${g.file}#${v.id}`;
            if (next[key] === undefined) {
              next[key] = v.default == null ? "" : String(v.default);
            }
          }
        }
        return next;
      });
    } else if (r?.error) {
      setError(r.error);
    }
    setVarLoading(false);
  }, [callAction, setError]);

  /** 保存变量：确定性写回（零 LLM 往返）；成功后刷新故事板（服务端已自动 re-snapshot） */
  const saveVariables = useCallback(async () => {
    const updates: { file: string; id: string; value: unknown }[] = [];
    for (const g of varGroups) {
      for (const v of g.vars) {
        const key = `${g.file}#${v.id}`;
        const raw = varDraft[key];
        if (raw === undefined) continue;
        const current = v.type === "boolean" ? String(v.default === true) : v.default == null ? "" : String(v.default);
        if (raw === current) continue; // 未改动不发送（减小重拍面）
        updates.push({
          file: g.file,
          id: v.id,
          value:
            v.type === "boolean" ? raw === "true" : v.type === "number" ? Number(raw) : raw,
        });
      }
    }
    if (updates.length === 0) {
      setVarSavedMsg("没有改动需要保存");
      return;
    }
    setVarSaving(true);
    setVarSavedMsg(null);
    const r = await callAction("video_save_variables", { updates });
    if (r?.ok) {
      const count = r.resnapshots?.reduce((n, s) => n + (s.files?.length ?? 0), 0) ?? 0;
      setVarSavedMsg(
        `已保存 ${r.updated?.reduce((n, u) => n + u.ids.length, 0) ?? 0} 个变量` +
          (count > 0 ? `，故事板已重拍 ${count} 帧` : "") +
          (r.warnings?.length ? `；${r.warnings.join("；")}` : "")
      );
      // 故事板缓存刷新 + 草稿对齐新 default（服务端已是真相）
      await reloadSnapshots();
      await loadVariables();
    } else if (r?.error) {
      setVarSavedMsg(`保存失败：${r.error}`);
    }
    setVarSaving(false);
  }, [varGroups, varDraft, callAction, loadVariables, reloadSnapshots]);

  return {
    varGroups,
    varWarnings,
    varDraft,
    setVarDraft,
    varLoading,
    varSaving,
    varSavedMsg,
    setVarSavedMsg,
    loadVariables,
    saveVariables,
  };
}

export type VariableForm = ReturnType<typeof useVariableForm>;

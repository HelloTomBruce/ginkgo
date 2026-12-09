"use client";

/** 变量 Tab：G2b 确定性编辑表单（string/number/color/boolean/enum 五类控件）。 */
import { Select } from "@ginkgolab/components/ui/select";
import type { VariableForm } from "../useVariableForm";

export function VariablesPanel({ form }: { form: VariableForm }) {
  const {
    varGroups,
    varWarnings,
    varDraft,
    setVarDraft,
    varLoading,
    varSaving,
    varSavedMsg,
    saveVariables,
  } = form;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="font-medium text-foreground">
          工程变量（{varGroups.reduce((n, g) => n + g.vars.length, 0)}）
        </div>
        <span className="text-[10px] text-foreground-faint">改文案/换色零 LLM 往返：保存直接写回工程文件</span>
        <button
          type="button"
          onClick={() => void saveVariables()}
          disabled={varLoading || varSaving || varGroups.length === 0}
          className="ml-auto px-3 py-1 rounded-md bg-brand-solid hover:bg-brand-solid-hover text-white text-[11px] font-medium transition-colors disabled:opacity-40"
          data-testid="video-vars-save"
        >
          {varSaving ? "保存中…" : "保存并刷新故事板"}
        </button>
      </div>
      {varSavedMsg && (
        <div className="text-[11px] text-success-fg" data-testid="video-vars-msg">{varSavedMsg}</div>
      )}
      {varWarnings.length > 0 && (
        <div className="text-[11px] text-warning-fg">{varWarnings.join("；")}</div>
      )}
      {varLoading ? (
        <div>读取工程变量声明…</div>
      ) : varGroups.length === 0 ? (
        <div>
          工程还没有声明变量：工程侧在 index.html / 场景文件的
          data-composition-variables 里声明（string / number / color / boolean / enum）后，
          这里会出现可直改的表单。
        </div>
      ) : (
        varGroups.map((g) => (
          <div key={g.file} className="rounded-lg border border-border p-3 space-y-2">
            <div className="flex items-center gap-2 text-[11px] text-foreground-faint font-mono">
              <span className="truncate">📄 {g.file}</span>
              {g.compositionId && (
                <span className="bg-muted px-1.5 rounded-full shrink-0">合成 {g.compositionId}</span>
              )}
            </div>
            {g.vars.map((v) => {
              const key = `${g.file}#${v.id}`;
              const value = varDraft[key] ?? "";
              const set = (next: string) => setVarDraft((p) => ({ ...p, [key]: next }));
              return (
                <label key={key} className="flex items-center gap-2 min-w-0" data-testid={`video-var-${v.id}`}>
                  <span className="w-28 shrink-0 truncate text-foreground" title={v.label ?? v.id}>
                    {v.label ?? v.id}
                  </span>
                  {v.type === "boolean" ? (
                    <input
                      type="checkbox"
                      checked={value === "true"}
                      onChange={(e) => set(e.target.checked ? "true" : "false")}
                      className="accent-brand-solid"
                    />
                  ) : v.type === "enum" ? (
                    <Select
                      value={value}
                      onChange={set}
                      options={(v.options ?? []).map((o) => ({
                        value: o.value,
                        label: o.label ?? o.value,
                      }))}
                      className="flex-1 min-w-0"
                    />
                  ) : v.type === "color" ? (
                    <span className="flex items-center gap-1.5 flex-1 min-w-0">
                      <input
                        type="color"
                        value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : "#000000"}
                        onChange={(e) => set(e.target.value)}
                        className="w-8 h-7 rounded border border-border cursor-pointer bg-transparent"
                      />
                      <input
                        type="text"
                        value={value}
                        onChange={(e) => set(e.target.value)}
                        placeholder="#RRGGBB"
                        className="flex-1 min-w-0 bg-muted border border-border rounded-md px-2 py-1 font-mono text-foreground"
                      />
                    </span>
                  ) : (
                    <input
                      type={v.type === "number" ? "number" : "text"}
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      placeholder={v.type === "number" ? undefined : v.placeholder}
                      min={v.min}
                      max={v.max}
                      step={v.step}
                      maxLength={v.maxLength}
                      className="flex-1 min-w-0 bg-muted border border-border rounded-md px-2 py-1 text-foreground"
                    />
                  )}
                  {v.type === "number" && v.unit && (
                    <span className="text-[10px] text-foreground-faint shrink-0">{v.unit}</span>
                  )}
                </label>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
}

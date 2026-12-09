"use client";

/** 检查 Tab：check --json 结构化结论（通过/错误/警告横幅 + finding 卡片 + 原始 JSON）。 */
import { parseCheck } from "../parseCheck";

export function CheckPanel({ check, loading }: { check: string; loading: boolean }) {
  const parsed = parseCheck(check);
  if (!parsed) {
    return (
      <pre className="whitespace-pre-wrap font-mono text-[11px] text-foreground m-0">
        {loading
          ? "正在执行工程检查（hyperframes check，首次较慢）…"
          : check || "（点开本 Tab 加载）"}
      </pre>
    );
  }
  const { findings } = parsed;
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.length - errors;
  const pass = findings.length === 0;
  return (
    <div className="space-y-2">
      <div
        className={`rounded-md border px-3 py-2 text-xs font-medium ${
          pass
            ? "border-success-border bg-success-soft/40 text-success-fg"
            : errors > 0
              ? "border-danger-border bg-danger-soft/40 text-danger-fg"
              : "border-warning-border bg-warning-soft/40 text-warning-fg"
        }`}
      >
        {pass
          ? "✓ check 全绿：可以 snapshot / render"
          : errors > 0
            ? `✗ ${errors} 个 error · ${warnings} 个 warning——修掉全部 error 后才能 snapshot / render`
            : `⚠ ${warnings} 个 warning——建议权衡处理`}
      </div>
      {findings.map((f, i) => (
        <div
          key={i}
          className="rounded-md border border-border bg-muted/30 px-3 py-2 space-y-1"
          data-check-rule={f.rule}
        >
          <div className="flex items-center gap-2">
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                f.severity === "error"
                  ? "bg-danger-soft/40 text-danger-fg"
                  : "bg-warning-soft/40 text-warning-fg"
              }`}
            >
              {f.severity}
            </span>
            <code className="font-mono text-[11px] text-foreground">{f.rule}</code>
          </div>
          {f.message && <div className="text-foreground-subtle">{f.message}</div>}
          {f.fix && (
            <div className="text-[11px]">
              <span className="text-foreground font-medium">Fix:</span> {f.fix}
            </div>
          )}
        </div>
      ))}
      <details className="pt-1">
        <summary className="cursor-pointer text-foreground-subtle">原始 JSON</summary>
        <pre className="whitespace-pre-wrap font-mono text-[10px] mt-1">{check}</pre>
      </details>
    </div>
  );
}

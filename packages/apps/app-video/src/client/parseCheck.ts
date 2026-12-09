/**
 * check --json 的容错解析（纯函数，可直测）。
 *
 * 不锁定顶层结构——深遍历收集「含 rule/ruleId/code + message 的对象」作为
 * finding，严重级从所在数组的键名（errors/violations → error；warnings →
 * warning）、元素 severity 字段或调用方提示推导；CLI 可能在 JSON 前后输出
 * 横幅行，解析前截取首个 { 到末个 } 的主体。
 */
export type CheckFinding = {
  rule: string;
  message: string;
  fix?: string;
  severity: "error" | "warning";
};

export function parseCheck(output: string): { findings: CheckFinding[] } | null {
  if (!output?.trim()) return null;
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let data: unknown;
  try {
    data = JSON.parse(output.slice(start, end + 1));
  } catch {
    return null;
  }
  const findings: CheckFinding[] = [];
  const visit = (node: unknown, depth: number, hint?: "error" | "warning"): void => {
    if (depth > 8 || node == null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      const arr = node as unknown[];
      const objs = arr.filter(
        (it): it is Record<string, unknown> => it != null && typeof it === "object"
      );
      if (
        objs.length > 0 &&
        objs.some((it) => "rule" in it || "ruleId" in it || "code" in it)
      ) {
        for (const o of objs) {
          const sevRaw = typeof o.severity === "string" ? o.severity : undefined;
          const severity: "error" | "warning" =
            sevRaw && /warn/i.test(sevRaw)
              ? "warning"
              : hint ?? (sevRaw && /error/i.test(sevRaw) ? "error" : "error");
          findings.push({
            rule: String(o.rule ?? o.ruleId ?? o.code ?? o.name ?? "unknown"),
            message: String(o.message ?? o.msg ?? o.description ?? ""),
            // 修复指引字段容错：fix / hint / remediation / suggestion 任一命中即可
            fix: (() => {
              const v = o.fix ?? o.hint ?? o.remediation ?? o.suggestion;
              return v == null ? undefined : String(v);
            })(),
            severity,
          });
        }
        return;
      }
      arr.forEach((it) => visit(it, depth + 1, hint));
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      let next = hint;
      if (/warn/i.test(k)) next = "warning";
      else if (/error|violat/i.test(k)) next = "error";
      visit(v, depth + 1, next);
    }
  };
  visit(data, 0);
  return { findings };
}

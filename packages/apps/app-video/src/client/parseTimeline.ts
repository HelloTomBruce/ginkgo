/**
 * timeline --json 的容错解析（纯函数，可直测）。
 *
 * CLI 输出形状可能演进，这里深遍历收集「带数值 absStart/start 与 absEnd/end
 * 的对象」作为 clip，不锁定顶层结构；解析失败返回 null，Tab 回落展示原始 JSON。
 */
export type TimelineClip = { idx: number; label: string; start: number; end: number; lane: number };

export function parseTimeline(
  output: string,
  labels?: Record<string, string>
): { clips: TimelineClip[]; total: number } | null {
  if (!output?.trim()) return null;
  let data: unknown;
  try {
    data = JSON.parse(output);
  } catch {
    return null;
  }
  const clips: TimelineClip[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8 || clips.length >= 500 || node == null) return;
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof node === "object") {
      const obj = node as Record<string, unknown>;
      const start = Number(obj.absStart ?? obj.start);
      const end = Number(obj.absEnd ?? obj.end);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        const label =
          (obj.name ?? obj.label ?? obj.file ?? obj.id ?? obj.compositionId ?? "clip") + "";
        const lane = Number(obj.lane ?? obj.trackIndex ?? obj.track ?? 1) || 1;
        clips.push({ idx: clips.length, label, start, end, lane });
      }
      Object.values(obj).forEach((v) => visit(v, depth + 1));
    }
  };
  visit(data, 0);
  if (clips.length === 0) return null;
  // 语义命名：优先服务端标签（composition-id · 标题文案），否则文件名美化
  // （去 compositions/ 前缀与 .html 后缀；index → 主时间线）
  const prettify = (raw: string): string => {
    if (labels?.[raw]) return labels[raw];
    const s = raw
      .replace(/^\.?\//, "")
      .replace(/^compositions\//, "")
      .replace(/\.html?$/, "");
    if (labels?.[s]) return labels[s];
    return s === "index" ? "主时间线" : s || raw;
  };
  for (const c of clips) c.label = prettify(c.label);
  const total = Math.max(...clips.map((c) => c.end));
  return { clips, total: total > 0 ? total : 1 };
}

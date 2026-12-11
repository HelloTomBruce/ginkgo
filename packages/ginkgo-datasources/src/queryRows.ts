/**
 * 查询行提取（纯函数，零依赖）。
 *
 * 从工具结果中提取「记录行数组」：顶层数组，或常见包裹键
 * （rows/data/items/list/records/results）下的数组。其余形态（标量/嵌套/
 * 非对象元素）返回 null——无法与行消费方匹配。
 *
 * 归属：MCP 工具结果 → 行数组的协议级解析是数据源能力（distinct 拉取 /
 * 物化预览等消费方共用），原实现住在 analytics isomorphic（§4.1 下沉），
 * analytics 侧改为再导出（保持 isomorphic 出口形态不变）。
 */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function extractQueryRows(
  result: unknown
): Record<string, unknown>[] | null {
  const asRows = (v: unknown): Record<string, unknown>[] | null =>
    Array.isArray(v) && v.length > 0 && v.every(isPlainObject)
      ? (v as Record<string, unknown>[])
      : null;
  if (Array.isArray(result)) return asRows(result);
  if (isPlainObject(result)) {
    for (const key of ["rows", "data", "items", "list", "records", "results"]) {
      if (Array.isArray(result[key])) {
        const rows = asRows(result[key]);
        if (rows) return rows;
      }
    }
  }
  return null;
}

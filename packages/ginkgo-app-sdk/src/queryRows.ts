/**
 * 查询行提取（纯函数，零依赖）。
 *
 * 从工具结果中提取「记录行数组」：顶层数组，或常见包裹键
 * （rows/data/items/list/records/results）下的数组。其余形态（标量/嵌套/
 * 非对象元素）返回 null——无法与行消费方匹配。
 *
 * 归属：MCP 工具结果 → 行数组的协议级解析是**工具结果协议**（与 toolResult.ts
 * 的 toolFailure 同属工具结果形状的协议级归一化），住在 L0 协议层——
 * 数据源能力包（distinct 拉取）与看板组件包（生成期捕获/刷新回填）各自消费，
 * 两者互不依赖（能力间互不 import）。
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

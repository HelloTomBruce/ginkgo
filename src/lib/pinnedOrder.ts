/**
 * 置顶排序比较器（域中立：会话列表与工作区列表共用）。
 *
 * 独立成模块的原因：原先住在 sessionStorage（会话域），导致工作区存储
 * （workspaceStore）反向依赖会话域模块——排序是纯数据语义，放中立层让
 * 两个域同层引用，依赖方向干净。
 */

/**
 * 置顶优先排序比较器（服务端列表、客户端状态、测试 mock 共用）：
 * - 已置顶排在未置顶前；
 * - 同为置顶按 pinnedAt 降序（后置顶的在最前）；
 * - 未置顶按 updatedAt 降序，其次 createdAt 降序。
 */
export function comparePinnedRecords(
  a: { pinnedAt?: number; updatedAt: number; createdAt: number },
  b: { pinnedAt?: number; updatedAt: number; createdAt: number }
): number {
  const aPinned = typeof a.pinnedAt === "number" ? a.pinnedAt : 0;
  const bPinned = typeof b.pinnedAt === "number" ? b.pinnedAt : 0;
  if (aPinned !== bPinned) return bPinned - aPinned;
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt;
}

/**
 * 置顶优先排序（保持未置顶项原有相对顺序，供工作区列表复用）。
 */
export function sortPinnedFirst<T extends { pinnedAt?: number }>(
  list: readonly T[]
): T[] {
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const item of list) {
    if (typeof item.pinnedAt === "number" && item.pinnedAt > 0) {
      pinned.push(item);
    } else {
      unpinned.push(item);
    }
  }
  pinned.sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  return [...pinned, ...unpinned];
}

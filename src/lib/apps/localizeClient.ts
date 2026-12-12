import type { AppClientContract } from "@ginkgolab/app-sdk";
import { getLocale } from "@/i18n";

/**
 * 应用客户端契约的本地化解析（docs/i18n-plan.md §4.1）。
 *
 * 解析顺序固定为 `messages[locale]?.[field] ?? 扁平字段`：
 * - 标量字段（welcomeMessage / defaultSessionTitle / workspaceTitle / streamingHint）
 *   有覆盖即替换；
 * - presetQueries 按条目 id 覆盖 text（仅对声明了 id 的条目；无 id 条目保持原文）；
 * - sidebarTabs 按 key 覆盖 label（description 保持原文）。
 *
 * 未声明 messages 或当前语言无覆盖时**原样返回入参**（引用不变），调用方
 * 可据此做 memo 优化；有覆盖时返回新对象，不修改入参。
 */
export function localizeClientContract(
  client: AppClientContract,
  locale: string = getLocale()
): AppClientContract {
  const overlay = client.messages?.[locale];
  if (!overlay) return client;

  const next: AppClientContract = { ...client };
  if (overlay.welcomeMessage !== undefined) next.welcomeMessage = overlay.welcomeMessage;
  if (overlay.defaultSessionTitle !== undefined)
    next.defaultSessionTitle = overlay.defaultSessionTitle;
  if (overlay.workspaceTitle !== undefined) next.workspaceTitle = overlay.workspaceTitle;
  if (overlay.streamingHint !== undefined) next.streamingHint = overlay.streamingHint;
  if (overlay.presetQueries) {
    const byId = overlay.presetQueries;
    next.presetQueries = client.presetQueries.map((query) =>
      query.id !== undefined && byId[query.id] !== undefined
        ? { ...query, text: byId[query.id] }
        : query
    );
  }
  if (overlay.sidebarTabs && client.sidebarTabs) {
    const byKey = overlay.sidebarTabs;
    next.sidebarTabs = client.sidebarTabs.map((tab) =>
      byKey[tab.key] !== undefined ? { ...tab, label: byKey[tab.key] } : tab
    );
  }
  return next;
}

import type { AppClientContract } from "@ginkgolab/app-sdk";
import { getLocale } from "@/i18n";

/**
 * 应用客户端契约的本地化解析（docs/i18n-plan.md §4.1）。
 *
 * **单一语言轴**：本函数只解析**界面语言**覆盖——`messages[locale]?.[field] ?? 扁平字段`。
 * planConfirm.patterns 属**输出语言轴**，不在此解析（由匹配点按
 * `patternsByOutputLocale` 实时取用，见 messageExtensions 契约注释）。
 *
 * 覆盖段（评审 O2/覆盖面补全）：
 * - 标量字段（welcomeMessage / defaultSessionTitle / workspaceTitle / streamingHint /
 *   workspaceTitle）有覆盖即替换；
 * - presetQueries 按条目 id 覆盖 text（仅对声明了 id 的条目；无 id 条目保持原文）；
 * - sidebarTabs / sidebarQuickActions 按 key 覆盖 label；
 * - toolRenderers 按 toolName 覆盖 title；
 * - approvalRules 按 toolName 覆盖 title / defaultRejectFeedback；
 * - messageExtensions 覆盖 label / actionPrompt / title / buttonLabel / toolSettledHint
 *   （**不含 patterns**——输出语言轴）。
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
  // manifest 层显示字段覆盖（v0.5：appName/appDescription/appCategory）
  if (overlay.appName !== undefined) next.appName = overlay.appName;
  if (overlay.appDescription !== undefined) next.appDescription = overlay.appDescription;
  if (overlay.appCategory !== undefined) next.appCategory = overlay.appCategory;
  if (overlay.defaultSessionTitle !== undefined)
    next.defaultSessionTitle = overlay.defaultSessionTitle;
  if (overlay.workspaceTitle !== undefined)
    next.workspaceTitle = overlay.workspaceTitle;
  if (overlay.streamingHint !== undefined)
    next.streamingHint = overlay.streamingHint;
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
  if (overlay.sidebarQuickActions && client.sidebarQuickActions) {
    const byKey = overlay.sidebarQuickActions;
    next.sidebarQuickActions = client.sidebarQuickActions.map((action) =>
      byKey[action.key] !== undefined ? { ...action, label: byKey[action.key] } : action
    );
  }
  if (overlay.toolRenderers && client.toolRenderers) {
    const byName = overlay.toolRenderers;
    next.toolRenderers = client.toolRenderers.map((spec) =>
      byName[spec.toolName] !== undefined && spec.title !== undefined
        ? { ...spec, title: byName[spec.toolName] }
        : spec
    );
  }
  if (overlay.approvalRules && client.approvalRules) {
    const byName = overlay.approvalRules;
    next.approvalRules = client.approvalRules.map((rule) => {
      const patch = byName[rule.toolName];
      if (!patch) return rule;
      return {
        ...rule,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.defaultRejectFeedback !== undefined
          ? { defaultRejectFeedback: patch.defaultRejectFeedback }
          : {}),
      };
    });
  }
  if (overlay.messageExtensions && client.messageExtensions) {
    const extOverlay = overlay.messageExtensions;
    const base = client.messageExtensions;
    const merged: AppClientContract["messageExtensions"] = { ...base };
    if (extOverlay.planConfirm && base?.planConfirm) {
      merged.planConfirm = {
        ...base.planConfirm,
        ...(extOverlay.planConfirm.label !== undefined
          ? { label: extOverlay.planConfirm.label }
          : {}),
        ...(extOverlay.planConfirm.actionPrompt !== undefined
          ? { actionPrompt: extOverlay.planConfirm.actionPrompt }
          : {}),
      };
    }
    if (extOverlay.completion && base?.completion) {
      merged.completion = {
        ...base.completion,
        ...(extOverlay.completion.title !== undefined
          ? { title: extOverlay.completion.title }
          : {}),
        ...(extOverlay.completion.buttonLabel !== undefined
          ? { buttonLabel: extOverlay.completion.buttonLabel }
          : {}),
        ...(extOverlay.completion.actionPrompt !== undefined
          ? { actionPrompt: extOverlay.completion.actionPrompt }
          : {}),
      };
    }
    if (extOverlay.toolSettledHint !== undefined) {
      merged.toolSettledHint = extOverlay.toolSettledHint;
    }
    next.messageExtensions = merged;
  }
  return next;
}

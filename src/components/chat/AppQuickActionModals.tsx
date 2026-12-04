"use client";

import type { AppQuickActionModalProps } from "@ginkgolab/app-sdk";
import type { AppDefinition } from "@/types/app";

/**
 * 应用自治弹层（sidebarQuickActions 声明 Component 的快捷动作组件插槽）。
 * 宿主零应用语义通用渲染：只按声明挂载组件、统一管理 open 状态。
 */
export function AppQuickActionModals({
  app,
  openKey,
  onClose,
  onSelectPrompt,
  request,
}: {
  app: AppDefinition;
  openKey: string | null;
  onClose: () => void;
  onSelectPrompt?: AppQuickActionModalProps["onSelectPrompt"];
  request?: AppQuickActionModalProps["request"];
}) {
  return (
    <>
      {(app.client.sidebarQuickActions ?? [])
        .filter(
          (
            a
          ): a is typeof a & {
            Component: NonNullable<typeof a.Component>;
          } => Boolean(a.Component)
        )
        .map((a) => {
          const ActionComponent = a.Component;
          return (
            <ActionComponent
              key={a.key}
              open={openKey === a.key}
              onClose={onClose}
              onSelectPrompt={onSelectPrompt}
              request={request}
            />
          );
        })}
    </>
  );
}

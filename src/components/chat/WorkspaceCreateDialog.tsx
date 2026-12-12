"use client";

import { useCallback, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ginkgolab/components/ui/dialog";
import { Button } from "@ginkgolab/components/ui/button";
import { getLocale, useLocale } from "@/i18n";

export interface CreatedWorkspace {
  id: string;
  name: string;
  path?: string;
}

/**
 * 新建工作区对话框（**回退入口**）。
 *
 * 主流程在 ChatSidebar：点击「新建工作区」直接唤起系统文件夹选择框
 * （见 nativeFolderPicker.ts）。只有选择器取消过快（<2s，大概率是框没
 * 获得焦点就被系统取消）或不可用时才打开本对话框，此时**手输绝对路径**
 * 是确定性主入口，「浏览…」用于重试系统选择器。
 *
 * 历史说明：曾以手输为主入口（因服务进程弹框在无前台焦点时可能静默取消），
 * 后按三态分类 + 快取消判定改为「选择器优先、手输回退」——快取消判定
 * （人类不可能在 2s 内完成选择）把「点了没反应」从静默变成有提示的回退。
 */
export function WorkspaceCreateDialog({
  open,
  appId,
  notice,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  appId: string;
  /** 打开时的回退原因提示（选择器不可用/被系统取消等），空串或 null 不显示 */
  notice?: string | null;
  onOpenChange: (open: boolean) => void;
  onCreated: (workspace: CreatedWorkspace) => void;
}) {
  const { t } = useLocale();
  const [pathInput, setPathInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);

  // 关闭即重置（下次打开天然干净）：放在事件回调而非 effect 里，
  // 避免 effect 内同步 setState 引发的级联渲染（react-hooks/set-state-in-effect）
  const resetForm = useCallback(() => {
    setPathInput("");
    setError(null);
    setHint(null);
    setSubmitting(false);
    setPicking(false);
  }, []);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) resetForm();
      onOpenChange(next);
    },
    [onOpenChange, resetForm]
  );

  const mount = useCallback(
    async (payload: { path?: string }) => {
      const res = await fetch("/api/workspace/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // locale：服务端按此渲染原生框标题与失败提示
        body: JSON.stringify({ appId, locale: getLocale(), ...payload }),
      });
      return { res, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    [appId]
  );

  const handlePick = useCallback(async () => {
    setPicking(true);
    setError(null);
    setHint(null);
    try {
      const { res, data } = await mount({});
      if (data.canceled) {
        setHint(t("workspace.dialog.emptyPickHint"));
        return;
      }
      if (data.workspace) {
        resetForm();
        onCreated(data.workspace as CreatedWorkspace);
        return;
      }
      setError(
        typeof data.error === "string"
          ? data.hint
            ? `${data.error}。${data.hint}`
            : data.error
          : t("workspace.dialog.pickHttpFailed", { status: res.status })
      );
    } catch {
      setError(t("workspace.dialog.pickInvokeFailed"));
    } finally {
      setPicking(false);
    }
  }, [mount, onCreated, resetForm, t]);

  const handleSubmit = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const value = pathInput.trim();
      if (!value) {
        setError(t("workspace.dialog.pathRequired"));
        return;
      }
      setSubmitting(true);
      setError(null);
      setHint(null);
      try {
        const { res, data } = await mount({ path: value });
        if (data.workspace) {
          resetForm();
          onCreated(data.workspace as CreatedWorkspace);
          return;
        }
        setError(
          typeof data.error === "string" ? data.error : t("workspace.dialog.mountHttpFailed", { status: res.status })
        );
      } catch {
        setError(t("workspace.dialog.mountFailed"));
      } finally {
        setSubmitting(false);
      }
    },
    [pathInput, mount, onCreated, resetForm, t]
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{t("workspace.create")}</DialogTitle>
            <DialogDescription>
              {t("workspace.dialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-4">
            {notice && (
              <p className="text-11 text-foreground-subtle leading-relaxed border border-border-subtle rounded-lg px-3 py-2 bg-muted">
                {notice}
              </p>
            )}
            <label
              htmlFor="workspace-path-input"
              className="text-xs font-medium text-foreground"
            >
              {t("workspace.dialog.pathLabel")}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="workspace-path-input"
                type="text"
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder={t("workspace.dialog.pathPlaceholder")}
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-border bg-background text-xs text-foreground placeholder:text-foreground-faint focus:outline-none focus:ring-2 focus:ring-brand-border"
                autoComplete="off"
                spellCheck={false}
              />
              <Button
                type="button"
                variant="outline"
                onClick={handlePick}
                disabled={picking || submitting}
                className="shrink-0 text-xs"
                title={t("workspace.dialog.browseHint")}
              >
                {picking ? t("workspace.picker.picking") : t("workspace.dialog.browse")}
              </Button>
            </div>
            <p className="text-11 text-foreground-subtle leading-relaxed">
              {t("workspace.dialog.browseHelp")}
            </p>
            {error && (
              <p className="text-11 text-danger-fg font-medium leading-relaxed">
                {error}
              </p>
            )}
            {hint && (
              <p className="text-11 text-foreground-subtle leading-relaxed">
                {hint}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={submitting || picking}>
              {submitting ? t("workspace.dialog.mounting") : t("workspace.dialog.mount")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

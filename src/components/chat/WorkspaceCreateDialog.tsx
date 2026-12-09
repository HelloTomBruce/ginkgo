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
        body: JSON.stringify({ appId, ...payload }),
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
        setHint("未获取到文件夹，可直接在上方输入绝对路径后挂载");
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
          : `选择文件夹失败（HTTP ${res.status}）`
      );
    } catch {
      setError("唤起系统文件夹选择器失败，请直接输入绝对路径");
    } finally {
      setPicking(false);
    }
  }, [mount, onCreated, resetForm]);

  const handleSubmit = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const value = pathInput.trim();
      if (!value) {
        setError("请填写工作区目录的绝对路径");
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
          typeof data.error === "string" ? data.error : `挂载失败（HTTP ${res.status}）`
        );
      } catch {
        setError("挂载工作区请求失败，请重试");
      } finally {
        setSubmitting(false);
      }
    },
    [pathInput, mount, onCreated, resetForm]
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>新建工作区</DialogTitle>
            <DialogDescription>
              挂载一个本地目录作为会话工作区，产物与会话记录将归属该目录。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-4">
            {notice && (
              <p className="text-[11px] text-foreground-subtle leading-relaxed border border-border-subtle rounded-lg px-3 py-2 bg-muted">
                {notice}
              </p>
            )}
            <label
              htmlFor="workspace-path-input"
              className="text-xs font-medium text-foreground"
            >
              目录绝对路径
            </label>
            <div className="flex items-center gap-2">
              <input
                id="workspace-path-input"
                type="text"
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="/Users/you/code/my-project 或 ~/code/my-project"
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
                title="重试系统文件夹选择框"
              >
                {picking ? "选择中…" : "浏览…"}
              </Button>
            </div>
            <p className="text-[11px] text-foreground-subtle leading-relaxed">
              「浏览…」会再次唤起系统选择框；若服务运行在无图形界面的环境
              （SSH / 后台守护），请直接填写路径。
            </p>
            {error && (
              <p className="text-[11px] text-danger-fg font-medium leading-relaxed">
                {error}
              </p>
            )}
            {hint && (
              <p className="text-[11px] text-foreground-subtle leading-relaxed">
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
              取消
            </Button>
            <Button type="submit" disabled={submitting || picking}>
              {submitting ? "挂载中…" : "挂载工作区"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

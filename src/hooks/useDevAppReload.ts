"use client";

import { useEffect, useRef } from "react";
import { toast } from "@/lib/toast";

/**
 * dev-link 自动刷新（docs/cli-local-dev-plan.md §5.6）。
 *
 * `ginkgo dev` 模式下，CLI supervisor 监听应用构建产物并重启平台子进程；
 * 本 hook 轻量轮询 `GET /api/apps/dev-status`，`devRevision` 变化即整页刷新
 * （刷新后 /api/apps 与 client-entry 自然拿到新投影与新 IIFE，无需额外的
 * 客户端模块缓存失效协议）。
 *
 * 行为约定：
 * - 首次探测返回 enabled:false（非 dev 进程）→ 本 hook 静默退出，零持续开销；
 * - 页面隐藏（document.hidden）时暂停轮询，恢复可见立即补一次探测；
 * - 平台重启窗口期的请求失败静默忽略，恢复后 revision 变化才刷新；
 * - **流式输出保护**：模型生成中（busy）不刷新，延迟到本轮生成结束后再刷新，
 *   并提示一次（避免打断正在输出的回答）；
 * - 非 dev 模式不产生任何额外网络请求（探测一次即停）。
 */

const POLL_INTERVAL_MS = 1500;

export function useDevAppReload(
  isBusy = false,
  /** 刷新动作（默认整页 reload）；测试经此注入，避免 mock window.location */
  reloadPage: () => void = () => window.location.reload()
): void {
  // 记录上一次 revision：首次响应只建立基线不刷新，避免挂载即整页 reload
  const lastRevisionRef = useRef<string | null | undefined>(undefined);
  const busyRef = useRef(isBusy);
  const pendingReloadRef = useRef(false);
  // 渲染期不得写 ref（react-hooks 规则）：busy/reloadPage 快照经 effect 同步
  useEffect(() => {
    busyRef.current = isBusy;
  }, [isBusy]);
  const reloadRef = useRef(reloadPage);
  useEffect(() => {
    reloadRef.current = reloadPage;
  }, [reloadPage]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const probe = async () => {
      if (stopped) return;
      try {
        const res = await fetch("/api/apps/dev-status");
        if (res.ok) {
          const data = (await res.json()) as {
            enabled?: boolean;
            devRevision?: string | null;
          };
          if (!data.enabled) {
            stopped = true; // 非 dev 进程：本 hook 退出，不再轮询
            return;
          }
          const revision = data.devRevision ?? null;
          if (lastRevisionRef.current === undefined) {
            lastRevisionRef.current = revision;
          } else if (revision !== lastRevisionRef.current) {
            // revision 变化 = CLI 重启了平台且链接产物有更新
            if (busyRef.current) {
              // 生成中不打断：标记延迟刷新，生成结束由下方 effect 触发
              if (!pendingReloadRef.current) {
                pendingReloadRef.current = true;
                toast.info("本地开发应用已更新，当前回复生成结束后将刷新页面");
              }
            } else {
              reloadRef.current();
              return;
            }
          }
        }
        // 请求失败（平台重启中/网络抖动）：静默忽略，等待下一轮
      } catch {
        // 同上
      }
      if (!stopped && !document.hidden) {
        timer = setTimeout(() => void probe(), POLL_INTERVAL_MS);
      }
    };

    const handleVisibility = () => {
      if (stopped) return;
      if (!document.hidden && timer === null) {
        // 恢复可见：立即补一次探测，再由 probe 续排定时器
        timer = setTimeout(() => void probe(), 0);
      }
    };

    void probe();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // 流式输出保护：延迟刷新在生成结束后兑现（true→false 边沿触发一次）
  const wasBusyRef = useRef(isBusy);
  useEffect(() => {
    if (wasBusyRef.current && !isBusy && pendingReloadRef.current) {
      pendingReloadRef.current = false;
      reloadRef.current();
    }
    wasBusyRef.current = isBusy;
  }, [isBusy]);
}

"use client";

import { useMemo } from "react";
import type { ViewModelMessage } from "@/lib/uiMessage";

/**
 * 「此消息之后是否存在用户轮次」的 O(n) 反向累积（HITL 卡生命周期判定）。
 *
 * 此前在 messages.map 内联 `messages.slice(index + 1).some(...)`——流式期间
 * 每个增量 token 都触发全列表重渲染，长会话下是 O(n²) 扫描 + O(n²) 子数组
 * 拷贝。本 hook 一次反向累积成型，调用点退化为 O(1) 索引读取，布尔 prop
 * 保持 memo 友好。
 */
export function useLaterUserFlags(messages: ViewModelMessage[]): boolean[] {
  return useMemo(() => {
    const flags: boolean[] = new Array(messages.length);
    let seen = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      flags[i] = seen;
      if (messages[i]?.role === "user") seen = true;
    }
    return flags;
  }, [messages]);
}

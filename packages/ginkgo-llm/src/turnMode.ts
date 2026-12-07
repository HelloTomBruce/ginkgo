import type { TurnMode } from "@ginkgolab/app-sdk";

// 轮次语义的第一性定义在协议层（@ginkgolab/app-sdk）：只有 plan / build 两个档位；
// `confirm` 不是模式，而是"本轮由用户确认动作发起"的来源标记。

export interface NormalizedTurn {
  mode: TurnMode;
  confirm: boolean;
}

/**
 * 请求体 → 轮次语义（纯函数，单点归一）：
 * - `plan` → plan
 * - `execute`（旧客户端的确认轮）→ build + confirm
 * - `build` / `direct`（旧值）/ 缺省 / 非法值 → build，confirm 取 body.confirm
 * - `plan` + `confirm:true` 互斥：confirm 蕴含 build，按 build+confirm 处理
 */
export function normalizeTurn(
  rawMode: unknown,
  rawConfirm: unknown
): NormalizedTurn {
  const confirm = rawConfirm === true;
  if (rawMode === "plan") {
    return confirm ? { mode: "build", confirm: true } : { mode: "plan", confirm: false };
  }
  if (rawMode === "execute") return { mode: "build", confirm: true };
  return { mode: "build", confirm };
}


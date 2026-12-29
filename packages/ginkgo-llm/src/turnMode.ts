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

/**
 * 来源 C（会话态合议，elevate-only）：把宿主权威档位合议进归一产物。
 *
 * 合议方向在 llm 层单点收口（安全属性）：会话权威态**只能把「请求侧 plan（无
 * confirm）」提升为 build**——这正是「旧链路丢确认语义」事故的形态（请求
 * mode=plan 而会话落盘档位已是 build）；build→plan 的降档永不采信——降档语义
 * 归客户端切档流程（契约 §5.1 applyMode），服务端单方面降档会在会话档位字段
 * 的持久化时延竞态下打断正当 build 轮。其余组合（权威与请求一致 / 权威缺省 / confirm
 * 轮）一律以请求归一值为准。
 */
export function mergeAuthoritativeTurn(
  request: NormalizedTurn,
  authoritative?: NormalizedTurn
): NormalizedTurn {
  if (!authoritative) return request;
  if (request.mode === "plan" && !request.confirm && authoritative.mode === "build") {
    return { mode: "build", confirm: false };
  }
  return request;
}

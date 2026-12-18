/**
 * @ginkgolab/app-sdk · 轮次域
 * TurnMode（单轮语义）与任务收尾事件（AppTaskFinishEvent）——
 * 交互模式（InteractionMode，会话状态）在 client 域，二者同集合不同语义。
 */
import type { AppSessionContextChannel } from "./workspace";

/**
 * 轮次语义：这一轮怎么跑。
 * - plan：规划（只读探查 + 方案确认）
 * - build：构建交付（`confirm` 为真时表示"承接已确认方案"）
 * 与 InteractionMode 同集合，但一个是会话状态、一个是单轮语义。
 */
export type TurnMode = "plan" | "build";

/**
 * 任务收尾事件（AppServerContract.onTaskFinish 的载荷）。
 * `sessions` 与会话上下文通道同构（应用侧只读写自身编排状态字段）。
 */
export interface AppTaskFinishEvent {
  /** 本轮所属应用 id */
  appId: string;
  /** 宿主会话 id（可能缺省：客户端未建立会话时） */
  sessionId?: string;
  /** 本轮档位（plan 规划 / build 构建） */
  mode: TurnMode;
  /** 本轮由用户确认动作发起（与 AppServerContext.confirm 同义） */
  confirm: boolean;
  /** 本轮最终模型文本（应用据此提取结构化编排状态） */
  finalText?: string;
  /** 会话上下文通道（宿主注入；应用编排状态的持久化出口） */
  sessions?: AppSessionContextChannel;
}

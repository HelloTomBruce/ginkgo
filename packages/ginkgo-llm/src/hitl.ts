import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { LlmDataStreamWriter } from "./ai";
import { writeDataPayload } from "./streamWriter";
import { zodTool, type RunId, type TelemetrySink } from "@ginkgolab/harness-core";
import type { SessionContextStore } from "./contracts";

export interface HumanInputToolDeps {
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
  dataStream: LlmDataStreamWriter;
  sessions?: SessionContextStore;
  clientSessionId?: string;
  /**
   * 挂起生效回调（编排层注入）：execute 完成持久化与时间线下发后调用。
   * 真实接线 = 写挂起终态 + 切独立的 suspendAbortController 让本轮**正常暂停**
   * （不复用用户停止/预算通道——那会把挂起记成 aborted 错误终态）。
   * 不把「停止输出」寄托给模型自觉（实测失效：模型挂起后流持续悬挂，客户端
   * 输入框被 streaming 态锁死，用户无法回复）。
   *
   * **契约：实现不得抛错**（抛错会被就地吞掉并留 SUSPEND_HOOK_FAILED 遥测）。
   */
  onSuspended?: () => void;
}

/**
 * HITL 挂起工具（平台级，**全档装配**，2026-12-22 放开 plan 门控）：
 * 执行期缺输入/凭证/二次确认时挂起任务；规划期用于**阻塞性**关键决策征询
 * （不问就无法产出可靠方案的问题——方案本身的最终确认仍走结尾征询句 +
 * planConfirm 卡，不用本工具替代）。
 *
 * 机制：模型发起 request_human_input → 挂起态持久化到会话通道（循 pendingPlan
 * 先例）+ 时间线注解并行下发（宿主卡片渲染数据）；用户回应后的下一 run 注入
 * Pending Human Input 系统段并清除标记——从对话流自然恢复。
 */
export function createHumanInputTool(deps: HumanInputToolDeps) {
  const { telemetry, runId, sessionIdForEvents, dataStream, sessions, clientSessionId, onSuspended } = deps;
  return zodTool({
    description:
      "需要用户补充信息/凭证/拍板关键决策/二次确认时，发起人工输入请求。发起后本轮暂停：" +
      "请求以卡片形式呈现在时间线，用户在对话中直接回应即可继续。使用纪律：" +
      "只问阻塞推进的问题，一次一张卡、聚焦单一决策；能自行推进或可合理假设的部分先推进完再问。" +
      "规划阶段：仅当存在不问就无法产出可靠方案的阻塞性关键未决问题时使用，全部明确后再输出" +
      "完整方案并以确认收尾——方案整体的确认走结尾征询句，不用本工具替代。用户表示取消或" +
      "无法提供时，下一轮调用 finish_task(status: insufficient_data) 如实收尾，不要虚构缺失信息。",
    inputSchema: z.object({
      purpose: z
        .enum(["question", "credentials", "confirmation", "external_action"])
        .describe("请求类别：提问 / 凭证 / 二次确认 / 需用户线下操作"),
      instruction: z.string().min(1).describe("给用户的具体指引（需要什么、如何提供）"),
    }),
    execute: async ({ purpose, instruction }) => {
      const id = randomUUID();
      const askedAt = new Date().toISOString();
      // 持久化通道优先（流可能已随客户端断开而关闭——会话标记是可靠面）
      if (sessions && typeof clientSessionId === "string" && clientSessionId) {
        await sessions.updateContext(clientSessionId, {
          pendingHumanInput: { id, purpose, instruction, askedAt },
        });
      }
      const payload = { type: "human_input_requested", id, purpose, instruction, askedAt };
      try {
        // v5：writeData+writeMessageAnnotation 双通道并入单一持久 data part
        writeDataPayload(dataStream, payload, payload.id);
      } catch {
        // 流已关闭：跳过时间线下发，持久化标记仍保证下一 run 消费
      }
      telemetry.emit({
        type: "hitl_request",
        runId,
        sessionId: sessionIdForEvents,
        purpose,
      });
      // 挂起生效：通知编排层收尾并切断 provider 生成（正常暂停，不是错误）。
      // 放在持久化与时间线下发之后：即便回调抛错，挂起态也已可靠落盘；抛错本身
      // 不得让工具执行失败（否则模型会重试 request_human_input，产生第二张卡片
      // 并覆盖 pendingHumanInput 槽位），故就地吞掉并留遥测。
      try {
        onSuspended?.();
      } catch (err: unknown) {
        telemetry.emit({
          type: "warn",
          runId,
          sessionId: sessionIdForEvents,
          code: "SUSPEND_HOOK_FAILED",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
      return {
        success: true,
        pending: true,
        id,
        message:
          "已向用户发起人工输入请求，本轮任务暂停。用户回应后将自动继续；" +
          "若用户取消或无法提供，下一轮请调用 finish_task(status: insufficient_data) 如实收尾。",
      };
    },
  });
}

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DataStreamWriter } from "ai";
import { zodTool, type RunId, type TelemetrySink } from "@ginkgolab/harness-core";
import type { SessionContextStore } from "./contracts";

export interface HumanInputToolDeps {
  telemetry: TelemetrySink;
  runId: RunId;
  sessionIdForEvents?: string;
  dataStream: DataStreamWriter;
  sessions?: SessionContextStore;
  clientSessionId?: string;
}

/**
 * HITL 挂起工具（平台级，full 档装配；plan 档模型本就以文本提问）：
 * 模型发起 request_human_input → 挂起态持久化到会话通道（循 pendingPlan 先例）+
 * 时间线注解并行下发（宿主卡片渲染数据）；用户回应后的下一 run 注入 Pending Human
 * Input 系统段并清除标记——从对话流自然恢复。
 */
export function createHumanInputTool(deps: HumanInputToolDeps) {
  const { telemetry, runId, sessionIdForEvents, dataStream, sessions, clientSessionId } = deps;
  return zodTool({
    description:
      "任务执行中需要用户补充信息/凭证/二次确认时，发起人工输入请求。发起后本轮任务暂停：" +
      "请求以卡片形式呈现在时间线，用户在对话中直接回应即可继续。用户表示取消或无法提供时，" +
      "下一轮调用 finish_task(status: insufficient_data) 如实收尾，不要虚构缺失信息。" +
      "非必要不滥用——能自行推进的部分先推进完再问。",
    parameters: z.object({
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
        dataStream.writeData(payload);
        dataStream.writeMessageAnnotation(payload);
      } catch {
        // 流已关闭：跳过时间线下发，持久化标记仍保证下一 run 消费
      }
      telemetry.emit({
        type: "hitl_request",
        runId,
        sessionId: sessionIdForEvents,
        purpose,
      });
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

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { LlmDataStreamWriter } from "./ai";
import { writeDataPayload } from "./streamWriter";
import { zodTool, type RunId, type TelemetrySink } from "@ginkgolab/harness-core";
import type { InteractionReply } from "@ginkgolab/app-sdk";
import type { SessionContextStore } from "./contracts";

export interface InteractionToolDeps {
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
 * 交互卡挂起工具（InteractionSpec，docs/interaction-spec-plan.md）。
 * 由 createHumanInputTool 升级而来：purpose/instruction 二元组 → 受控
 * title/kind/controls 声明式结构——LLM 按需组装控件（choice/text/textarea/
 * password/confirm），平台渲染表单卡，用户就地结构化回填。
 *
 * 使用纪律（进 description，模型侧行为契约）：
 * - 只在阻塞性决策/缺失信息时发起，一次一张卡；
 * - 能给 options 的必须给 options，不让用户复述；
 * - 凭证一律 password 控件；多项信息合并一张卡多控件，不拆多轮；
 * - 用户取消/无法提供 → finish_task(status: insufficient_data)，不虚构。
 *
 * 机制：工具名 request_human_input 保留（过渡期零断裂）；挂起态写
 * pendingInteraction 槽位 + 时间线注解（type: interaction_requested）并行下发；
 * 用户回应后的下一 run 注入回执段并清除——从对话流自然恢复（消费逻辑归
 * turnAssembly，TASK-170）。
 */

/** 控件规模上限（契约文档 §2.1：防 prompt 膨胀与巨表单） */
const CONTROLS_MAX = 6;
const OPTIONS_MAX = 6;
/** select 下拉的选项上限（下拉不怕多选项，chip ≤6 的边界外形态） */
const SELECT_OPTIONS_MAX = 20;
const SINGLE_VALUE_MAX = 2 * 1024;
const TITLE_MAX = 200;
const DETAIL_MAX = 4 * 1024;
const LABEL_MAX = 200;

const controlNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "控件 name 须为标识符（字母/下划线开头）");
const labelSchema = z.string().min(1).max(LABEL_MAX);

const interactionControlSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("choice"),
    name: controlNameSchema,
    label: labelSchema,
    options: z.array(z.string().min(1).max(SINGLE_VALUE_MAX)).min(2).max(OPTIONS_MAX),
    multiple: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("select"),
    name: controlNameSchema,
    label: labelSchema,
    options: z.array(z.string().min(1).max(SINGLE_VALUE_MAX)).min(2).max(SELECT_OPTIONS_MAX),
    placeholder: z.string().max(LABEL_MAX).optional(),
  }),
  z.object({
    type: z.enum(["text", "textarea"]),
    name: controlNameSchema,
    label: labelSchema,
    placeholder: z.string().max(LABEL_MAX).optional(),
    required: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("date"),
    name: controlNameSchema,
    label: labelSchema,
    min: z.string().max(32).optional(),
    max: z.string().max(32).optional(),
    required: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("number"),
    name: controlNameSchema,
    label: labelSchema,
    placeholder: z.string().max(LABEL_MAX).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    required: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("password"),
    name: controlNameSchema,
    label: labelSchema,
  }),
  z.object({
    type: z.literal("confirm"),
    acceptLabel: z.string().max(LABEL_MAX).optional(),
    rejectLabel: z.string().max(LABEL_MAX).optional(),
  }),
]);

export const interactionRequestSchema = z.object({
  title: z.string().min(1).max(TITLE_MAX),
  detail: z.string().max(DETAIL_MAX).optional(),
  kind: z.enum(["collect", "confirm"]),
  controls: z.array(interactionControlSchema).min(1).max(CONTROLS_MAX),
});

/** 输入 schema 的静态类型（zod 推断，测试与回执段共用） */
export type InteractionToolInput = z.infer<typeof interactionRequestSchema>;

/** 回复载荷运行时上限（与 request 侧上限同源：键数≤6、单值≤2KB、note≤1KB） */
const REPLY_CONTROLS_MAX = CONTROLS_MAX;
const REPLY_VALUE_MAX = SINGLE_VALUE_MAX;
const REPLY_NOTE_MAX = 1024;

/**
 * 不可信 HTTP body → InteractionReply 的运行时收窄（宿主客户端可信≠传输可信）：
 * 形态不合（id 非串/action 白名单外/键数超限/单值超长）整体返回 undefined——
 * 调用方回落「自由回复兜底」消费语义，不注膨胀载荷进系统段。
 */
export function interactionReplyFromUnknown(raw: unknown): InteractionReply | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as { id?: unknown; action?: unknown; values?: unknown; note?: unknown };
  if (typeof rec.id !== "string" || rec.id.length === 0 || rec.id.length > 64) return undefined;
  if (rec.action !== "submit" && rec.action !== "cancel") return undefined;
  if (rec.values === undefined || rec.values === null || typeof rec.values !== "object") {
    return { id: rec.id, action: rec.action, values: {} };
  }
  const entries = Object.entries(rec.values as Record<string, unknown>);
  if (entries.length > REPLY_CONTROLS_MAX) return undefined;
  const values: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (typeof k !== "string" || k.length === 0 || k.length > 64) return undefined;
    // 键名与 request 侧 controlNameSchema 同规（标识符），防伪造键注入
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) return undefined;
    if (typeof v !== "string" || v.length > REPLY_VALUE_MAX) return undefined;
    values[k] = v;
  }
  const reply: InteractionReply = { id: rec.id, action: rec.action, values };
  if (rec.note !== undefined) {
    if (typeof rec.note !== "string" || rec.note.length > REPLY_NOTE_MAX) return undefined;
    reply.note = rec.note;
  }
  return reply;
}

export function createInteractionTool(deps: InteractionToolDeps) {
  const { telemetry, runId, sessionIdForEvents, dataStream, sessions, clientSessionId, onSuspended } = deps;
  return zodTool({
    description:
      "需要用户补充信息/凭证/拍板关键决策/二次确认时，发起交互卡请求。发起后本轮暂停：" +
      "请求以交互表单卡形式呈现在时间线，用户在卡片上就地作答后自动继续。" +
      "使用纪律：只问阻塞推进的问题，一次一张卡、聚焦单一事项；" +
      "能给出候选选项的必须用 choice/select 控件给 options，不让用户复述；" +
      "选项 ≤5 个用 choice（平铺可比），选项多时用 select 下拉；" +
      "凭证/密钥一律用 password 控件（输入遮蔽，不进明文记录）；" +
      "多项信息合并为一张卡的多个控件（≤6 个），不拆多轮；" +
      "二次确认用 confirm 控件；能自行推进或可合理假设的部分先推进完再问。" +
      "用户表示取消或无法提供时，下一轮调用 finish_task(status: insufficient_data) 如实收尾，不要虚构缺失信息。",
    inputSchema: interactionRequestSchema,
    execute: async ({ title, detail, kind, controls }) => {
      const id = randomUUID();
      const askedAt = new Date().toISOString();
      // 持久化通道优先（流可能已随客户端断开而关闭——会话标记是可靠面）
      if (sessions && typeof clientSessionId === "string" && clientSessionId) {
        await sessions.updateContext(clientSessionId, {
          pendingInteraction: { id, title, kind, controls, askedAt },
        });
      }
      const payload = { type: "interaction_requested", id, title, detail, kind, controls, askedAt };
      try {
        // v5：writeData+writeMessageAnnotation 双通道并入单一持久 data part
        writeDataPayload(dataStream, payload as unknown as Record<string, unknown>, payload.id);
      } catch {
        // 流已关闭：跳过时间线下发，持久化标记仍保证下一 run 消费
      }
      telemetry.emit({
        type: "hitl_request",
        runId,
        sessionId: sessionIdForEvents,
        purpose: kind,
      });
      // 挂起生效：通知编排层收尾并切断 provider 生成（正常暂停，不是错误）。
      // 放在持久化与时间线下发之后：即便回调抛错，挂起态也已可靠落盘；抛错本身
      // 不得让工具执行失败（否则模型会重试本工具，产生第二张卡片并覆盖
      // pendingInteraction 槽位），故就地吞掉并留遥测。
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
          "已向用户发起交互卡请求，本轮任务暂停。用户在卡片上作答后将自动继续；" +
          "若用户取消或无法提供，下一轮请调用 finish_task(status: insufficient_data) 如实收尾。",
      };
    },
  });
}

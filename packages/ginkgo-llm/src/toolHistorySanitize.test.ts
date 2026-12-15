import { describe, it, expect } from "vitest";
import { sanitizeUiMessages } from "./toolHistorySanitize";

/**
 * 韧性边界契约：悬空工具调用（上轮任务中止遗留的 state:"call"）
 * 在 provider 边界被合成已中止结果——整条会话不再被单颗悬空调用锁死。
 */

const danglingCall = {
  state: "call",
  step: 47,
  toolCallId: "call_ed4277ac",
  toolName: "run_command",
  args: { command: "python3 audit.py" },
};

describe("sanitizeUiMessages 工具调用历史净化", () => {
  it("顶层 toolInvocations 悬空调用 → 合成已中止结果（可自愈续聊）", () => {
    const messages = [
      { role: "user", content: "继续" },
      {
        role: "assistant",
        content: "",
        toolInvocations: [danglingCall],
      },
      { role: "user", content: "？" },
    ];
    const out = sanitizeUiMessages(messages) as Array<Record<string, unknown>>;
    const assistant = out[1];
    const fixed = (assistant.toolInvocations as Array<Record<string, unknown>>)[0];
    expect(fixed.state).toBe("result");
    const result = fixed.result as Record<string, unknown>;
    expect(result.success).toBe(false);
    expect(result.aborted).toBe(true);
    expect(String(result.error)).toContain("中止");
    // user 消息原样（引用不变）
    expect(out[0]).toBe(messages[0]);
    expect(out[2]).toBe(messages[2]);
  });

  it("parts 双挂载形态同步修复；已 result 的调用原样保留", () => {
    const doneCall = { ...danglingCall, state: "result", result: { success: true } };
    const messages = [
      {
        role: "assistant",
        content: [],
        parts: [
          { type: "tool-invocation", toolInvocation: { ...danglingCall } },
          { type: "tool-invocation", toolInvocation: doneCall },
          { type: "text", text: "正文" },
        ],
      },
    ];
    const out = sanitizeUiMessages(messages) as Array<Record<string, unknown>>;
    const parts = out[0].parts as Array<Record<string, unknown>>;
    const fixed = parts[0].toolInvocation as Record<string, unknown>;
    expect(fixed.state).toBe("result");
    expect((fixed.result as Record<string, unknown>).aborted).toBe(true);
    // 已完成的调用原对象保留（零扰动）
    expect(parts[1].toolInvocation).toBe(doneCall);
    expect(parts[2]).toBe((messages[0].parts as unknown[])[2]);
  });

  it("partial-call（args 未解析）→ 合成结果补 args:{} 兜底（防 provider 转换再次报错）", () => {
    const messages = [
      {
        role: "assistant",
        content: "",
        parts: [
          { type: "tool-invocation", toolInvocation: { state: "partial-call", step: 3, toolCallId: "c1", toolName: "run_command" } },
        ],
      },
    ];
    const out = sanitizeUiMessages(messages) as Array<Record<string, unknown>>;
    const parts = out[0].parts as Array<Record<string, unknown>>;
    const fixed = parts[0].toolInvocation as Record<string, unknown>;
    expect(fixed.state).toBe("result");
    expect(fixed.args).toEqual({});
    expect((fixed.result as Record<string, unknown>).aborted).toBe(true);
  });

  it("v5 reasoning part 缺 text（旧字段 reasoning）→ 补齐 text（防 v5 校验拒绝整条历史）", () => {
    const messages = [
      {
        role: "assistant",
        parts: [
          { type: "reasoning", reasoning: "旧字段思考" },
          { type: "text", text: "正文" },
        ],
      },
    ];
    const out = sanitizeUiMessages(messages) as Array<Record<string, unknown>>;
    const parts = out[0].parts as Array<Record<string, unknown>>;
    expect(parts[0].text).toBe("旧字段思考");
  });

  it("幂等：净化两次与一次结果一致", () => {
    const messages = [{ role: "assistant", toolInvocations: [{ ...danglingCall }] }];
    const once = sanitizeUiMessages(messages);
    const twice = sanitizeUiMessages(once);
    expect(twice).toEqual(once);
  });

  it("非 assistant 消息与非数组输入原样返回", () => {
    const user = { role: "user", content: "hi" };
    expect(sanitizeUiMessages([user])[0]).toBe(user);
    expect(sanitizeUiMessages("not-array")).toBe("not-array");
  });
});

import { describe, it, expect } from "vitest";
import {
  messageText,
  normalizeLegacyMessage,
  toViewModelMessage,
  type ViewModelMessage,
} from "./uiMessage";

/** 存量 v4 会话 JSON 的三类代表形状（读旧写新迁移覆盖面） */
describe("normalizeLegacyMessage 存量 v4 消息归一化", () => {
  it("content-only 消息：content string → text part", () => {
    const normalized = normalizeLegacyMessage({
      id: "m1",
      role: "assistant",
      content: "分析结论",
    });
    expect(normalized.id).toBe("m1");
    expect(normalized.role).toBe("assistant");
    expect(normalized.parts).toEqual([{ type: "text", text: "分析结论" }]);
  });

  it("tool-invocation 包裹 part（v1 形态）：args/result → input/output + tool-<name> part", () => {
    const normalized = normalizeLegacyMessage({
      id: "m2",
      role: "assistant",
      content: "",
      parts: [
        {
          type: "tool-invocation",
          toolInvocation: {
            state: "result",
            toolCallId: "c1",
            toolName: "execute_sql",
            args: { sql: "select 1" },
            result: { rows: 3 },
          },
        },
      ],
    });
    // 空 content 不产生空 text part（实现行为）
    expect(normalized.parts).toEqual([
      {
        type: "tool-execute_sql",
        toolCallId: "c1",
        toolName: "execute_sql",
        state: "output-available",
        input: { sql: "select 1" },
        output: { rows: 3 },
      },
    ]);
  });

  it("顶层 toolInvocations（更早形态）：partial-call → input-streaming、call → input-available", () => {
    const normalized = normalizeLegacyMessage({
      id: "m3",
      role: "assistant",
      content: "执行中",
      toolInvocations: [
        { state: "partial-call", toolCallId: "c2", toolName: "run_command", args: {} },
        { state: "call", toolCallId: "c3", toolName: "edit_file", args: { path: "a.ts" } },
      ],
    });
    const toolParts = (normalized.parts ?? []) as Array<Record<string, unknown>>;
    expect(toolParts[1]).toMatchObject({
      type: "tool-run_command",
      state: "input-streaming",
      input: {},
    });
    expect(toolParts[2]).toMatchObject({
      type: "tool-edit_file",
      state: "input-available",
      input: { path: "a.ts" },
    });
  });

  it("annotations → data-ginkgo parts（平台载荷语义闭环）", () => {
    const normalized = normalizeLegacyMessage({
      id: "m4",
      role: "assistant",
      content: "完成",
      annotations: [
        { type: "finops_cost", totalTokens: 100, costUsd: 0.01 },
        { type: "model_fallback", from: "a", to: "b" },
      ],
    });
    const parts = (normalized.parts ?? []) as Array<Record<string, unknown>>;
    expect(parts[1]).toEqual({
      type: "data-ginkgo",
      data: { type: "finops_cost", totalTokens: 100, costUsd: 0.01 },
    });
    expect(parts[2]).toEqual({
      type: "data-ginkgo",
      data: { type: "model_fallback", from: "a", to: "b" },
    });
  });

  it("experimental_attachments → file parts", () => {
    const normalized = normalizeLegacyMessage({
      id: "m5",
      role: "user",
      content: "看这张图",
      experimental_attachments: [
        { name: "chart.png", contentType: "image/png", url: "/api/workspace/raw?f=x" },
      ],
    });
    expect(normalized.parts).toContainEqual({
      type: "file",
      url: "/api/workspace/raw?f=x",
      mediaType: "image/png",
      filename: "chart.png",
    });
  });

  it("已是 v5 形状：幂等直返（不重复包装）", () => {
    const v5 = {
      id: "m6",
      role: "assistant" as const,
      parts: [{ type: "text", text: "新格式" }],
    };
    const normalized = normalizeLegacyMessage(v5);
    expect(normalized.parts).toEqual([{ type: "text", text: "新格式" }]);
    expect(normalized.id).toBe("m6");
  });

  it("混合形状（v5 parts + 顶层 annotations）：text part 保留不丢正文", () => {
    // v5 形状本无顶层 annotations；防御面：视图模型往返或混合归档产生该形状时
    // 归一化不得静默清零正文（快路径判定不全的回归锁）
    const normalized = normalizeLegacyMessage({
      id: "m8",
      role: "assistant",
      parts: [{ type: "text", text: "正文不能丢" }],
      annotations: [{ type: "finops_cost", totalTokens: 9 }],
    });
    expect((normalized.parts ?? [])).toContainEqual({ type: "text", text: "正文不能丢" });
    expect((normalized.parts ?? [])).toContainEqual({
      type: "data-ginkgo",
      data: { type: "finops_cost", totalTokens: 9 },
    });
  });

  it("normalize∘normalize 幂等：二次归一与一次结果深相等", () => {
    const legacy = {
      id: "m7",
      role: "assistant",
      content: "先回答",
      toolInvocations: [
        { state: "result", toolCallId: "c9", toolName: "run_command", args: { command: "ls" }, result: "a" },
      ],
      annotations: [{ type: "finops_cost", totalTokens: 5 }],
    };
    const once = normalizeLegacyMessage(legacy);
    const twice = normalizeLegacyMessage(JSON.parse(JSON.stringify(once)));
    expect(twice).toEqual(once);
  });
});

/** v5 UIMessage → 宿主视图模型（UI 组件消费面契约） */
describe("reasoning part v5 形状（回归：思考完正文消失 / 历史被 v5 校验拒绝）", () => {
  it("legacy reasoning（reasoning 字段）归一化为 v5 text 字段", () => {
    const legacy = {
      id: "a1",
      role: "assistant",
      parts: [
        { type: "reasoning", reasoning: "先想一想" },
        { type: "text", text: "答案" },
      ],
    };
    const normalized = normalizeLegacyMessage(legacy);
    const reasoningPart = (normalized.parts ?? []).find(
      (p) => (p as { type?: string }).type === "reasoning"
    ) as { text?: string; reasoning?: string } | undefined;
    expect(reasoningPart?.text).toBe("先想一想");
    expect(reasoningPart?.reasoning).toBeUndefined();
  });

  it("已落盘的污染形状（v5 parts 但 reasoning 无 text）在快路径就地修复", () => {
    const polluted = {
      id: "a2",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "reasoning", reasoning: "旧字段" },
        { type: "text", text: "正文", state: "done" },
      ],
    };
    const normalized = normalizeLegacyMessage(polluted);
    const reasoningPart = (normalized.parts ?? []).find(
      (p) => (p as { type?: string }).type === "reasoning"
    ) as { text?: string; reasoning?: string } | undefined;
    expect(reasoningPart?.text).toBe("旧字段");
    expect(reasoningPart?.reasoning).toBeUndefined();
    // 其余 part 原样保留
    expect((normalized.parts ?? []).length).toBe(3);
  });

  it("同一 toolCallId 重复 part（旧归一化双推污染）→ 去重并保留最完整状态", () => {
    const polluted = {
      id: "a4",
      role: "assistant",
      parts: [
        { type: "text", text: "开始" },
        {
          type: "tool-psql_list_tables",
          toolCallId: "c1",
          toolName: "psql_list_tables",
          state: "input-available",
          input: {},
        },
        { type: "reasoning", text: "想一下" },
        {
          type: "tool-psql_list_tables",
          toolCallId: "c1",
          toolName: "psql_list_tables",
          state: "output-available",
          input: {},
          output: { tables: ["a"] },
        },
      ],
    };
    const normalized = normalizeLegacyMessage(polluted);
    const toolParts = (normalized.parts ?? []).filter((p) =>
      String((p as { type?: string }).type).startsWith("tool-")
    ) as Array<{ state?: string; output?: unknown }>;
    expect(toolParts).toHaveLength(1);
    expect(toolParts[0].state).toBe("output-available");
    expect(toolParts[0].output).toEqual({ tables: ["a"] });
    // 去重不改其它 part 的先后顺序
    const types = (normalized.parts ?? []).map((p) => (p as { type?: string }).type);
    expect(types).toEqual(["text", "tool-psql_list_tables", "reasoning"].filter(Boolean));
  });

  it("思考 + 正文消息的视图模型保留 text part（MessageList 块组装可见正文）", () => {
    const view = toViewModelMessage({
      id: "a3",
      role: "assistant",
      parts: [
        { type: "step-start" },
        { type: "reasoning", text: "思考", state: "done" },
        { type: "text", text: "你好！我在的", state: "done" },
      ],
    } as never);
    const texts = (view.parts ?? []).filter((p) => p.type === "text");
    expect(texts.map((p) => p.text).join("")).toBe("你好！我在的");
    expect(view.content).toBe("你好！我在的");
  });
});

describe("toViewModelMessage 视图模型转换", () => {
  it("text parts 拼接 content；tool part 包裹为 tool-invocation", () => {
    const view = toViewModelMessage({
      id: "m1",
      role: "assistant",
      parts: [
        { type: "text", text: "查一下" } as never,
        {
          type: "tool-execute_sql",
          toolCallId: "c1",
          toolName: "execute_sql",
          state: "output-available",
          input: { sql: "select 1" },
          output: "ok",
        } as never,
        { type: "text", text: "结果如下" } as never,
      ],
    } as never);
    expect(view.content).toBe("查一下结果如下");
    // 视图模型必须保留 text parts（MessageList 在 parts 非空时只按 parts 组装块，
    // 只有 content 会导致带思考/工具的消息正文整段不渲染）
    const textParts = (view.parts ?? []).filter((p) => p.type === "text");
    expect(textParts.map((p) => p.text)).toEqual(["查一下", "结果如下"]);
    expect(view.parts?.find((p) => p.type === "tool-invocation")?.toolInvocation).toMatchObject({
      state: "result",
      toolCallId: "c1",
      toolName: "execute_sql",
      args: { sql: "select 1" },
      result: "ok",
    });
  });

  it("data-ginkgo part 转回 annotations（提取器零改动）；keep_alive 之外的瞬态不落 parts", () => {
    const view = toViewModelMessage({
      id: "m2",
      role: "assistant",
      parts: [
        { type: "text", text: "x" } as never,
        { type: "data-ginkgo", data: { type: "finops_cost", totalTokens: 1 } } as never,
      ],
    } as never);
    expect(view.annotations).toEqual([{ type: "finops_cost", totalTokens: 1 }]);
    // text part 是可见 part（保留进 parts 供块组装）；data-ginkgo 进 annotations
    expect(view.parts).toEqual([{ type: "text", text: "x" }]);
  });

  it("工具状态映射：input-streaming→partial-call、input-available→call", () => {
    const view = toViewModelMessage({
      id: "m3",
      role: "assistant",
      parts: [
        {
          type: "tool-run_command",
          toolCallId: "c1",
          toolName: "run_command",
          state: "input-streaming",
          input: undefined,
        } as never,
        {
          type: "tool-run_command",
          toolCallId: "c2",
          toolName: "run_command",
          state: "input-available",
          input: { command: "ls" },
        } as never,
      ],
    } as never);
    expect(view.parts?.[0].toolInvocation?.state).toBe("partial-call");
    expect(view.parts?.[1].toolInvocation?.state).toBe("call");
  });

  it("file part 转 experimental_attachments", () => {
    const view = toViewModelMessage({
      id: "m4",
      role: "user",
      parts: [
        { type: "text", text: "看图" } as never,
        { type: "file", url: "/raw?f=a.png", mediaType: "image/png", filename: "a.png" } as never,
      ],
    } as never);
    expect(view.experimental_attachments).toEqual([
      { name: "a.png", contentType: "image/png", url: "/raw?f=a.png" },
    ]);
  });
});

/** 往返一致性：存量 v4 → v5 → 视图模型，信息不丢失 */
describe("normalize → toViewModel 往返", () => {
  it("存量注解经归一化后在视图模型 annotations 可读", () => {
    const normalized = normalizeLegacyMessage({
      id: "r1",
      role: "assistant",
      content: "结论",
      annotations: [{ type: "model_fallback", from: "gpt", to: "claude" }],
    });
    const view = toViewModelMessage(normalized);
    expect(view.content).toBe("结论");
    expect(view.annotations).toEqual([{ type: "model_fallback", from: "gpt", to: "claude" }]);
  });
});

describe("messageText 两态安全", () => {
  it("视图模型（content）与 v5（parts）都返回文本", () => {
    const viewLike: ViewModelMessage = { id: "1", role: "user", content: "hello" };
    const v5Like = normalizeLegacyMessage({ id: "2", role: "user", content: "world" });
    expect(messageText(viewLike)).toBe("hello");
    expect(messageText(v5Like)).toBe("world");
  });
});

describe("canonical 归一化回归（评审修复锁）", () => {
  it("混合形状（v5 parts + 顶层 annotations）保留 v5 工具 part 与 data part，不丢工具历史", () => {
    const normalized = normalizeLegacyMessage({
      id: "mx1",
      role: "assistant",
      parts: [
        { type: "tool-execute_sql", toolCallId: "c1", toolName: "execute_sql", state: "output-available", input: { sql: "select 1" }, output: { rows: 1 } },
        { type: "text", text: "查询完成" },
      ],
      annotations: [{ type: "finops_cost", totalTokens: 5 }],
    });
    const types = (normalized.parts ?? []).map((p) => (p as { type?: string }).type);
    expect(types).toContain("tool-execute_sql");
    expect(types).toContain("text");
    expect(types).toContain("data-ginkgo");
  });

  it("内容在 content 而 parts 只有 reasoning 时 content 不丢（补充 text part）", () => {
    const normalized = normalizeLegacyMessage({
      id: "mx2",
      role: "assistant",
      content: "正文在 content",
      parts: [{ type: "reasoning", text: "思考" }],
    });
    const texts = (normalized.parts ?? [])
      .filter((p) => (p as { type?: string }).type === "text")
      .map((p) => (p as { text?: string }).text);
    expect(texts).toContain("正文在 content");
  });

  it("非对象 part 不抛错（坏档防御）", () => {
    const normalized = normalizeLegacyMessage({
      id: "mx3",
      role: "assistant",
      parts: [null, "坏数据", { type: "text", text: "好数据" }],
    });
    expect(normalized.parts).toEqual([{ type: "text", text: "好数据" }]);
  });

  it("dedupe 保留最完整状态：terminal 优先、非终态不覆盖 input-available", () => {
    const normalized = normalizeLegacyMessage({
      id: "mx4",
      role: "assistant",
      parts: [
        { type: "tool-x", toolCallId: "c1", toolName: "x", state: "input-available", input: {} },
        { type: "tool-x", toolCallId: "c1", toolName: "x", state: "input-streaming", input: {} },
      ],
    });
    const tools = (normalized.parts ?? []).filter((p) => (p as { type?: string }).type === "tool-x") as Array<{ state?: string }>;
    expect(tools).toHaveLength(1);
    expect(tools[0].state).toBe("input-available");
  });

  it("同 toolCallId 不同工具名不互相吞并", () => {
    const normalized = normalizeLegacyMessage({
      id: "mx5",
      role: "assistant",
      parts: [
        { type: "tool-a", toolCallId: "c1", toolName: "a", state: "output-available", input: {}, output: 1 },
        { type: "tool-b", toolCallId: "c1", toolName: "b", state: "output-available", input: {}, output: 2 },
      ],
    });
    const tools = (normalized.parts ?? []).filter((p) => String((p as { type?: string }).type).startsWith("tool-"));
    expect(tools).toHaveLength(2);
  });

  it("normalize∘normalize 对 v5 快路径幂等", () => {
    const v5 = {
      id: "mx6",
      role: "assistant",
      parts: [
        { type: "reasoning", text: "想" },
        { type: "tool-x", toolCallId: "c1", toolName: "x", state: "output-available", input: {}, output: 1 },
      ],
    };
    const once = normalizeLegacyMessage(v5);
    const twice = normalizeLegacyMessage(JSON.parse(JSON.stringify(once)));
    expect(twice).toEqual(once);
  });
});

describe("toViewModelMessage 工具失败与 reasoning 语义", () => {
  it("output-error 映射为失败 result（携带 errorText）", () => {
    const view = toViewModelMessage({
      id: "t1",
      role: "assistant",
      parts: [
        { type: "tool-run", toolCallId: "c1", toolName: "run", state: "output-error", input: {}, errorText: "权限不足" },
      ],
    } as never);
    const tool = view.parts?.find((p) => p.type === "tool-invocation")?.toolInvocation;
    expect(tool?.state).toBe("result");
    expect(tool?.result).toEqual({ error: "权限不足" });
  });

  it("reasoning 优先取非空 text（空 text 退回旧 reasoning 字段）", () => {
    const view = toViewModelMessage({
      id: "t2",
      role: "assistant",
      parts: [
        { type: "reasoning", text: "", reasoning: "旧字段内容" },
        { type: "text", text: "答" },
      ],
    } as never);
    const reasoning = view.parts?.find((p) => p.type === "reasoning");
    expect(reasoning?.reasoning).toBe("旧字段内容");
  });
});

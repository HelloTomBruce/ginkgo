import { describe, it, expect } from "vitest";
import type { HcMessage } from "../ai";
import {
  ContextEngine,
  computeContextBudget,
  resolveContextWindow,
  estimateMessageTokens,
  estimateMessagesTokens,
  projectMessagesWithPruning,
  trimOrphanToolMessages,
  buildGenericSummaryPrompt,
} from "./index";

describe("harness-core: context", () => {
  it("resolves context window with bounds clamp", () => {
    expect(resolveContextWindow("gpt-4o")).toBeGreaterThanOrEqual(8192);
    expect(resolveContextWindow("unknown-huge-model", 10_000_000)).toBeLessThanOrEqual(2_097_152);
  });

  it("computes context budget correctly", () => {
    const budget = computeContextBudget(128_000, 4096, 0.25);
    expect(budget.window).toBe(128_000);
    expect(budget.retainTokens).toBe(32_000);
    expect(budget.triggerAt).toBeLessThan(budget.window);
  });

  it("estimates message tokens safely without duplicate counting", () => {
    const msgWithContent = { role: "user", content: "hello world" };
    const tokens1 = estimateMessageTokens(msgWithContent);
    expect(tokens1).toBeGreaterThan(8);

    const msgWithParts = {
      role: "assistant",
      parts: [{ type: "text", text: "hello world" }],
    };
    const tokens2 = estimateMessageTokens(msgWithParts);
    expect(tokens2).toBeGreaterThan(8);

    const total = estimateMessagesTokens([msgWithContent, msgWithParts]);
    expect(total).toBe(tokens1 + tokens2);
  });

  it("v5 file part（dataUri base64）不计入大额 token 估算；data-* 平台 part 不计入", () => {
    const bigUri = `data:image/png;base64,${"A".repeat(1_000_000)}`;
    const imageMessage = {
      role: "user",
      parts: [
        { type: "text", text: "看图" },
        { type: "file", url: bigUri, mediaType: "image/png" },
      ],
    };
    const imageTokens = estimateMessageTokens(imageMessage);
    // 1MB base64 若被当文本估算会达数十万 token；固定成本估算应远小于 1000
    expect(imageTokens).toBeLessThan(1000);

    const withDataPart = {
      role: "assistant",
      parts: [
        { type: "text", text: "ok" },
        { type: "data-ginkgo", data: { type: "context_usage", promptTokens: 123 } },
      ],
    };
    const withoutData = {
      role: "assistant",
      parts: [{ type: "text", text: "ok" }],
    };
    expect(estimateMessageTokens(withDataPart)).toBe(estimateMessageTokens(withoutData));
  });

  it("projectMessagesWithPruning leaves within-budget messages untouched", () => {
    const messages: HcMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const budget = computeContextBudget(128_000, 4096);
    const result = projectMessagesWithPruning({ messages, budget });

    expect(result.pruned).toBe(false);
    expect(result.prunedCount).toBe(0);
    expect(result.summarizeUpToIndex).toBe(-1);
    expect(result.messages).toBe(messages);
  });

  it("projectMessagesWithPruning prunes tool results outside retain window while preserving protocol", () => {
    const budget = {
      window: 1000,
      triggerAt: 50,
      retainTokens: 30,
    };

    const messages: HcMessage[] = [
      { role: "user", content: "query database" },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "c1", toolName: "db_query", input: {} }],
      } as unknown as HcMessage,
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "db_query",
            output: { type: "json", value: { huge: "x".repeat(500) } },
          },
        ],
      } as unknown as HcMessage,
      { role: "user", content: "latest question" },
    ];

    const result = projectMessagesWithPruning({ messages, budget });
    expect(result.pruned).toBe(true);
    expect(result.prunedCount).toBe(1);

    const toolMsg = result.messages[2] as {
      content: Array<{ output: { type: string; value: string }; toolCallId: string }>;
    };
    expect(toolMsg.content[0].output.value).toContain("[已裁剪: db_query]");
    // Protocol intact: toolCallId and toolName preserved
    expect(toolMsg.content[0].toolCallId).toBe("c1");
  });

  it("supports isProtectedMessage to protect critical messages", () => {
    const budget = {
      window: 1000,
      triggerAt: 20,
      retainTokens: 10,
    };

    const messages: HcMessage[] = [
      { role: "user", content: "msg 1" },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "protected_tool", output: { type: "text", value: "secret" } }],
      } as unknown as HcMessage,
      { role: "user", content: "msg 3" },
    ];

    const result = projectMessagesWithPruning({
      messages,
      budget,
      isProtectedMessage: (m) => {
        const text = JSON.stringify(m);
        return text.includes("protected_tool");
      },
    });

    const toolMsg = result.messages[1] as {
      content: Array<{ output: { type: string; value: string } }>;
    };
    expect(toolMsg.content[0].output.value).toBe("secret");
  });

  it("token 估算按消息 memoize：未替换消息的文本全程只 encode 一次（P2 回归）", () => {
    const budget = {
      window: 1000,
      triggerAt: 50,
      retainTokens: 30,
    };
    const messages: HcMessage[] = [
      { role: "user", content: "query database" },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "db_query",
            output: { type: "json", value: { huge: "x".repeat(500) } },
          },
        ],
      } as unknown as HcMessage,
      { role: "user", content: "latest question" },
    ];

    // 计数 tokenizer：记录每次 encode 的文本
    const encodedTexts: string[] = [];
    const countingTokenizer = {
      encode(text: string): number {
        encodedTexts.push(text);
        return text.length;
      },
    };

    const result = projectMessagesWithPruning({
      messages,
      budget,
      tokenizer: countingTokenizer,
    });
    expect(result.pruned).toBe(true);
    expect(result.prunedCount).toBe(1);

    // 3 条消息、1 条被替换：首轮全量 3 次 + 被裁剪消息重估 1 次 = 4 次 encode；
    // 旧实现（无 memoize）需 3（首轮）+ 3（retain 循环）+ 3（重估）= 9 次
    expect(encodedTexts).toHaveLength(4);
  });

  it("trimOrphanToolMessages strips leading orphan tool messages and ensures user first", () => {
    const orphanMessages: HcMessage[] = [
      { role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "q", result: "ok" }] } as unknown as HcMessage,
      { role: "assistant", content: "resuming" },
    ];

    const trimmed = trimOrphanToolMessages(orphanMessages);
    expect(trimmed[0].role).toBe("user"); // Prepended fallback user message
    expect(trimmed[1].role).toBe("assistant");
  });

  it("buildGenericSummaryPrompt formats instructions and guidelines cleanly", () => {
    const prompt = buildGenericSummaryPrompt({
      covered: [{ role: "user", content: "show me metrics" }],
      domainGuidelines: ["保留核心指标", "保留数据源过滤条件"],
      previousSummary: "此前已完成用户认证",
    });

    expect(prompt).toContain("保留核心指标");
    expect(prompt).toContain("此前已完成用户认证");
    expect(prompt).toContain("show me metrics");
  });

  it("ContextEngine facade wraps functions cleanly", () => {
    const engine = new ContextEngine();
    const budget = engine.computeBudget(64000);
    expect(budget.window).toBe(64000);
    const window = engine.resolveWindow("gpt-4o");
    expect(window).toBeGreaterThan(0);
  });
});

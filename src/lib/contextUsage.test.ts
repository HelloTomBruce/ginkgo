import { describe, it, expect } from "vitest";
import { deriveContextUsage } from "./contextUsage";

describe("deriveContextUsage", () => {
  it("v5 消息的 data-ginkgo finops_cost part 作为实测兜底（annotations 在 v5 原始消息上不存在）", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "ok" },
          {
            type: "data-ginkgo",
            data: { type: "finops_cost", promptTokens: 4321, totalTokens: 5000 },
          },
        ],
      },
    ];
    const usage = deriveContextUsage([], null, "gpt-4o", undefined, null, messages);
    expect(usage.promptTokens).toBe(4321);
  });

  it("无实测数据时回退消息 token 估算", () => {
    const messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "你好" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "你好呀" }] },
    ];
    const usage = deriveContextUsage([], null, "gpt-4o", undefined, null, messages);
    expect(usage.promptTokens).toBeGreaterThan(0);
  });
});

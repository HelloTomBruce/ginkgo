import { describe, it, expect, vi } from "vitest";
import { inlineChatAttachments, extractWorkspaceFilePath } from "./attachments";

/**
 * 聊天附件内联器契约：内部引用 URL → dataUri；非视觉/无接缝/超限剥图并注记。
 * 门禁是视觉能力双保险的服务侧兜底——客户端入口禁用之外，这里保证供应商
 * 永远不会收到它解析不了的相对 URL 或它不支持的字节。
 */

const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const internalRef = (name = "a.png") => ({
  name,
  contentType: "image/png",
  url: `/api/workspace?appId=general&sessionId=s1&filePath=${encodeURIComponent(`attachments/${name}`)}`,
});

const userWith = (attachments: unknown, content = "看看这张图") => ({
  id: "m1",
  role: "user",
  content,
  experimental_attachments: attachments,
});

const okResolver = () => async () => ({ dataUri: PNG_DATA_URI, bytes: 128 });

describe("extractWorkspaceFilePath", () => {
  it("内部引用提取 filePath；外部 URL 与非内部前缀返回 null", () => {
    expect(extractWorkspaceFilePath(internalRef().url)).toBe("attachments/a.png");
    expect(extractWorkspaceFilePath("https://example.com/a.png")).toBeNull();
    expect(extractWorkspaceFilePath("/api/other?filePath=x")).toBeNull();
    expect(extractWorkspaceFilePath("/api/workspace?appId=general")).toBeNull();
  });
});

describe("inlineChatAttachments 视觉内联", () => {
  it("视觉模型 + 接缝：内部引用替换为 dataUri，外部 URL 原样透传", async () => {
    const resolve = vi.fn(async ({ filePath }: { filePath: string }) =>
      filePath === "attachments/a.png" ? { dataUri: PNG_DATA_URI, bytes: 128 } : null
    );
    const messages = [
      userWith([internalRef("a.png"), { name: "web", contentType: "image/png", url: "https://example.com/b.png" }]),
    ];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: resolve,
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    const attachments = (out[0] as { experimental_attachments: Array<{ url: string }> })
      .experimental_attachments;
    expect(attachments[0].url).toBe(PNG_DATA_URI);
    expect(attachments[1].url).toBe("https://example.com/b.png");
    expect((out[0] as { content: string }).content).toBe("看看这张图");
  });

  it("clone-on-write：无可内联附件时返回原数组引用", async () => {
    const messages = [userWith([]), { role: "user", content: "纯文本" }];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: okResolver(),
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    expect(out).toBe(messages);
  });
});

describe("inlineChatAttachments 非视觉门禁", () => {
  it("非视觉模型：剥图 + 尾注注记，文本照发", async () => {
    const messages = [userWith([internalRef()])];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: okResolver(),
      supportsVision: false,
      sessionId: "s1",
      appId: "general",
    });
    const msg = out[0] as { content: string; experimental_attachments: unknown[] };
    expect(msg.experimental_attachments).toEqual([]);
    expect(msg.content).toContain("看看这张图");
    expect(msg.content).toContain("当前模型不支持视觉输入");
  });

  it("未注入供文接缝：剥图 + 区分文案", async () => {
    const messages = [userWith([internalRef()])];
    const out = await inlineChatAttachments(messages, {
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    expect((out[0] as { content: string }).content).toContain("未启用工作区");
  });

  it("纯图片消息（无文字）：内联后 text 部件补中立占位（供应商拒绝空串）", async () => {
    const messages = [userWith([internalRef()], "")];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: okResolver(),
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    const msg = out[0] as { content: string; experimental_attachments: Array<{ url: string }> };
    expect(msg.content).toBe("[图片]");
    expect(msg.experimental_attachments[0].url).toBe(PNG_DATA_URI);
  });
});

describe("inlineChatAttachments 限制门禁", () => {
  it("数量上限：超过 maxPerMessage 的附件剥图并注记", async () => {
    const messages = [userWith([internalRef("1.png"), internalRef("2.png"), internalRef("3.png")])];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: okResolver(),
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
      maxPerMessage: 2,
    });
    const msg = out[0] as { content: string; experimental_attachments: Array<{ url: string }> };
    expect(msg.experimental_attachments).toHaveLength(2);
    expect(msg.content).toContain("1 张图片超出数量/大小限制");
  });

  it("体积上限：超限附件剥图；读取失败的后续附件不受级联影响", async () => {
    const resolve = vi.fn(async ({ filePath }: { filePath: string }) =>
      filePath === "attachments/big.png"
        ? { dataUri: PNG_DATA_URI, bytes: 11 * 1024 * 1024 }
        : { dataUri: PNG_DATA_URI, bytes: 100 }
    );
    const messages = [userWith([internalRef("big.png"), internalRef("small.png")])];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: resolve,
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    const msg = out[0] as { experimental_attachments: Array<{ url: string }>; content: string };
    expect(msg.experimental_attachments).toHaveLength(1);
    expect(msg.experimental_attachments[0].url).toBe(PNG_DATA_URI);
    expect(msg.content).toContain("1 张图片超出数量/大小限制");
  });
});

describe("inlineChatAttachments v5 file parts（v2 sendMessage files）", () => {
  const v5User = (parts: unknown[], text = "看看这张图") => ({
    id: "m5",
    role: "user",
    parts: [...(text ? [{ type: "text", text }] : []), ...parts],
  });
  const filePart = (name = "a.png", extra: Record<string, unknown> = {}) => ({
    type: "file",
    url: internalRef(name).url,
    mediaType: "image/png",
    ...extra,
  });

  it("视觉模型 + 接缝：内部引用 file part 内联为 dataUri（不修改原 part 对象）", async () => {
    const resolve = vi.fn(async () => ({ dataUri: PNG_DATA_URI, bytes: 128 }));
    const original = filePart("a.png");
    const messages = [v5User([original])];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: resolve,
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    const outMsg = out[0] as { parts: Array<{ type: string; url?: string; mediaType?: string }> };
    const file = outMsg.parts.find((p) => p.type === "file");
    expect(file?.url).toBe(PNG_DATA_URI);
    expect(file?.mediaType).toBe("image/png");
    // clone-on-write：原 part 未被就地改写
    expect(original.url).not.toBe(PNG_DATA_URI);
  });

  it("非视觉模型：剥除 file part 并追加注记（不修改原 text part）", async () => {
    const originalText = { type: "text", text: "看看这张图" };
    const messages = [v5User([filePart("a.png")], "")];
    messages[0].parts = [originalText, filePart("a.png")];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: async () => ({ dataUri: PNG_DATA_URI, bytes: 128 }),
      supportsVision: false,
      sessionId: "s1",
      appId: "general",
    });
    const outMsg = out[0] as { parts: Array<{ type: string; text?: string }> };
    expect(outMsg.parts.some((p) => p.type === "file")).toBe(false);
    const merged = outMsg.parts.find((p) => p.type === "text");
    expect(merged?.text).toContain("当前模型不支持视觉输入");
    expect(originalText.text).toBe("看看这张图");
  });

  it("超数量上限：剥除多余 file part 并注记", async () => {
    const messages = [v5User([filePart("a.png"), filePart("b.png")])];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: async () => ({ dataUri: PNG_DATA_URI, bytes: 128 }),
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
      maxPerMessage: 1,
    });
    const outMsg = out[0] as { parts: Array<{ type: string; text?: string }> };
    expect(outMsg.parts.filter((p) => p.type === "file")).toHaveLength(1);
    expect(outMsg.parts.some((p) => p.type === "text" && (p.text ?? "").includes("超出数量"))).toBe(true);
  });

  it("畸形 part（null）不抛错", async () => {
    const messages = [{ id: "m6", role: "user", parts: [null, filePart("a.png")] }];
    const out = await inlineChatAttachments(messages, {
      resolveWorkspaceAttachment: async () => ({ dataUri: PNG_DATA_URI, bytes: 128 }),
      supportsVision: true,
      sessionId: "s1",
      appId: "general",
    });
    const outMsg = out[0] as { parts: Array<{ type?: string }> };
    expect(outMsg.parts.some((p) => p?.type === "file")).toBe(true);
  });
});

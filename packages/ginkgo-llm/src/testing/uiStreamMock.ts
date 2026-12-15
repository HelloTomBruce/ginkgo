import type { streamText } from "../ai";

/**
 * 测试工具：UI message stream 形态的 streamText mock（F2-1 v5 迁移）。
 *
 * v4 mock 经 toDataStream 交付 "0:"/"3:"/"d:" 字节分块；v5 的 pumpDataStream
 * 消费 toUIMessageStream 的 **chunk 对象流**。本工具把 v4 风格字面量翻译成
 * v5 chunk 对象，让既有用例的字面量剧本零改动迁移：
 *   - `0:"文本"` → text-start/text-delta/text-end 三段
 *   - `3:"消息"` → { type: "error", errorText }（pumpDataStream 逐块检测并抛出）
 *   - `d:{...}`  → { type: "finish", finishReason: "stop" }
 */

/** UI message stream 分块最小形态（测试替身面） */
export interface UITestChunk {
  type: string;
  [key: string]: unknown;
}

/** v4 风格字节分块字面量 → v5 chunk 对象序列 */
export function v4LiteralChunksToUI(literals: string[]): UITestChunk[] {
  const out: UITestChunk[] = [];
  for (const literal of literals) {
    const line = literal.trim();
    if (line.startsWith("0:")) {
      const text = JSON.parse(line.slice(2)) as string;
      out.push({ type: "text-start", id: "t" });
      out.push({ type: "text-delta", id: "t", delta: text });
      out.push({ type: "text-end", id: "t" });
    } else if (line.startsWith("3:")) {
      out.push({ type: "error", errorText: JSON.parse(line.slice(2)) as string });
    } else if (line.startsWith("d:")) {
      out.push({ type: "finish", finishReason: "stop" });
    } else {
      throw new Error(`uiStreamMock: 未识别的分块字面量 ${line.slice(0, 40)}`);
    }
  }
  return out;
}

export interface UIStreamResultOptions {
  /** v4 风格分块字面量（"0:"/"3:"/"d:"），内部翻译为 v5 chunk 对象 */
  chunks?: string[];
  /** 显式预置的 chunk 对象（绕过字面量翻译，供对象级剧本使用） */
  objects?: UITestChunk[];
  /** 流读取时抛出的错误（传输层失败路径） */
  error?: unknown;
  onStart?: () => void;
}

/** 贴近 v5 SDK 契约的 streamText mock 返回值（toUIMessageStream 对象流） */
export function uiStreamResult(options: UIStreamResultOptions): ReturnType<typeof streamText> {
  return {
    toUIMessageStream: () => {
      const objects = options.objects ?? v4LiteralChunksToUI(options.chunks ?? []);
      return new ReadableStream<UITestChunk>({
        start(controller) {
          options.onStart?.();
          for (const chunk of objects) {
            controller.enqueue(chunk);
          }
          if (options.error !== undefined) {
            controller.error(options.error);
          } else {
            controller.close();
          }
        },
      }) as unknown as ReadableStream<Parameters<
        ReturnType<typeof streamText>["toUIMessageStream"]
      >[number]>;
    },
  } as unknown as ReturnType<typeof streamText>;
}

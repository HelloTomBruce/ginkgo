import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import {
  TransformStream as NodeTransformStream,
  ReadableStream as NodeReadableStream,
  WritableStream as NodeWritableStream,
} from "node:stream/web";

if (typeof globalThis.TransformStream === "undefined") {
  // @ts-expect-error polyfill for jsdom（vmThreads 共享 jsdom 环境下 MCP SDK
  // 的 eventsource-parser 依赖 TransformStream，jsdom 不提供）
  globalThis.TransformStream = NodeTransformStream;
}
if (typeof globalThis.ReadableStream === "undefined") {
  // @ts-expect-error polyfill for jsdom
  globalThis.ReadableStream = NodeReadableStream;
}
if (typeof globalThis.WritableStream === "undefined") {
  // @ts-expect-error polyfill for jsdom
  globalThis.WritableStream = NodeWritableStream;
}

afterEach(() => {
  cleanup();
});

import { describe, expect, it } from "vitest";
import {
  fromV2,
  probeV2,
  toV2,
  type AppServerContext,
} from "@ginkgolab/app-sdk";

/**
 * TASK-122 宿主装配点断言（analyzeRuntime.contextv2）：
 *
 * analyzeRuntime.resolveAppPrompt 是宿主唯一 AppServerContext 装配点之一，现已挂
 * `probeV2` 单行试点探针（消费面零切换——返回原 ctx 引用，宿主暂仍产旧形态）。
 * 本测试是「映射无损」的证据面：宿主真实装配形态经 toV2/fromV2 双向映射后
 * 逐字段引用级相等；probeV2 为零行为透传；装配形态不再产出 legacy 死字段。
 */

/** 通道桩（形状满足契约即可；本文件只测映射保形，不消费通道行为） */
const sessions = {
  getContext: async () => undefined,
  updateContext: async () => {},
};

/**
 * 宿主装配形态复刻（与 analyzeRuntime.resolveAppPrompt 的字面量逐键对齐）：
 * - enabledSources 键恒在（宿主直传 ctx.enabledSources，值可为 undefined）；
 * - locale/outputLocale 条件展开（falsy 时键缺席）；
 * - channels（storage/mcp）由 channelsFor 按权限注入，此处注入全通道形态；
 * - schemaDigestText/methodologyText 宿主已不产出（legacy 死字段证据）。
 */
function hostAssembledCtx(): AppServerContext {
  return {
    appId: "app-general",
    sessionId: "sess-1",
    workspace: { sandboxDir: "/ws/sess-1" } as NonNullable<
      AppServerContext["workspace"]
    >,
    mode: "build",
    confirm: false,
    messages: [{ role: "user", content: "hello" }],
    userQuery: "hello",
    enabledSources: undefined,
    activeSources: [{ id: "mcp-x", name: "X", kind: "mcp", tools: ["t"] }],
    locale: "zh-CN",
    sessions,
  };
}

describe("宿主装配点 V2 映射无损断言（TASK-122 试点）", () => {
  it("逐字段引用级相等：fromV2(toV2(ctx))[k] === ctx[k]", () => {
    const ctx = hostAssembledCtx();
    const back = fromV2(toV2(ctx));
    const keys = Object.keys(ctx) as (keyof AppServerContext)[];
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(back[k], `字段 ${k} 映射后应引用级相等`).toBe(ctx[k]);
    }
    expect(back).toStrictEqual(ctx);
  });

  it("probeV2 零行为透传：返回原 ctx 引用（宿主消费面不切换）", () => {
    const ctx = hostAssembledCtx();
    expect(probeV2(ctx)).toBe(ctx);
    expect(() => probeV2(ctx)).not.toThrow();
  });

  it("宿主装配形态全部键可落 V2 分区（分区哨兵对真实装配形态通过）", () => {
    const ctx = hostAssembledCtx();
    const v2 = toV2(ctx);
    // 装配形态含 11 个平铺键（enabledSources 显式 undefined 键计入）
    const expanded = new Set<string>([
      ...Object.keys(v2.request),
      ...Object.keys(v2.conversation),
      ...Object.keys(v2.capabilities),
      ...Object.keys(v2.legacy),
    ]);
    if (v2.workspace !== undefined) expanded.add("workspace");
    expect(expanded).toEqual(new Set(Object.keys(ctx)));
  });

  it("宿主不再产出 legacy 死字段（schemaDigestText/methodologyText 零生产证据）", () => {
    const ctx = hostAssembledCtx();
    expect("schemaDigestText" in ctx).toBe(false);
    expect("methodologyText" in ctx).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  KNOWN_APP_CAPABILITIES,
  PLATFORM_PROVIDED_CAPABILITIES,
} from "./capabilities";

describe("capabilities vocabulary", () => {
  it("video_render 已进入能力词汇表", () => {
    expect(KNOWN_APP_CAPABILITIES).toContain("video_render");
  });

  it("video_render 不属于平台自带能力（外部 CLI，应用自治探测）", () => {
    // 与 diagram 同类：宿主不持有「能力 → 外部命令」映射，由应用
    // healthCheck / checkEnvironment 上报就绪度。
    expect(PLATFORM_PROVIDED_CAPABILITIES).not.toContain("video_render");
  });

  it("平台自带能力是能力词汇表的子集", () => {
    for (const cap of PLATFORM_PROVIDED_CAPABILITIES) {
      expect(KNOWN_APP_CAPABILITIES).toContain(cap);
    }
  });
});

import { describe, it, expect } from "vitest";
import {
  runtimeEnvironmentSection,
  resolveHostTimeZone,
  RUNTIME_ENV_SECTION_MARKER,
  withPlatformGuardrails,
} from "./platformPrompt";

/** 固定时刻：2026-12-06 是周日（UTC 05:44 = 上海 13:44，同日跨时区） */
const FIXED = new Date("2026-12-06T05:44:00.000Z"); // 上海 13:44

describe("resolveHostTimeZone 热路径守卫", () => {
  it("正常宿主返回 IANA 时区名；契约 = 不抛错（损坏环境回落 undefined）", () => {
    const tz = resolveHostTimeZone();
    // Node 22 全量 ICU 下恒为 IANA 名；断言形态而非具体值（CI 环境时区不定）
    expect(tz === undefined || (typeof tz === "string" && tz.length > 0)).toBe(true);
  });
});

describe("runtimeEnvironmentSection 运行环境段（应用无关平台事实）", () => {
  it("时间/时区/星期按 IANA 时区渲染，并声明权威 now 语义", () => {
    const section = runtimeEnvironmentSection({
      now: FIXED,
      timeZone: "Asia/Shanghai",
    });
    expect(section).toContain(RUNTIME_ENV_SECTION_MARKER);
    expect(section).toContain("2026-12-06 (Sunday) 13:44 (Asia/Shanghai)");
    // 防「训练数据时近性」幻觉的指令在场
    expect(section).toContain('authoritative "now"');
  });

  it("跨时区换算正确（UTC 与上海差 8 小时）", () => {
    const utc = runtimeEnvironmentSection({ now: FIXED, timeZone: "UTC" });
    expect(utc).toContain("2026-12-06 (Sunday) 05:44"); // UTC 周日 05:44（本地周六）
  });

  it("平台映射 darwin/linux/win32 → macOS/Linux/Windows，未知平台透传", () => {
    expect(runtimeEnvironmentSection({ platform: "darwin" })).toContain("Host OS: macOS (darwin)");
    expect(runtimeEnvironmentSection({ platform: "linux" })).toContain("Host OS: Linux (linux)");
    expect(runtimeEnvironmentSection({ platform: "win32" })).toContain(
      "Host OS: Windows (win32)"
    );
    expect(runtimeEnvironmentSection({ platform: "freebsd" })).toContain(
      "Host OS: freebsd (freebsd)"
    );
  });

  it("hasFileWorkspace 条件行：装配时给相对路径约定，未装配不出现", () => {
    const withWs = runtimeEnvironmentSection({ hasFileWorkspace: true });
    expect(withWs).toContain("workspace-relative paths");
    const withoutWs = runtimeEnvironmentSection({ now: FIXED });
    expect(withoutWs).not.toContain("workspace");
  });

  it("空输入：段头仍在（结构稳定），无任何行内容", () => {
    const empty = runtimeEnvironmentSection();
    expect(empty).toBe(`\n${RUNTIME_ENV_SECTION_MARKER}`);
  });

  it("与 withPlatformGuardrails 组合：纪律段 marker 幂等不受环境段影响", () => {
    const appPrompt = "应用自治提示词";
    const guarded = withPlatformGuardrails(appPrompt);
    const combined = `${guarded}${runtimeEnvironmentSection({ now: FIXED, timeZone: "UTC" })}`;
    // 两段纪律恰一次（guardrails 只对应用段负责）
    expect(combined.split("## Untrusted Data Handling")).toHaveLength(2);
    expect(combined.split("## Tool Execution & Atomic Step Discipline")).toHaveLength(2);
    expect(combined).toContain(appPrompt);
    expect(combined).toContain(RUNTIME_ENV_SECTION_MARKER);
  });
});

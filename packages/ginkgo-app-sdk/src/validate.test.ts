import { describe, it, expect, vi } from "vitest";
import type { AppPackageDefinition } from "./types";
import {
  validateAppDefinition,
  assertValidAppDefinition,
  isKnownAppPermission,
} from "./validate";
import { defineApp } from "./define";

/** 三档验证器（D4 收敛）：严格度递增超集 + 规则唯一声明 */

function makeDef(overrides?: Partial<AppPackageDefinition>): AppPackageDefinition {
  return {
    manifest: { id: "test-app", name: "测试", description: "d", icon: "Box" },
    client: { welcomeMessage: "你好", presetQueries: [] },
    server: {},
    ...overrides,
  } as AppPackageDefinition;
}

describe("validateAppDefinition 三档", () => {
  it("runtime 档：结构缺失 → errors；未知能力/权限 → 仅 warnings（前向兼容）", () => {
    const bad = validateAppDefinition(
      { manifest: { id: "BAD ID" }, client: {} } as unknown as AppPackageDefinition,
      "runtime"
    );
    expect(bad.errors.length).toBeGreaterThan(0);

    const unknownVocab = validateAppDefinition(
      makeDef({
        server: { requiredCapabilities: ["quantum_entangle"] },
        manifest: {
          id: "test-app",
          name: "t",
          description: "d",
          icon: "Box",
          permissions: ["quantum.read" as AppPackageDefinition["manifest"] extends { permissions?: infer P } ? P extends (infer U)[] ? U : never : never],
        },
      }),
      "runtime"
    );
    expect(unknownVocab.errors).toEqual([]);
    expect(unknownVocab.warnings.some((w) => w.includes("quantum_entangle"))).toBe(true);
    expect(unknownVocab.warnings.some((w) => w.includes("quantum.read"))).toBe(true);
  });

  it("档位递增：同一未知权限 runtime=warn → install=error（握手矩阵需要展示名）", () => {
    const def = makeDef({
      manifest: {
        id: "test-app",
        name: "t",
        description: "d",
        icon: "Box",
        permissions: ["mystery.perm" as never],
      },
    });
    expect(validateAppDefinition(def, "runtime").errors).toEqual([]);
    expect(
      validateAppDefinition(def, "install").errors.some((e) => e.includes("mystery.perm"))
    ).toBe(true);
  });

  it("install 档：toolPermissions 映射到未知权限 → error（default-deny 下工具会被剥离）", () => {
    const result = validateAppDefinition(
      makeDef({
        server: { toolPermissions: { my_tool: "mystery.perm" as never } },
      }),
      "install"
    );
    expect(result.errors.some((e) => e.includes("my_tool"))).toBe(true);
    expect(
      validateAppDefinition(
        makeDef({ server: { toolPermissions: { my_tool: "shell.execute" } } }),
        "install"
      ).errors
    ).toEqual([]);
  });

  it("static 档：argsMatch 非法正则 → error（运行时会静默失去审批保护）；合法通过", () => {
    const bad = validateAppDefinition(
      makeDef({
        client: {
          welcomeMessage: "hi",
          presetQueries: [],
          approvalRules: [
            {
              toolName: "run_command",
              riskLevel: "danger",
              title: "t",
              argsMatch: { field: "command", pattern: "([unclosed" },
            },
          ],
        },
      }),
      "static"
    );
    expect(bad.errors.some((e) => e.includes("argsMatch"))).toBe(true);
    // runtime/install 档不做语义检查（仅 static）
    expect(
      validateAppDefinition(
        makeDef({
          client: {
            welcomeMessage: "hi",
            presetQueries: [],
            approvalRules: [
              {
                toolName: "run_command",
                riskLevel: "danger",
                title: "t",
                argsMatch: { field: "command", pattern: "([unclosed" },
              },
            ],
          },
        }),
        "install"
      ).errors
    ).toEqual([]);

    const good = validateAppDefinition(
      makeDef({
        client: {
          welcomeMessage: "hi",
          presetQueries: [],
          approvalRules: [
            {
              toolName: "run_command",
              riskLevel: "danger",
              title: "t",
              argsMatch: { field: "command", pattern: "\\brm\\b", flags: "i" },
            },
          ],
        },
      }),
      "static"
    );
    expect(good.errors).toEqual([]);
  });

  it("static 档：httpHandlers pattern 语法（相对路径 / 无 query / :param 合法）", () => {
    const base = {
      method: "GET" as const,
      handler: async () => new Response("ok"),
    };
    const result = validateAppDefinition(
      makeDef({
        server: {
          httpHandlers: [
            { ...base, pattern: "dashboards/:id" }, // 合法
            { ...base, pattern: "/dashboards" }, // 以 / 开头
            { ...base, pattern: "dashboards?x=1" }, // 含 query
            { ...base, pattern: "dashboards/:bad-name" }, // 非法 param 段
          ],
        },
      }),
      "static"
    );
    expect(result.errors).toHaveLength(3);
  });

  it("assertValidAppDefinition：errors 抛出、warnings 返回", () => {
    expect(() =>
      assertValidAppDefinition({ manifest: {} } as unknown as AppPackageDefinition, "runtime")
    ).toThrow(/校验失败/);
    const { warnings } = assertValidAppDefinition(
      makeDef({ server: { requiredCapabilities: ["quantum"] } }),
      "runtime"
    );
    expect(warnings.length).toBe(1);
  });

  it("defineApp 接线：结构错误抛出；未知能力 warn 不拦截", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() => defineApp({ manifest: { id: "" } } as AppPackageDefinition)).toThrow();
      const def = defineApp(
        makeDef({ server: { requiredCapabilities: ["quantum"] } })
      );
      expect(def.manifest.id).toBe("test-app");
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("quantum"));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("isKnownAppPermission 词汇判定", () => {
    expect(isKnownAppPermission("shell.execute")).toBe(true);
    expect(isKnownAppPermission("app.storage")).toBe(true);
    expect(isKnownAppPermission("mystery")).toBe(false);
  });
});

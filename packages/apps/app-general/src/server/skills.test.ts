// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import { USER_SKILLS_DIR } from "@ginkgolab/skills/resolver";
import { generalSkillsResolver } from "./skills";

/**
 * 技能解析器接线（docs/skills-mechanism-plan.md §4）：
 * - 真实 ~/.agents/skills 冒烟（无该目录环境整体跳过——机制隐身即正确行为）；
 * - includeTags 过滤只裁目录可见面；resolve 对全部已加载 id 放行；
 * - 组装指令含框架声明。
 */

const hasRealDir = fs.existsSync(USER_SKILLS_DIR);

describe("general skills resolver", () => {
  it.skipIf(!hasRealDir)("真实目录冒烟：目录非空且 html-design-skills 可见（tags 命中）", () => {
    const resolver = generalSkillsResolver();
    const list = resolver.list();
    expect(list.length).toBeGreaterThan(0);
    // html-design-skills 的 description 含「html/排版」→ includeTags 命中
    expect(list.some((m) => m.id === "html-design-skills")).toBe(true);
    // agent 侧运维技能（zentao）不在目录可见面（tags 不命中）
    expect(list.every((m) => !m.id.includes("zentao"))).toBe(true);
  });

  it.skipIf(!hasRealDir)("resolve：可见 id 返回含框架声明的组装指令；未知 id undefined", () => {
    const resolver = generalSkillsResolver();
    const resolved = resolver.resolve("html-design-skills");
    expect(resolved).toBeDefined();
    expect(resolved!).toContain("SKILL FRAMEWORK");
    expect(resolver.resolve("no-such-skill-xyz")).toBeUndefined();
  });

  it("resolve 对被目录过滤隐藏的 id 仍放行（过滤只裁可见性）", () => {
    const resolver = generalSkillsResolver();
    // zentao 若本机存在（agent 侧技能库），目录不可见但 resolve 可用
    const hidden = resolver.resolve("zentao-cli");
    if (hidden) expect(hidden).toContain("SKILL FRAMEWORK");
  });
});

// 集成级 e2e（真实技能库 → llm use_skill 工具链，无 LLM 调用）
import { createUseSkillTool } from "@ginkgolab/skills";

describe("集成 e2e：真实 resolver → use_skill 工具", () => {
  it.skipIf(!hasRealDir)("resolver 接入工具后：目录可见 → 取回组装指令", async () => {
    const resolver = generalSkillsResolver();
    const tool = createUseSkillTool({ resolver });
    const list = await resolver.list();
    const res = (await tool.execute!(
      { skill: "html-design-skills" },
      { toolCallId: "e2e", messages: [] } as never
    )) as { success: boolean; prompt: string };
    expect(list.length).toBeGreaterThan(0);
    expect(res.success).toBe(true);
    // 组装指令三件套齐全：框架声明 + 技能正文 + 执行指引
    expect(res.prompt).toContain("SKILL FRAMEWORK");
    expect(res.prompt).toContain("SKILL EXECUTION");
  });

  it.skipIf(!hasRealDir)("未知 id 经真实目录 → 失败列相近候选", async () => {
    const resolver = generalSkillsResolver();
    const tool = createUseSkillTool({ resolver });
    const res = (await tool.execute!(
      { skill: "html-design" },
      { toolCallId: "e2e2", messages: [] } as never
    )) as { success: boolean; error: string };
    expect(res.success).toBe(false);
    expect(res.error).toContain("html-design-skills");
  });
});

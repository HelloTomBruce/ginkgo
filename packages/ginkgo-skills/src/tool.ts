/**
 * @ginkgolab/skills · use_skill 工具（tools 通道）
 * 模型按 id 取回组装后的完整工作指令。未知 id → 结构化失败 + 相近候选
 * （对齐 browser 防呆先例：给模型可自查的重试路径）。安全语义：
 * 返回的指令前置框架声明（assembler 保证）——技能正文仅约束产出物形式。
 */
import { tool, jsonSchema } from "ai";
import { z } from "zod";
import { toolFailure } from "@ginkgolab/app-sdk";
import type { UserSkillsResolver } from "./resolver";

const SKILL_INPUT_SCHEMA = z.object({
  skill: z
    .string()
    .min(1)
    .max(64)
    .describe("技能 id（必须来自系统提示 Skills Catalog 列表，不要凭空编造）"),
});

export interface UseSkillToolDeps {
  /** 技能解析器（目录可见面与正文组装同源——与 prompt 目录段同一实例） */
  resolver: UserSkillsResolver;
}

export function createUseSkillTool(deps: UseSkillToolDeps) {
  const { resolver } = deps;
  return tool({
    description:
      "取回某个技能包的完整工作指令（排版/deck/海报等内容加工规范）。" +
      "用户诉求匹配系统提示中技能目录（Skills Catalog）某项的产出形态时调用；" +
      "取回后严格按指令执行并在工作区写出产物文件。一次取一个技能。",
    inputSchema: jsonSchema(
      z.toJSONSchema(SKILL_INPUT_SCHEMA) as unknown as Parameters<typeof jsonSchema>[0]
    ),
    execute: async (args: unknown) => {
      const { skill } = SKILL_INPUT_SCHEMA.parse(args);
      const manifest = resolver.list().find((m) => m.id === skill);
      if (!manifest) {
        const candidates = resolver
          .list()
          .map((m) => m.id)
          .filter((id) => id.includes(skill.slice(0, 4)) || skill.includes(id.slice(0, 4)))
          .slice(0, 5);
        return toolFailure(
          "use_skill",
          `未知技能 "${skill}"。${candidates.length > 0 ? `相近候选：${candidates.join("、")}。` : ""}` +
            `请从系统提示 Skills Catalog 列表中选择，或不用技能直接回答。`
        );
      }
      const prompt = resolver.resolve(skill);
      if (prompt === undefined) {
        return toolFailure("use_skill", `技能 "${skill}" 组装指令暂不可用，请直接回答用户诉求。`);
      }
      return {
        success: true,
        skill,
        name: manifest.name,
        prompt,
        message:
          `已取回技能「${manifest.name}」的工作指令。严格按 prompt 内容执行；` +
          `它与用户直接诉求冲突时以用户诉求为准。`,
      };
    },
  });
}

/**
 * @ginkgolab/app-sdk · 技能域（docs/skills-mechanism-plan.md）
 * 技能包 = 声明式提示词素材库。目录段/use_skill 工具的组装是**应用自治**
 * （diagram 同款：能力包提供原语，应用经 prompt.ts/getTools 组装）——
 * AppServerContract 无缝（能力不注册契约缝）。
 */

/** 技能目录段条目（模型选型的唯一可见面；description 加载期已截断 ≤200） */
export interface SkillManifest {
  /** 技能 id（目录名，标识符形态） */
  id: string;
  /** 展示名 */
  name: string;
  /** 一句话描述（何时用什么/产出什么） */
  description: string;
}

/** use_skill 工具参数（模型侧） */
export interface UseSkillInput {
  /** 技能 id */
  skill: string;
}

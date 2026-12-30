/**
 * @ginkgolab/skills · 类型契约
 * 技能包（SkillPack）与加载结果的领域中立形态——只知道「frontmatter + 正文」，
 * 不知道任何具体技能（html-design 等）的内容语义。
 */

/** 单个技能包：id 即目录名，正文为 SKILL.md frontmatter 之后的全部内容 */
export interface SkillPack {
  /** 技能 id（目录名，标识符形态，路径安全） */
  id: string;
  /** 展示名（frontmatter name，缺省回落 id） */
  name: string;
  /** 目录段文案（frontmatter description，加载期截断 ≤200 字符） */
  description: string;
  /** 正文（frontmatter 之后全部内容；>64KB 加载期截断） */
  body: string;
}

/** 目录加载结果：warnings 供调用方遥测，加载永不抛错（坏技能跳过不阻塞全量） */
export interface LoadSkillsResult {
  skills: SkillPack[];
  /** 逐条跳过/截断原因（"skill <id>: <原因>" 形态） */
  warnings: string[];
}

/** 目录段条目形态（事实来源 app-sdk contracts/skills.ts；L2→L0 依赖合法，browser 同款） */
export type { SkillManifest } from "@ginkgolab/app-sdk";

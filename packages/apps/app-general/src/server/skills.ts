/**
 * app-general · 技能接入（docs/skills-mechanism-plan.md §4）
 * 应用不承载技能加载逻辑——L2 @ginkgolab/skills 的工厂是唯一实现；本文件
 * 只做应用自治的两个声明：includeTags 词表（目录可见性裁剪）与数据源目录。
 * 其他应用接入技能机制：同样一行 `skills: createUserSkillsResolver({...})`，
 * 不 import 本应用（应用间互不 import 红线）。
 */
import { createUserSkillsResolver } from "@ginkgolab/skills/resolver";

/** 内容产出型收窄：77 个 agent 侧技能里大量依赖 Ginkgo 没有的工具
 * （zentao/apifox/browser 回归），目录注入是噪音。词表是应用自治声明。 */
const GENERAL_SKILL_INCLUDE_TAGS = [
  "html",
  "排版",
  "deck",
  "ppt",
  "海报",
  "设计",
  "文档",
  "报告",
  "简历",
  "原型",
  "杂志",
  "文章",
];

// 单例（非每次调用新建）：L2 工厂的缓存是实例内闭包——每请求新建实例会让
// mtime 缓存失效形同虚设（每轮 LLM 请求重读全部技能文件）。模块级持有一份。
const generalResolver = createUserSkillsResolver({
  includeTags: GENERAL_SKILL_INCLUDE_TAGS,
});

export const generalSkillsResolver = () => generalResolver;

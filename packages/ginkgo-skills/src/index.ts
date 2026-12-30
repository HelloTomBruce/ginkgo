/**
 * @ginkgolab/skills 主入口（客户端安全面）：
 * types / assembler / prompt（纯函数）/ tool（ai tool()）——可进浏览器 bundle。
 * Node 面（node:fs）走子路径导入：
 * - "@ginkgolab/skills/loader"   → loadSkillsFromDir
 * - "@ginkgolab/skills/resolver" → createUserSkillsResolver / USER_SKILLS_DIR
 * （loader/resolver 不进 barrel：prompt.ts 若从主入口取 renderSkillsCatalog
 *  会把 node:fs 拖进客户端 chunk——Turbopack external panic 实测教训）
 */
export * from "./types";
export * from "./assembler";
export * from "./prompt";
export * from "./tool";

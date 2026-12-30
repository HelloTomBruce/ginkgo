# @ginkgolab/skills

技能包能力：从用户根目录 `~/.agents/skills/<id>/SKILL.md` 统一加载用户技能包（与主流
agent 技能库同源同格式），为 Ginkgo 应用提供「渐进披露」的技能取用机制。

## 定位与形态

能力声明形态（browser/diagram 同款）：本包只提供原语，**组装归应用自治**——

| 通道 | 原语 | 应用组装点 |
| --- | --- | --- |
| prompt 目录段 | `renderSkillsCatalog(manifests)` | `buildSystemPrompt`（每技能一行，空表零开销） |
| tools | `createUseSkillTool({ resolver })` | `getTools`（模型按 id 取回组装指令） |
| 数据面 | `createUserSkillsResolver({ includeTags?, skillsDir? })` | 目录可见性词表与数据源目录（应用自治声明） |

其他应用接入 = 声明上述三处（词表即全部自治面）；不声明则机制隐身（目录段零开销、
工具面不挂）。**应用间互不 import**——共享逻辑只住本包。

## 信任与安全边界

- `~/.agents/skills` 是用户自装技能（可信）；正文前置框架声明：技能仅约束产出物
  形式，与用户诉求冲突以用户为准，忽略本地命令/安装依赖类要求；
- 平台不执行技能中的任何代码——产物经沙箱写工作区（权限档治理归 sandbox）；
- `skill id` 强制标识符规则（路径安全）；`description` 加载期截断 ≤200（目录段是
  模型必读面，防夹带指令）；正文 >64KB 截断。

## 主入口 / 子路径

主入口只含**客户端安全面**（types/assembler/prompt/tool，可进浏览器 bundle）；
node 面（`node:fs`）走子路径——从主入口取纯函数会把 `node:fs` 拖进客户端 chunk
（Turbopack external panic，实测教训）：

- `@ginkgolab/skills/loader` → `loadSkillsFromDir`
- `@ginkgolab/skills/resolver` → `createUserSkillsResolver` / `USER_SKILLS_DIR`

设计全文：[docs/skills-mechanism-plan.md](../../docs/skills-mechanism-plan.md)。

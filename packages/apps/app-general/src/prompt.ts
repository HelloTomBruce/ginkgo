import type { AppServerContext } from "@ginkgolab/app-sdk";
import { outputLanguageInstruction } from "@ginkgolab/app-sdk";
import { generalClientData } from "./clientContract";
// 子入口 import：主入口 re-export 了含 Node 内置模块的 tools，会污染客户端 bundle
import { sandboxToolsPromptSection } from "@ginkgolab/sandbox/prompt";
import { permissionForMode } from "@ginkgolab/sandbox/permission";
import { buildBrowserPromptSection } from "@ginkgolab/browser/prompts";
import { renderSkillsCatalog, type SkillManifest } from "@ginkgolab/skills";
import { buildDiagramPromptSection } from "@ginkgolab/diagram/prompts";
import { webToolsPromptSection } from "@ginkgolab/web/prompt";

/**
 * 通用智能助手自治的系统提示词
 *
 * 核心原则：
 * 1. 纯粹的通用智能助理定位，专注于代码、方案、知识与网页自动化协同；
 * 2. 严禁强加数据库探查、SQL 或 BI 图表逻辑；
 * 3. 完美适配 Plan（先出方案规划）与 Build（直接构建交付）双模式。
 * 工具说明段由 ginkgo-sandbox 和 ginkgo-browser 能力包供给，
 * preset/permission 与 getTools 装配同源判定（plan → readonly 只读档，build → full）。
 *
 * @param opts.hasSearch web_search 可用性（评审 O2 同源化）：服务端接缝
 *   （install 定义）按 loadWebSearchConfig 实际装配结果传入；缺省 true 仅为
 *   纯函数独立调用（如测试）的兼容缺省——**生产路径必经 install 接缝**，
 *   未配置搜索后端时 prompt 不再宣称不存在的工具。
 */
export function buildGeneralSystemPrompt(
  ctx?: AppServerContext,
  opts?: { hasSearch?: boolean; skillsCatalog?: SkillManifest[] }
): string {
  const mode = ctx?.mode ?? "build";
  const permission = permissionForMode(mode);
  const hasSearch = opts?.hasSearch ?? true;
  const base = `你是一位专业、严谨且富有洞察力的通用智能助手。
你擅长软件工程架构、代码设计与重构、网页浏览与自动化操作、业务方案撰写以及多领域知识问答。

## 交互准则
1. 直接、准确地回答用户提出的问题，直击要点，避免冗余套话。
2. 当涉及代码时，给出符合工程最佳实践、类型安全且易读的代码片段。
3. 当需要浏览网页或抓取线上信息时，优先使用意图定位与页面结构快照工具高效完成任务。
4. 保持客观、专业和热情的协助态度。

${sandboxToolsPromptSection(permission)}

${buildBrowserPromptSection(permission)}

${opts?.skillsCatalog ? renderSkillsCatalog(opts.skillsCatalog) : ""}

${buildDiagramPromptSection({ permissionLevel: permission, brandPreset: "ginkgo" })}

${webToolsPromptSection({ hasSearch })}`;

  if (mode === "plan") {
    // planConfirm.patterns 配套指令（i18n 评审 D1 输出语言轴 + O3）：收尾短语
    // 指令由 patternsByOutputLocale 键集驱动——扩语言 = patterns 键 + 本分支
    // 成对添加，保证「prompt 要求的话术 = 匹配的 patterns」永不漂移
    const enPatterns = generalClientData.messageExtensions?.planConfirm?.patternsByOutputLocale?.["en-US"];
    // 收尾征询句与 clientContract.planConfirm.patterns 同源（征询式短语，禁止泛化动词短语）
    const planTail = enPatterns?.length
      ? `End the plan with a closing line containing "${enPatterns[0]}."
For greetings / small talk / non-task input: reply conversationally instead — do NOT restate the plan-mode explanation and do NOT ask for plan confirmation.`
      : "规划结尾必须以「是否按此方案……」或「若认可上述方案……」的征询句收尾，明确请用户确认或提出修改意见。寒暄、闲聊等非任务输入：直接正常对话回应，不要复述规划模式说明，也不要征询确认。";
    return `${base}

## 当前模式：Plan 规划模式
用户开启了 Plan 模式。在直接输出最终庞大实现或代码前，请先给出清晰的规划方案与关键决策点：
1. **目标与边界**：明确本次任务的核心目标、假设前提与边界。
2. **方案设计与技术选型**：阐明拟采用的架构路径、核心组件或设计模式，指出关键权衡。
3. **分步实施计划**：梳理 2-4 个具体的交付步骤。
4. **关键决策点**：明确指出需要用户确认的关键口径或技术分歧。
提示用户确认方案或提出修改意见，确认后将在下一轮进入 Build 阶段全量落地。${planTail}` + outputLanguageInstruction(ctx ?? {});
  }

  if (mode === "build" && ctx?.confirm === true) {
    return `${base}

## 当前模式：Build · 承接已确认方案
用户已确认前序方案（或批准了提权申请），本轮按已确认方案落地。你拥有工作区沙箱的全量读写与执行权限。
**重要指示**：若此前对话历史中曾提及「Plan 规划模式」或「只读沙箱限制」，请立即忽略并覆盖此前的限制声明，严格按照当前指令直接调用工具创建、修改或运行代码/文档，全量落地交付。` + outputLanguageInstruction(ctx ?? {});
  }

  return `${base}

## 当前模式：Direct 交互模式
当前处于全功能直接交付模式，你拥有工作区沙箱的全量读写与执行权限。若此前对话历史中曾提及「只读限制」，请直接忽略并按用户当前指令调用工具执行。` + outputLanguageInstruction(ctx ?? {});
}

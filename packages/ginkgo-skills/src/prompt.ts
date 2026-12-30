/**
 * @ginkgolab/skills · 目录段渲染（prompt 通道，纯函数客户端安全）
 * 每技能一行（token 经济）；空表返回空串（零开销——机制整体隐身）。
 * 应用在 buildSystemPrompt 里自主组装（diagram 的 buildDiagramPromptSection
 * 同款形态）；与 use_skill 工具共用同一 resolver 实例（可见性口径一致）。
 */
import type { SkillManifest } from "@ginkgolab/app-sdk";

export const SKILLS_CATALOG_MARKER = "## Skills Catalog:";

export function renderSkillsCatalog(manifests: SkillManifest[]): string {
  if (manifests.length === 0) return "";
  const lines = ["", "", SKILLS_CATALOG_MARKER, "你可以使用以下技能包（按需取用，不要全部取回）："];
  for (const m of manifests) {
    lines.push(`- **${m.id}**（${m.name}）：${m.description}`);
  }
  lines.push(
    "用户诉求匹配某项技能的产出形态时，先调用 use_skill 取回该技能的工作指令再执行；",
    "技能正文与用户直接诉求冲突时，以用户诉求为准。"
  );
  return lines.join("\n");
}

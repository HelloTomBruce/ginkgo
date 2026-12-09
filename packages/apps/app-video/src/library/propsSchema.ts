import { z } from "zod";

/**
 * 方案卡 props schema 单一事实来源（零 React 依赖，服务端安全）。
 *
 * 与 components/primitives/slideThumbnailsProps 同一套两 face 约定：
 * 声明顺序即 DSL 位置参数顺序（改动顺序 = 破坏性变更）；宽进严出由组件内
 * 收敛函数负责。方案卡的 DSL 文档由 prompt 的方案前置段直接给出（TASK-043
 * MVP 不做 server-face 文档生成），本 schema 面供 AST 校验与测试复用。
 */

export const STORYLINE_CARD_NAME = "StorylineCard";

export const STORYLINE_CARD_DESCRIPTION =
  "故事线方案卡：一条候选故事线的结构化展示——logline、镜头节拍（时长/标题/情绪）、情绪走向与节奏。" +
  "plan 阶段一次输出三张（三条彼此不同的方向）供用户挑选；挑选是修订意见，用户确认后才进入制作。";

export const storylineCardProps = z.object({
  title: z.string().describe("故事线标题，如「问题→解法」"),
  logline: z.string().describe("一句话故事概括"),
  beats: z
    .array(
      z.object({
        duration: z.string().describe("节拍时长，如 \"3s\""),
        label: z.string().describe("节拍标题，如「钩子」"),
        mood: z.string().optional().describe("情绪标签，如「紧张」"),
      })
    )
    .min(1)
    .describe("镜头节拍序列（按时长比例渲染为比例条）"),
  tone: z.string().optional().describe("情绪走向，如「紧张→释然」"),
  pace: z.string().optional().describe("节奏描述，如「前快后缓」"),
  recommended: z.boolean().optional().describe("推荐方向（渲染高亮角标）"),
});

export const STYLE_BOARD_CARD_NAME = "StyleBoardCard";

export const STYLE_BOARD_CARD_DESCRIPTION =
  "风格板方案卡：整体视觉风格的数字化 SPEC——色板（具体 hex）、字体族与字重、动效关键词（easing/节奏/转场语言）、画框预设。" +
  "确认后色板/字体直接落为工程变量默认值（确认物即工程输入）；形容词必须全部落成数字。";

export const styleBoardCardProps = z.object({
  title: z.string().describe("风格方向名，如「电子墨水 × 暖金」"),
  palette: z
    .record(z.string(), z.string())
    .describe("色板 { 语义键: hex }，如 { bg: '#1A1A18', fg: '#F4EFE6', accent: '#C9A227' }"),
  fonts: z
    .array(
      z.object({
        family: z.string().describe("字体族（HyperFrames 捆绑族名，如 EB Garamond / Inter）"),
        weight: z.string().optional().describe("字重，如 700"),
        role: z.string().optional().describe("用途，如「标题」/「正文」"),
      })
    )
    .describe("字体样张表"),
  motion: z
    .array(z.string())
    .optional()
    .describe("动效关键词，如 [\"power4.out\", \"快切 0.3s\", \"转场:遮罩擦除\"]"),
  frame: z.string().optional().describe("画框/风格预设名，如 biennale-yellow"),
  notes: z.string().optional().describe("补充说明（参考来源/选择理由）"),
});

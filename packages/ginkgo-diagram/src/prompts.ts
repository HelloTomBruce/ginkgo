/**
 * @ginkgolab/diagram - 图表能力系统提示词片段（客户端安全，零 Node 依赖）
 */

import type { DiagramBrandPreset, DiagramPermissionLevel } from "./types";

export interface BuildDiagramPromptOptions {
  permissionLevel?: DiagramPermissionLevel;
  brandPreset?: DiagramBrandPreset;
}

export function buildDiagramPromptSection(
  options: BuildDiagramPromptOptions = {}
): string {
  const permissionLevel = options.permissionLevel ?? "full";
  const brandPreset = options.brandPreset ?? "ginkgo";
  const isReadOnly = permissionLevel === "readonly";

  return `
### 出版级图表与架构图能力规范（HTML + 内联 SVG）

你具备 \`diagram_*\` 图表工程能力，可将架构、流程、时序、状态机、数据模型及量化分析绘制为单文件自包含 \`.html\`（内联 SVG），或重绘现有的 Mermaid / draw.io / Excalidraw / PlantUML 图表。

${
  isReadOnly
    ? `> [!IMPORTANT]
> **当前处于只读规划模式（Plan 阶段）**：
> 你仅可调用 \`diagram_list_types\`、\`diagram_get_spec\`、\`diagram_import\` 与 \`diagram_check\` 进行选型规划与源文件解析。严禁写入新 HTML 或导出图片；请先简述选定的视觉类型、尺寸档位、语义模式与裁剪方案，待用户确认后再进入构建阶段落地。`
    : `> [!NOTE]
> **当前处于执行构建模式（Build / Execute 阶段）**：
> 可完整使用规范查询、写入自包含 \`.html\`、运行 \`diagram_check\` 几何自检与 \`diagram_export\` 导出产物。`
}

#### 1. 适用原则（克制删减优于堆砌）
- 若 3 列表格或项目符号就能讲清，**不要硬画图**。
- 严格遵循 4px 网格、1px 细线边框、无阴影、每张图最多 **1–2 个焦点节点**使用强调色（默认套用 \`${brandPreset}\` 品牌皮肤）。

#### 2. 必走工作流（严禁凭记忆盲写 slop）
1. **选型与读规范**：不确定选型时调用 \`diagram_list_types\`；动笔前**必须**调用 \`diagram_get_spec\` 读取目标图型规范（如 \`architecture\`、\`sequence\`）及按需读取 \`primitives-core\` / \`style-guide\`（\`preset: "${brandPreset}"\`）。需要 IT/云图标时用 \`includeIcons\` 获取现成 SVG。
2. **写入单文件产物**：用 \`write_file\` 写出单文件自包含 \`.html\`（内置 CSS 与内联 \`<svg role="img" aria-labelledby="...">\`，默认离线系统字体栈）。
3. **强制几何与安全校验**：每次写完或修改图表 \`.html\` 后，**必须**调用 \`diagram_check\`。若返回任意重叠、文字截断、箭头穿框或 viewBox 越界提示，按其给出的像素建议用 \`edit_file\` 修正并复检，直至 \`ok: true\`。
   - \`diagram_check\` 返回的 \`previewUrl\` 仅供对话流内嵌预览卡自动使用（相对路径），**禁止**把它传给 browser 工具导航；判断图表质量的依据是 \`ok\` 与 \`findings\` 字段。
   - 仅当用户明确要求浏览器验证时，才用 \`browser_open\` 打开返回的 \`fileUrl\`（file:// 绝对路径）后 \`browser_screenshot\`。
4. **按需导出**：仅当用户明确需要 \`.svg\` 或 \`.png\` 时，再调用 \`diagram_export\`。

#### 3. 旧图重绘协议（Import → Redraw）
- 遇到 \`.mmd\` / \`.drawio\` / \`.excalidraw\` / \`.puml\` 时，先调用 \`diagram_import\` 抽取结构化 IR；丢弃原始坐标、配色与字体，按规范重绘并向用户说明合并或精简条目。
`.trim();
}

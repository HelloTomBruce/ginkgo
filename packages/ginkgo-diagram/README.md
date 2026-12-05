# @ginkgolab/diagram

Ginkgo 智能体应用平台 L2 图表能力包：将出版级（Editorial）单文件 HTML + 内联 SVG 图表规范、旧图导入解析（Mermaid / draw.io / Excalidraw / PlantUML）、几何与无障碍校验及多格式导出封装为标准 AI SDK 工具与客户端预览组件。

## 导出入口

- `@ginkgolab/diagram`：服务端全量入口（`createDiagramTools`、`checkDiagramHealth`、`exportDiagram` 等）
- `@ginkgolab/diagram/tools`：AI 工具集工厂
- `@ginkgolab/diagram/prompts`：客户端安全的提示词片段构造器 `buildDiagramPromptSection`
- `@ginkgolab/diagram/types`：纯类型定义
- `@ginkgolab/diagram/presets`：Ginkgo 品牌皮肤 Token 预设
- `@ginkgolab/diagram/client`：`DiagramPreviewCard` 与 `HtmlArtifactPreview` React 预览组件

## 运行环境要求

- Node.js >= 22.12
- Python 3（运行 `references/` 配套校验与导入脚本，零第三方 Python 依赖）
- `sharp`（可选依赖，用于将导出 SVG 光栅化为 PNG）

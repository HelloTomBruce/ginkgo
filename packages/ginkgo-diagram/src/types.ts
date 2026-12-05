/**
 * @ginkgolab/diagram - 纯类型定义（客户端安全，零 Node 内置依赖）
 */

export type DiagramPermissionLevel = "full" | "readonly";

export type DiagramBrandPreset = "ginkgo" | "default" | "dark" | "terminal";

export type DiagramCategory =
  | "architecture"
  | "flow"
  | "data"
  | "chart"
  | "planning"
  | "pattern";

export type DiagramImportFormat = "mermaid" | "drawio" | "excalidraw" | "plantuml";

export type DiagramExportFormat = "svg" | "png";

export interface DiagramTypeEntry {
  id: string;
  name: string;
  labelZh: string;
  category: Exclude<DiagramCategory, "pattern">;
  whenToUse: string;
  referenceFile: string;
}

export interface SemanticPatternEntry {
  id: string;
  name: string;
  trigger: string;
  nearestType: string;
  referenceFile: string;
}

export interface DiagramThemeTokens {
  paper: string;
  paper2: string;
  ink: string;
  inkStrong: string;
  muted: string;
  soft: string;
  rule: string;
  ruleSolid: string;
  accent: string;
  accentTint: string;
  link: string;
  goldHint?: string;
}

export interface DiagramFinding {
  source: "self_check" | "geometry";
  message: string;
}

export interface DiagramCheckResult {
  ok: boolean;
  selfCheckPassed: boolean;
  geometryPassed: boolean;
  relativePath: string;
  title?: string;
  previewUrl?: string;
  findings: DiagramFinding[];
}

export interface DiagramExportResult {
  ok: boolean;
  format: DiagramExportFormat;
  sourcePath: string;
  outputPath: string;
  bytes: number;
  previewUrl?: string;
}

export interface CreateDiagramToolsOptions {
  /** 会话工作区沙箱根目录 */
  workspaceDir: string;
  /** 会话 ID（用于生成工作区只读预览 URL） */
  sessionId?: string;
  /** 消费方应用 ID（默认 "general"） */
  appId?: string;
  /** 权限档位：plan 阶段用 readonly，build/execute/direct 用 full */
  permissionLevel?: DiagramPermissionLevel;
  /** 默认品牌皮肤预设 */
  brandPreset?: DiagramBrandPreset;
  /** Python3 可执行文件名或路径（默认 python3） */
  pythonBin?: string;
  /** 外部脚本超时毫秒数（默认 15000） */
  timeoutMs?: number;
}

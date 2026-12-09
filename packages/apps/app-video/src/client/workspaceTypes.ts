/**
 * 工作台共享类型与纯工具（领域中立）：动作网关响应投影、变量声明协议、
 * 工程登记条目、沙箱文件只读投影 URL 与字节格式化。
 * 自 VideoWorkspace.tsx 抽出——类型单一事实来源，panels/hooks 共同消费。
 */
import type { AppWorkspaceProps } from "@ginkgolab/app-sdk";

export type RenderItem = {
  id: string;
  name: string;
  path?: string;
  sizeBytes?: number;
  updatedAt: number;
};

export type SnapshotItem = {
  id: string;
  name: string;
  path?: string;
  sizeBytes?: number;
  updatedAt: number;
};

export type ActionResponse = {
  ok?: boolean;
  output?: string;
  labels?: Record<string, string>;
  url?: string;
  projects?: ProjectEntryData[];
  renders?: RenderItem[];
  snapshots?: SnapshotItem[];
  /** 工程登记清单（TASK-056）：projects.json 真相投影 */
  missing?: string[];
  error?: string;
  /** video_list_variables / video_save_variables（G2b 变量表单） */
  project?: string;
  groups?: VariableGroup[];
  warnings?: string[];
  updated?: { file: string; ids: string[] }[];
  resnapshots?: { composition: string; files: string[] }[];
};

export type VariableKind = "string" | "number" | "color" | "boolean" | "enum";

/** 服务端 compositionVars 的协议投影（工作台侧只消费不解释） */
export type VariableDecl = {
  id: string;
  type?: VariableKind;
  label?: string;
  default?: unknown;
  placeholder?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label?: string }[];
};

export type VariableGroup = {
  file: string;
  compositionId?: string;
  vars: VariableDecl[];
};

/** 工程登记条目（projects.json 真相投影：title 供显示，dir 供 payload.project 传参） */
export type ProjectEntryData = { dir: string; title: string; note?: string };

export type Tab = "概览" | "预览" | "故事板" | "变量" | "时间线" | "检查" | "成片";

/** 动作请求函数（宿主签发；插件 shim 环境外回落全局 fetch） */
export type ActionRequest = AppWorkspaceProps["request"];

export function formatBytes(n?: number): string {
  if (n == null) return "—";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 沙箱文件只读投影 URL（raw 直出位图/视频，宿主 MIME 白名单内格式） */
export function workspaceFileUrl(
  appId: string,
  sessionId: string,
  filePath?: string
): string | undefined {
  if (!filePath) return undefined;
  return `/api/workspace?${new URLSearchParams({
    appId,
    sessionId,
    filePath,
    raw: "true",
  })}`;
}

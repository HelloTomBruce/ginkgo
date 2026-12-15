import fs from "node:fs/promises";
import path from "node:path";

/**
 * 设计系统产物初始化（claude-design-system v3 文件型格式）。
 *
 * 背景：早期提示词让 Agent 把 Tokens 直接写进 project/design-system.json，
 * 但 claude-design-system 的 index 只接受元数据（v:3 / layout:"files" /
 * createdOnFiles），Tokens 必须独立放在 project/tokens.json 且为列表格式。
 * 把索引生成收拢成确定性工具，避免模型手写索引漏字段或写错位置。
 */
export interface DesignSystemInitOptions {
  /** 设计系统名称（写入 index.title 与 tokens.json name） */
  title: string;
  /** 可选命名空间（合法 JS 标识符，用于组件 bundle 全局名） */
  namespace?: string;
}

export interface DesignSystemInitResult {
  success: boolean;
  alreadyInitialized?: boolean;
  indexPath?: string;
  tokensPath?: string;
  readmePath?: string;
  error?: string;
  message?: string;
}

const NAMESPACE_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const RESERVED_NAMESPACES = new Set(["__proto__", "constructor", "prototype"]);

interface IndexShape {
  v?: unknown;
  layout?: unknown;
  createdOnFiles?: unknown;
  convertedFrom?: unknown;
  content?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 与 claude-design-system 的 isDesignSystemIndex 对齐（可编辑索引需带 marker） */
function isValidIndex(value: unknown): value is IndexShape {
  if (!isRecord(value) || isRecord(value.content)) return false;
  if (typeof value.v !== "number" || value.v < 3) return false;
  if (value.layout !== "files") return false;
  return isRecord(value.createdOnFiles) || isRecord(value.convertedFrom);
}

function buildIndex(title: string, namespace: string | undefined, now: string) {
  return {
    v: 3,
    layout: "files",
    createdOnFiles: { v: 1, at: now },
    title,
    ...(namespace ? { namespace } : {}),
    libraries: [],
    sections: {},
    groups: [],
    assetGroups: {},
    blobs: {},
    docs: { readme: "project/README.md", sections: [] },
    lastChange: {
      by: "Agent",
      at: now,
      via: "Ginkgo Design Studio",
      note: "Initialize design system",
    },
  };
}

/** 页面可读的 Tokens 骨架（列表格式；不是 DTCG 映射） */
function buildTokens(title: string) {
  return {
    name: title,
    version: 1,
    color: {
      themes: [
        { id: "light", name: "Light" },
        { id: "dark", name: "Dark" },
      ],
      tokens: [],
    },
    type: {
      fonts: [],
      families: { sans: "system-ui, sans-serif" },
      groups: [],
    },
    spacing: { tokens: [] },
    radius: { tokens: [] },
  };
}

async function pathExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export async function initializeDesignSystem(
  workspaceDir: string,
  options: DesignSystemInitOptions
): Promise<DesignSystemInitResult> {
  const title = options.title.trim();
  if (!title) {
    return { success: false, error: "title 不能为空" };
  }

  let namespace: string | undefined;
  const rawNamespace = options.namespace?.trim();
  if (rawNamespace) {
    if (!NAMESPACE_PATTERN.test(rawNamespace) || RESERVED_NAMESPACES.has(rawNamespace)) {
      return {
        success: false,
        error: "namespace 必须是合法 JS 标识符（不超过 64 字符，且不能是保留名）",
      };
    }
    namespace = rawNamespace;
  }

  const projectDir = path.join(workspaceDir, "project");
  await fs.mkdir(projectDir, { recursive: true });
  const indexPath = path.join(projectDir, "design-system.json");
  const tokensPath = path.join(projectDir, "tokens.json");
  const readmePath = path.join(projectDir, "README.md");

  const indexExists = await pathExists(indexPath);
  if (indexExists) {
    let existing: unknown;
    try {
      existing = JSON.parse(await fs.readFile(indexPath, "utf-8"));
    } catch {
      return {
        success: false,
        error:
          "project/design-system.json 不是合法 JSON；请先备份/修复旧文件（工具不会覆盖无法解析的文件）。",
      };
    }
    if (!isValidIndex(existing)) {
      return {
        success: false,
        error:
          "project/design-system.json 已存在但不是合法的 Design System v3 files 索引（需含 v:3、layout:\"files\"、createdOnFiles 标记）。" +
          "请先把旧文件里的 Tokens 按列表格式迁移到 project/tokens.json，再重试；本工具不会覆盖旧文件。",
      };
    }
    return {
      success: true,
      alreadyInitialized: true,
      indexPath: "project/design-system.json",
      tokensPath: "project/tokens.json",
      readmePath: "project/README.md",
      message:
        "设计系统索引已存在且格式正确，未覆盖。请继续把 Tokens 写入 project/tokens.json（列表格式）、品牌说明写入 project/README.md，完成后调用 design_system_check。",
    };
  }

  const now = new Date().toISOString();
  await fs.writeFile(
    indexPath,
    JSON.stringify(buildIndex(title, namespace, now), null, 2) + "\n",
    "utf-8"
  );
  if (!(await pathExists(tokensPath))) {
    await fs.writeFile(
      tokensPath,
      JSON.stringify(buildTokens(title), null, 2) + "\n",
      "utf-8"
    );
  }
  if (!(await pathExists(readmePath))) {
    await fs.writeFile(
      readmePath,
      `# ${title}\n\n> 品牌手册待补全：品牌定位、色彩、字体、间距、圆角与使用规范。\n`,
      "utf-8"
    );
  }

  return {
    success: true,
    indexPath: "project/design-system.json",
    tokensPath: "project/tokens.json",
    readmePath: "project/README.md",
    message:
      "已创建合法的 Design System 索引与 Tokens 骨架。请用 write_file 更新 project/tokens.json（列表格式）与 project/README.md，完成后调用 design_system_check，最后 design_system_serve。",
  };
}

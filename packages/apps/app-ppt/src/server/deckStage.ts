import fs from "node:fs/promises";
import path from "node:path";
import { assertSafePath } from "@ginkgolab/sandbox";
import { deckSlug, validateSlideSpec, type SlideSpec } from "../pptSpec";
import {
  nextActionFor,
  type DeckStageName,
  type WorkflowPermission,
} from "./deckWorkflow";
import { buildLayoutsPreviewDsl } from "./previewDsl";

/**
 * 演示工作流状态投影：从沙箱事实（spec 内容 + 产物文件 freshness）推导当前阶段。
 *
 * 状态活在磁盘上而非对话里——上下文压缩、会话分叉、隔天续聊都不会丢失进度，
 * 任何时刻重查都是事实。纯推导，无副作用：deck_status 工具与 compile_deck
 * 结果共用同一判定，prompt 速查表与 nextAction 同出阶段机（deckWorkflow.ts）。
 */

export interface DeckStage {
  stage: DeckStageName;
  /** 检查的 spec 路径（沙箱相对路径） */
  specPath: string;
  specExists: boolean;
  valid: boolean;
  hasLayouts: boolean;
  layoutsCount: number;
  pagesCount: number;
  templatePages: number;
  missingNotes: number;
  artifacts: { html: boolean; pptx: boolean; preview: boolean; fresh: boolean };
  /** 非阻断提示（不阻碍推进，供模型自修） */
  issues: string[];
  nextAction: string;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function mtimeMs(p: string): Promise<number | null> {
  try {
    return (await fs.stat(p)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * 推导工作流阶段。
 * 阶段判定只用机械事实：
 * - spec 缺失 → empty；解析/校验失败 → invalid
 * - 无 layouts → drafting（快捷布局单稿也算草稿）
 * - layouts 就绪且 pages ≤ layouts（占位稿形态）→ preview_ready
 * - 内容页已开始填充（pages > layouts）但产物缺失/过期 → filling
 * - 填充完成（产物新鲜 + 每页 notes 齐备）→ deliverable
 * fresh 判定：pptx mtime 晚于 spec mtime（改完必编译的机械化）。
 */
export async function inspectDeckStage(
  sandboxDir: string,
  specPath: string,
  permission: WorkflowPermission
): Promise<DeckStage> {
  const issues: string[] = [];
  const safeSpecPath = assertSafePath(sandboxDir, specPath);

  const stage = (name: DeckStageName, extra: Partial<DeckStage> = {}): DeckStage => ({
    stage: name,
    specPath,
    specExists: false,
    valid: false,
    hasLayouts: false,
    layoutsCount: 0,
    pagesCount: 0,
    templatePages: 0,
    missingNotes: 0,
    artifacts: { html: false, pptx: false, preview: false, fresh: false },
    issues,
    nextAction: nextActionFor(name, permission),
    ...extra,
  });

  const raw = await fs.readFile(safeSpecPath, "utf-8").catch(() => null);
  if (raw === null) {
    issues.push(`spec 尚未创建：${specPath}`);
    return stage("empty");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    issues.push("spec 不是合法 JSON");
    return stage("invalid");
  }
  const verdict = validateSlideSpec(parsed);
  if (!verdict.ok) {
    issues.push(...verdict.errors.slice(0, 8));
    if (verdict.errors.length > 8) issues.push(`…共 ${verdict.errors.length} 项校验错误`);
    return stage("invalid");
  }
  const spec = verdict.spec as SlideSpec;

  const layoutsCount = spec.layouts?.length ?? 0;
  const pages = spec.pages;
  const templatePages = pages.filter((p) => p.layout === "template").length;
  const missingNotes = pages.filter((p) => !p.notes?.trim()).length;

  const deckId = deckSlug(spec.deckId || spec.meta.title);
  const htmlRel = path.join("decks", `${deckId}.html`);
  const pptxRel = path.join("decks", `${deckId}.pptx`);
  const previewRel = path.join("decks", `${deckId}-layouts-preview.html`);

  const [htmlExists, pptxExists, previewExists, pptxMtime, specMtime] = await Promise.all([
    exists(path.join(sandboxDir, htmlRel)),
    exists(path.join(sandboxDir, pptxRel)),
    exists(path.join(sandboxDir, previewRel)),
    mtimeMs(path.join(sandboxDir, pptxRel)),
    mtimeMs(safeSpecPath),
  ]);
  const fresh = htmlExists && pptxExists && pptxMtime !== null && specMtime !== null && pptxMtime >= specMtime;

  const base = {
    specExists: true,
    valid: true,
    hasLayouts: layoutsCount > 0,
    layoutsCount,
    pagesCount: pages.length,
    templatePages,
    missingNotes,
    artifacts: { html: htmlExists, pptx: pptxExists, preview: previewExists, fresh },
  };

  if (layoutsCount === 0) {
    // 简单 deck（无 layouts）：产物齐全且新鲜即交付——drafting 只代表还在写
    if (!htmlExists || !pptxExists || !fresh) {
      issues.push("spec 尚未声明 layouts 版式库（多页 deck ≥8 页建议先设计版式库经用户确认）");
      return stage("drafting", base);
    }
    return stage("deliverable", base);
  }

  // 版式占位稿（页数 ≤ 版式数且全为 template 页）：预览待确认。
  // 判定只用机械事实——占位稿与「等量全模板成品稿」在磁盘上不可区分，
  // 后者由 nextAction 指引模型自行判断（模型知道自己是否已填充完毕）。
  // fresh 的占位稿编译仍归 preview_ready：占位产物的新鲜不代表可交付。
  const allTemplate = pages.every((p) => p.layout === "template");
  if (pages.length <= layoutsCount && allTemplate) {
    if (!previewExists) issues.push("版式预览页尚未生成（编译时会自动产出 layouts-preview 与 previewDsl）");
    return stage("preview_ready", base);
  }

  // 内容已开始填充（出现非模板页，或模板页数超过版式数）：交付门槛 = 产物齐全且新鲜
  // （编译校验强制 notes，故 fresh 即 notes 完备，无需重复检查）
  if (!fresh) {
    issues.push("内容页填充中：产物待交付前一次性编译（当前缺失或早于 spec，交付/导出前必须重跑编译）");
    return stage("filling", base);
  }
  return stage("deliverable", base);
}

/**
 * 编辑期校验 + 版式预览刷新（编译策略分层）：
 * spec 结构校验（确定性、零产物成本）+ 有 layouts 时附刷新的 previewDsl——
 * 填充过程中的每批编辑走本函数自修，compile_deck 只在交付时一次性执行。
 */
export async function validateDeckInSandbox(
  sandboxDir: string,
  specPath: string
): Promise<
  | { ok: true; warnings: string[]; previewDsl?: string; note?: string; message: string }
  | { ok: false; errors: string[]; warnings: string[]; errorCount: number }
> {
  const raw = await fs.readFile(assertSafePath(sandboxDir, specPath), "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("spec 不是合法 JSON");
  }
  const verdict = validateSlideSpec(parsed);
  if (!verdict.ok) {
    return { ok: false, errors: verdict.errors, warnings: [], errorCount: verdict.errors.length };
  }
  const spec = verdict.spec as SlideSpec;
  const previewDsl = spec.layouts?.length ? buildLayoutsPreviewDsl(spec) : undefined;
  return {
    ok: true,
    warnings: verdict.warnings ?? [],
    ...(previewDsl
      ? { previewDsl, note: "版式预览代码已按当前 spec 刷新——粘贴到回复即可与产物同源预览" }
      : {}),
    message: "spec 结构校验通过",
  };
}

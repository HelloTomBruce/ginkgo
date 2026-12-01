import path from "node:path";
import fs from "node:fs/promises";
import { assertSafePath } from "@ginkgolab/sandbox";
import { DECKS_DIR, deckSlug, validateSlideSpec } from "../pptSpec";
import { renderDeckHtml } from "./deckHtml";
import { specToPptxBuffer } from "./deckPptx";

export { renderDeckHtml } from "./deckHtml";
export { applySlideTransitions, applySlideAnimations } from "./slideMotion";
export { specToPptxBuffer } from "./deckPptx";

// ---------------------------------------------------------------------------
// 沙箱落盘编译（compile_deck 工具体）
// ---------------------------------------------------------------------------

export interface CompileDeckResult {
  success: true;
  deckId: string;
  htmlPath: string;
  pptxPath: string;
  pageCount: number;
  theme: string;
}

/**
 * 编译沙箱内的 spec 并落盘产物三件套。
 * 路径经 assertSafePath 收敛在沙箱内（防路径穿越）；校验失败抛出含错误清单的异常，
 * 由工具层经 toolFailure 收敛为失败结果。
 */
export async function compileDeckInSandbox(
  sandboxDir: string,
  specRelPath: string
): Promise<CompileDeckResult> {
  const safeSpecPath = assertSafePath(sandboxDir, specRelPath);
  const raw = await fs.readFile(safeSpecPath, "utf-8");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`spec 不是合法 JSON：${specRelPath}`);
  }
  const verdict = validateSlideSpec(parsed);
  if (!verdict.ok) {
    throw new Error(`slide-spec 校验失败（${verdict.errors.length} 项）：${verdict.errors.join("；")}`);
  }
  const spec = verdict.spec;

  const deckId = deckSlug(spec.deckId || spec.meta.title);
  const htmlRel = `${DECKS_DIR}/${deckId}.html`;
  const pptxRel = `${DECKS_DIR}/${deckId}.pptx`;

  await fs.mkdir(path.join(sandboxDir, DECKS_DIR), { recursive: true });
  await fs.writeFile(assertSafePath(sandboxDir, htmlRel), renderDeckHtml(spec), "utf-8");
  const pptxBuffer = await specToPptxBuffer(spec);
  await fs.writeFile(assertSafePath(sandboxDir, pptxRel), pptxBuffer);

  return {
    success: true,
    deckId,
    htmlPath: htmlRel,
    pptxPath: pptxRel,
    pageCount: spec.pages.length,
    theme: spec.theme ?? "auto",
  };
}

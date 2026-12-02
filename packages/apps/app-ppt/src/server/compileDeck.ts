import path from "node:path";
import fs from "node:fs/promises";
import { assertSafePath } from "@ginkgolab/sandbox";
import sharp from "sharp";
import {
  DECKS_DIR,
  deckSlug,
  validateSlideSpec,
  expandTemplates,
  type SlideSpec,
} from "../pptSpec";
import { renderDeckHtml, type DeckAssetMap } from "./deckHtml";
import { specToPptxBuffer } from "./deckPptx";

export { renderDeckHtml } from "./deckHtml";
export { applySlideTransitions, applySlideAnimations } from "./slideMotion";
export { specToPptxBuffer } from "./deckPptx";

/** 图片大小上限（单张 8MB，防自包含 HTML 膨胀失控） */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/**
 * 收集 spec 声明的全部配图 → { src → dataURI } 资产表。
 * 路径经 assertSafePath 收敛在沙箱内；缺失/超限/非法格式抛出带提示的错误，
 * 由工具层收敛给 agent 自修（先补图再重编译）。
 */
export async function resolveImageAssets(
  spec: SlideSpec,
  sandboxDir: string
): Promise<DeckAssetMap> {
  // 角色收集：背景（16:9 cover 裁剪）与内容图（降采样压缩）分开处理；
  // 同 src 双角色时按背景处理（铺满整页的裁剪版对内容窗格同样可用）
  const bgSrcs = new Set<string>();
  const contentSrcs = new Set<string>();
  for (const page of spec.pages) {
    if (page.background?.src) bgSrcs.add(page.background.src);
    if (page.image?.src) contentSrcs.add(page.image.src);
  }
  const allSrcs = [...new Set([...bgSrcs, ...contentSrcs])];

  const assets: DeckAssetMap = {};
  for (const src of allSrcs) {
    if (assets[src]) continue;
    const safePath = assertSafePath(sandboxDir, src);
    const ext = path.extname(src).toLowerCase();
    const mime = IMAGE_MIME[ext];
    if (!mime) {
      throw new Error(`配图格式不支持：${src}（仅 png/jpg/jpeg/webp）`);
    }
    let stat;
    try {
      stat = await fs.stat(safePath);
    } catch {
      throw new Error(
        `配图不存在：${src}。请先用 generate_image 或 run_command 生成到沙箱该路径后重试`
      );
    }
    if (stat.size > MAX_IMAGE_BYTES) {
      throw new Error(
        `配图过大：${src}（${Math.round(stat.size / 1024 / 1024)}MB > 上限 8MB），请压缩后重试`
      );
    }
    const buf = await fs.readFile(safePath);

    if (bgSrcs.has(src)) {
      // 背景图：预裁剪为 16:9（1280×720）cover——铺满页面、宽高永远正确、体积可控；
      // 无透明通道的 PNG 转 JPEG q82（背景图不需要 alpha，体积大幅缩减）
      const meta = await sharp(buf).metadata();
      const out = await sharp(buf)
        .resize(1280, 720, { fit: "cover" })
        .toFormat(meta.hasAlpha ? "png" : "jpeg", { quality: 82 })
        .toBuffer();
      assets[src] = `data:${meta.hasAlpha ? "image/png" : "image/jpeg"};base64,${out.toString("base64")}`;
    } else {
      // 内容图：超宽降采样（≤2000px，2× 于版面绰绰有余）+ 有损格式 q82
      const meta = await sharp(buf).metadata();
      let out = buf;
      if ((meta.width ?? 0) > 2000 || (meta.height ?? 0) > 2000) {
        out = await sharp(buf)
          .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
          .toBuffer();
      }
      if (ext === ".jpg" || ext === ".jpeg") {
        out = await sharp(out).jpeg({ quality: 82 }).toBuffer();
      } else if (ext === ".webp") {
        out = await sharp(out).webp({ quality: 82 }).toBuffer();
      }
      assets[src] = `data:${mime};base64,${out.toString("base64")}`;
    }
  }
  return assets;
}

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
  /** 版式库预览页（deck.layouts 存在时生成；每版式一页缩略，工作台可打开） */
  layoutsPreviewPath?: string;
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
  // 版式页展开：template + params → compose 元素（渲染管线只消费展开态）
  const spec = expandTemplates(verdict.spec);

  const deckId = deckSlug(spec.deckId || spec.meta.title);
  const htmlRel = `${DECKS_DIR}/${deckId}.html`;
  const pptxRel = `${DECKS_DIR}/${deckId}.pptx`;

  await fs.mkdir(path.join(sandboxDir, DECKS_DIR), { recursive: true });

  // 版式库预览（机械兜底）：layouts 存在时自动生成每版式一页的预览 HTML，
  // 不依赖模型在对话中正确输出 ginkgo 围栏——预览通道确定可用
  let layoutsPreviewPath: string | undefined;
  if (spec.layouts?.length) {
    const previewSpec: SlideSpec = {
      ...spec,
      deckId: `${deckId}-layouts`,
      pages: spec.layouts.map((t) => ({
        layout: "compose" as const,
        title: t.name,
        notes: `版式「${t.name}」（${t.id}）预览`,
        compose: t.compose,
      })),
    };
    const previewRel = `${DECKS_DIR}/${deckId}-layouts-preview.html`;
    await fs.writeFile(
      assertSafePath(sandboxDir, previewRel),
      renderDeckHtml(previewSpec, await resolveImageAssets(previewSpec, sandboxDir)),
      "utf-8"
    );
    layoutsPreviewPath = previewRel;
  }
  // 配图解析：沙箱图片 → dataURI 资产表（缺失/超限/穿越在 resolveImageAssets 抛错）
  const assets = await resolveImageAssets(spec, sandboxDir);
  await fs.writeFile(
    assertSafePath(sandboxDir, htmlRel),
    renderDeckHtml(spec, assets),
    "utf-8"
  );
  const pptxBuffer = await specToPptxBuffer(spec, { sandboxDir, assets });
  await fs.writeFile(assertSafePath(sandboxDir, pptxRel), pptxBuffer);

  return {
    success: true,
    deckId,
    htmlPath: htmlRel,
    pptxPath: pptxRel,
    pageCount: spec.pages.length,
    theme: spec.theme ?? "auto",
    ...(layoutsPreviewPath ? { layoutsPreviewPath } : {}),
  };
}

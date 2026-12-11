import path from "node:path";
import { loadSharp } from "./sharpRuntime";
import fs from "node:fs/promises";
import { assertSafePath } from "@ginkgolab/sandbox";
import { exportSvgDocument } from "@ginkgolab/diagram";
import {
  DECKS_DIR,
  deckSlug,
  validateSlideSpec,
  expandTemplates,
  type SlideSpec,
} from "../pptSpec";
import { renderDeckHtml, type DeckAssetMap, type DeckDiagramMap } from "./deckHtml";
import { specToPptxBuffer } from "./deckPptx";
import { buildLayoutsPreviewDsl } from "./previewDsl";
import { inspectDeckStage } from "./deckStage";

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
  sandboxDir: string,
  opts?: { tolerateMissing?: boolean }
): Promise<DeckAssetMap> {
  // 角色收集：背景（16:9 cover 裁剪）与内容图（降采样压缩）分开处理；
  // 同 src 双角色时按背景处理（铺满整页的裁剪版对内容窗格同样可用）
  const bgSrcs = new Set<string>();
  const contentSrcs = new Set<string>();
  for (const page of spec.pages) {
    if (page.background?.src) bgSrcs.add(page.background.src);
    if (page.image?.src) contentSrcs.add(page.image.src);
    // compose 构图层的图片元素（含 layouts 模板展开后的 image 槽位）同属内容图
    for (const el of page.compose ?? []) {
      if (el.type === "image" && el.src) contentSrcs.add(el.src);
    }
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
      // 版式预览等容忍场景：占位图未生成时跳过（渲染层以占位框兜底），不阻断编译
      if (opts?.tolerateMissing) continue;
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
    // 每个调用点只加载一次（模块缓存让 import 廉价，但双重 await 是热路径里最贵的读法）
    const sharp = await loadSharp();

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
// diagram 页资产解析（@ginkgolab/diagram 能力产出 → 双端渲染素材）
// 类型 DeckDiagramAsset / DeckDiagramMap 定义在 deckHtml（与 DeckAssetMap 同居），
// 此处只做解析。
// ---------------------------------------------------------------------------

/** PPTX 嵌图光栅化密度：96 DPI 基准 × 3（librsvg；与 diagram_export 的 scale 语义一致） */
const DIAGRAM_RASTER_DENSITY = 96 * 3;

/**
 * 收集 spec 声明的全部 diagram 页源文件（自包含 .html）→ 双端渲染素材表。
 * exportSvgDocument 提取首个 <svg> 并把 CSS 展平为内联属性（librsvg 不支持
 * SVG 内 CSS；活动内容经 Stored-XSS 防线剥离）；亮暗主题页级 preferDark 优先，
 * 缺省跟随 deck theme。
 * 编译是唯一渲染入口：缺失/非法文件在此抛出带自修指引的错误（不静默跳过、
 * 不产出半成品交付物）；渲染层的占位分支仅作防御兜底（diagrams 表直构场景）。
 * CSS 展平降级警告不阻断编译，聚合后写服务端日志留痕（排查产物与预览不一致）。
 */
export async function resolveDiagramAssets(
  spec: SlideSpec,
  sandboxDir: string
): Promise<DeckDiagramMap> {
  // src → preferDark（同 src 多页引用时后声明覆盖前者，属极端形态）
  const preferDarkBySrc = new Map<string, boolean>();
  for (const page of spec.pages) {
    if (page.diagram?.src) {
      preferDarkBySrc.set(
        page.diagram.src,
        page.diagram.preferDark ?? spec.theme === "dark"
      );
    }
  }

  const diagrams: DeckDiagramMap = {};
  const flattenWarnings: string[] = [];
  for (const [src, preferDark] of preferDarkBySrc) {
    const safePath = assertSafePath(sandboxDir, src);
    let html: string;
    try {
      html = await fs.readFile(safePath, "utf-8");
    } catch {
      throw new Error(
        `示意图源文件不存在：${src}。请先用 diagram_get_spec 拉取图型规范、write_file 写到沙箱该路径，diagram_check 校验通过（ok:true）后再编译`
      );
    }
    const warnings: string[] = [];
    let svg: string;
    try {
      svg = exportSvgDocument(html, path.basename(src), {
        flattenCss: true,
        preferDark,
        warnings,
      });
    } catch (err) {
      throw new Error(
        `示意图解析失败：${src}（${err instanceof Error ? err.message : String(err)}）。` +
          `请调用 diagram_check 检查该文件（要求 ok:true），确认内含 <svg> 后重试`
      );
    }
    if (warnings.length > 0) {
      flattenWarnings.push(`[${src}] ${warnings.join("；")}`);
    }
    const sharp = await loadSharp();
    const png = await sharp(Buffer.from(svg, "utf8"), {
      density: DIAGRAM_RASTER_DENSITY,
    })
      .png()
      .toBuffer();
    diagrams[src] = {
      svg,
      pngDataUri: `data:image/png;base64,${png.toString("base64")}`,
    };
  }
  if (flattenWarnings.length > 0) {
    // 展平降级留痕（不支持的 CSS 块被丢弃等）：不阻断编译，但服务端日志可查——
    // 排查「编译产物与 diagram_check 预览不一致」时的第一现场
    console.warn(`[app-ppt] diagram SVG 展平降级：${flattenWarnings.join(" | ")}`);
  }
  return diagrams;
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
  /**
   * 版式对话内预览 DSL（deck.layouts 存在时机械生成；含 ginkgo 围栏）。
   * 模型只许原样粘贴到回复——token 取编译生效值，预览 = 产物结构保障。
   */
  previewDsl?: string;
  /** 编译后的工作流阶段投影（stage/nextAction 等）——下一步由确定性推导，不靠模型记忆 */
  workflow: import("./deckStage").DeckStage;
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
  let previewDsl: string | undefined;
  if (spec.layouts?.length) {
    // 对话内预览 DSL 同源生成（token 取编译生效值）——模型只许原样粘贴
    previewDsl = buildLayoutsPreviewDsl(spec);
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
      // 版式模板的 image 槽位在预览期常无实图——容忍缺失，渲染层以占位框呈现
      renderDeckHtml(previewSpec, await resolveImageAssets(previewSpec, sandboxDir, { tolerateMissing: true })),
      "utf-8"
    );
    layoutsPreviewPath = previewRel;
  }
  // 配图解析：沙箱图片 → dataURI 资产表（缺失/超限/穿越在 resolveImageAssets 抛错）
  const assets = await resolveImageAssets(spec, sandboxDir);
  // diagram 页解析：自包含 .html → 展平 SVG（HTML 内联）+ 光栅化 PNG（PPTX 嵌图）
  const diagrams = await resolveDiagramAssets(spec, sandboxDir);
  await fs.writeFile(
    assertSafePath(sandboxDir, htmlRel),
    renderDeckHtml(spec, assets, diagrams),
    "utf-8"
  );
  const pptxBuffer = await specToPptxBuffer(spec, { sandboxDir, assets, diagrams });
  await fs.writeFile(assertSafePath(sandboxDir, pptxRel), pptxBuffer);

  return {
    success: true,
    deckId,
    htmlPath: htmlRel,
    pptxPath: pptxRel,
    pageCount: spec.pages.length,
    theme: spec.theme ?? "auto",
    ...(layoutsPreviewPath ? { layoutsPreviewPath } : {}),
    ...(previewDsl ? { previewDsl } : {}),
    workflow: await inspectDeckStage(sandboxDir, specRelPath, "full"),
  };
}

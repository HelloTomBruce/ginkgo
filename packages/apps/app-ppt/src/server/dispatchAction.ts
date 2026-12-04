import path from "node:path";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import { toolFailure, type AppActionContext } from "@ginkgolab/app-sdk";
import { assertSafePath } from "@ginkgolab/sandbox";
import { STYLE_PROFILES, type DeckPalette } from "./deckStyles";
import { DECKS_DIR } from "../pptSpec";

/**
 * 演示工坊自治动作分发（承接宿主统一网关 POST /api/apps/ppt/action）。
 *
 * 工作台的文件内容读取走宿主通用 `/api/workspace` 只读端点（与 app-general
 * 同款投影通道）；本网关承载应用特有的聚合语义：
 * - deck_status：三件套分组与「spec 已修改未编译」标记；
 * - style_list：风格档只读投影（单一事实来源 = deckStyles.STYLE_PROFILES，
 *   零文件读取，供风格库视图与选型参考；风格维护为后续演进）。
 */

export interface DeckArtifactFile {
  path: string;
  updatedAt: number;
}

export interface DeckStatusItem {
  deckId: string;
  spec: DeckArtifactFile | null;
  html: DeckArtifactFile | null;
  pptx: DeckArtifactFile | null;
  /** 版式库预览 HTML（decks/<deckId>-layouts-preview.html，仅作过渡预览，不单列条目） */
  preview?: DeckArtifactFile | null;
  /** spec 比 html/pptx 新，或缺失 html/pptx → 需要重编译（与 deckStage.fresh 对齐） */
  needsCompile: boolean;
}

export interface DeckStatusPayload {
  decksDir: string;
  decks: DeckStatusItem[];
  total: number;
}

/** 投影给客户端的色板子集（渲染迷你预览用） */
export interface StyleColorSet {
  bg: string;
  card: string;
  fg: string;
  subtle: string;
  brand: string;
  brandSoft: string;
  gold: string;
  border: string;
  muted: string;
}

function toColorSet(p: DeckPalette): StyleColorSet {
  return {
    bg: p.bg,
    card: p.card,
    fg: p.fg,
    subtle: p.subtle,
    brand: p.brand,
    brandSoft: p.brandSoft,
    gold: p.gold,
    border: p.border,
    muted: p.muted,
  };
}

const LAYOUTS_PREVIEW_SUFFIX = "-layouts-preview.html";

function deckArtifactOf(
  relDir: string,
  file: string,
  mtimeMs: number
): { kind: "spec" | "html" | "pptx" | "preview"; deckId: string; artifact: DeckArtifactFile } | null {
  if (file.endsWith(LAYOUTS_PREVIEW_SUFFIX)) {
    const deckId = file.slice(0, -LAYOUTS_PREVIEW_SUFFIX.length);
    if (!deckId) return null;
    return {
      kind: "preview",
      deckId,
      artifact: { path: `${relDir}/${file}`, updatedAt: mtimeMs },
    };
  }
  if (file.endsWith(".spec.json")) {
    const deckId = file.slice(0, -".spec.json".length);
    return deckId
      ? { kind: "spec", deckId, artifact: { path: `${relDir}/${file}`, updatedAt: mtimeMs } }
      : null;
  }
  if (file.endsWith(".html")) {
    const deckId = file.slice(0, -".html".length);
    return deckId
      ? { kind: "html", deckId, artifact: { path: `${relDir}/${file}`, updatedAt: mtimeMs } }
      : null;
  }
  if (file.endsWith(".pptx")) {
    const deckId = file.slice(0, -".pptx".length);
    return deckId
      ? { kind: "pptx", deckId, artifact: { path: `${relDir}/${file}`, updatedAt: mtimeMs } }
      : null;
  }
  return null;
}

async function readDeckStatus(workspaceDir: string, relDir = DECKS_DIR): Promise<DeckStatusPayload> {
  const normalizedDir = relDir.replace(/\/+$/, "") || DECKS_DIR;
  const decksDirAbs = assertSafePath(workspaceDir, normalizedDir);
  let entries: Dirent[] = [];
  try {
    entries = await fs.readdir(decksDirAbs, { withFileTypes: true });
  } catch {
    // 目录不存在 = 尚无产物（空态），非错误
    return { decksDir: normalizedDir, decks: [], total: 0 };
  }

  const byDeck = new Map<
    string,
    Record<"spec" | "html" | "pptx" | "preview", DeckArtifactFile | null>
  >();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const stat = await fs.stat(path.join(decksDirAbs, entry.name));
    const mapped = deckArtifactOf(normalizedDir, entry.name, stat.mtimeMs);
    if (!mapped) continue;
    const bucket = byDeck.get(mapped.deckId) ?? {
      spec: null,
      html: null,
      pptx: null,
      preview: null,
    };
    bucket[mapped.kind] = mapped.artifact;
    byDeck.set(mapped.deckId, bucket);
  }

  const decks: DeckStatusItem[] = [...byDeck.entries()]
    .map(([deckId, parts]) => ({
      deckId,
      spec: parts.spec,
      html: parts.html,
      pptx: parts.pptx,
      ...(parts.preview ? { preview: parts.preview } : {}),
      // 与 deckStage.ts fresh 判定对齐：spec 存在且（缺失 html/pptx 或任一产物早于 spec）
      needsCompile: Boolean(
        parts.spec &&
          (!parts.html ||
            !parts.pptx ||
            parts.spec.updatedAt > parts.html.updatedAt ||
            parts.spec.updatedAt > parts.pptx.updatedAt)
      ),
    }))
    .sort((a, b) => {
      const ta = a.spec?.updatedAt ?? a.html?.updatedAt ?? a.preview?.updatedAt ?? 0;
      const tb = b.spec?.updatedAt ?? b.html?.updatedAt ?? b.preview?.updatedAt ?? 0;
      return tb - ta;
    });

  return { decksDir: normalizedDir, decks, total: decks.length };
}

/**
 * 演示工坊动作分发。路径边界由宿主网关归一化 + 本地 assertSafePath 双保险；
 * 未知动作抛错（宿主按未实现语义回包），可预期失败经 toolFailure 收敛。
 */
export async function dispatchPptAction(
  action: string,
  payload: Record<string, unknown>,
  ctx: AppActionContext
): Promise<unknown> {
  if (action === "style_list") {
    // 静态注册表投影，无文件读取、无失败面——直接返回
    const styles = Object.values(STYLE_PROFILES).map((p) => ({
      key: p.key,
      label: p.label,
      forceDark: Boolean(p.forceDark),
      /** 页眉装饰缺省样式 */
      decor: p.pptx.decor,
      palettes: {
        light: toColorSet(p.light),
        dark: toColorSet(p.dark),
      },
      /** 动效性格（弹窗详情） */
      motion: {
        transition: p.motion.transition,
        pacing: p.motion.pacing,
        overrideLayouts: Object.keys(p.motion.layoutDefaults ?? {}),
      },
      /** 配图气质（弹窗详情） */
      imagery: {
        guidance: p.imagery.guidance,
        colors: p.imagery.colors,
      },
    }));
    return { styles, total: styles.length };
  }

  if (action === "deck_status") {
    try {
      // payload.dir 允许指定任意沙箱内子目录（缺省 DECKS_DIR），校验后实际生效
      const target = typeof payload.dir === "string" && payload.dir ? payload.dir : DECKS_DIR;
      assertSafePath(ctx.workspaceDir, target);
      return await readDeckStatus(ctx.workspaceDir, target);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      return toolFailure("deck_status", err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(`Unknown ppt action: ${action}`);
}

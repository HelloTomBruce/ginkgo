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
  /** spec 比 html 新 → 需要重编译（工作台投影「待重编译」标记） */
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

const DECK_EXTENSIONS = [".spec.json", ".html", ".pptx"] as const;

function deckArtifactOf(
  file: string,
  mtimeMs: number
): { kind: "spec" | "html" | "pptx"; artifact: DeckArtifactFile } | null {
  if (file.endsWith(".spec.json")) {
    return { kind: "spec", artifact: { path: `${DECKS_DIR}/${file}`, updatedAt: mtimeMs } };
  }
  if (file.endsWith(".html")) {
    return { kind: "html", artifact: { path: `${DECKS_DIR}/${file}`, updatedAt: mtimeMs } };
  }
  if (file.endsWith(".pptx")) {
    return { kind: "pptx", artifact: { path: `${DECKS_DIR}/${file}`, updatedAt: mtimeMs } };
  }
  return null;
}

/** deckId 归并：同名基名（x.spec.json / x.html / x.pptx）视为同一 deck */
function deckIdOfBaseName(file: string): string | null {
  for (const ext of DECK_EXTENSIONS) {
    if (file.endsWith(ext)) {
      return file.slice(0, -ext.length) || null;
    }
  }
  return null;
}

async function readDeckStatus(workspaceDir: string): Promise<DeckStatusPayload> {
  const decksDirAbs = path.join(workspaceDir, DECKS_DIR);
  let entries: Dirent[] = [];
  try {
    entries = await fs.readdir(decksDirAbs, { withFileTypes: true });
  } catch {
    // 目录不存在 = 尚无产物（空态），非错误
    return { decksDir: DECKS_DIR, decks: [], total: 0 };
  }

  const byDeck = new Map<string, Record<"spec" | "html" | "pptx", DeckArtifactFile | null>>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const deckId = deckIdOfBaseName(entry.name);
    if (!deckId) continue;
    const mapped = deckArtifactOf(entry.name, (await fs.stat(path.join(decksDirAbs, entry.name))).mtimeMs);
    if (!mapped) continue;
    const bucket = byDeck.get(deckId) ?? { spec: null, html: null, pptx: null };
    bucket[mapped.kind] = mapped.artifact;
    byDeck.set(deckId, bucket);
  }

  const decks: DeckStatusItem[] = [...byDeck.entries()]
    .map(([deckId, parts]) => ({
      deckId,
      spec: parts.spec,
      html: parts.html,
      pptx: parts.pptx,
      // spec 存在且（无 html 或 spec 比 html 新）→ 待重编译
      needsCompile: Boolean(
        parts.spec && (!parts.html || parts.spec.updatedAt > parts.html.updatedAt)
      ),
    }))
    .sort((a, b) => {
      const ta = a.spec?.updatedAt ?? a.html?.updatedAt ?? 0;
      const tb = b.spec?.updatedAt ?? b.html?.updatedAt ?? 0;
      return tb - ta;
    });

  return { decksDir: DECKS_DIR, decks, total: decks.length };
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
      // payload.specPath 允许指定任意子路径读取（保留扩展点），缺省聚合 decks/
      const target = typeof payload.dir === "string" && payload.dir ? payload.dir : DECKS_DIR;
      assertSafePath(ctx.workspaceDir, target);
      return await readDeckStatus(ctx.workspaceDir);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      return toolFailure("deck_status", err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(`Unknown ppt action: ${action}`);
}

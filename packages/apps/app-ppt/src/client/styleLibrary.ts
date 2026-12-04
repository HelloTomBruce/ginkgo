/**
 * 风格库的客户端展示标签与工具映射（纯数据，零 React 依赖）。
 * 数据单一事实来源在同构 `compose/stylePresets.ts`。
 */
import {
  STYLE_PRESETS,
  STYLE_PRESET_CATEGORIES,
  STYLE_PROMPT_PREFIX,
  buildStylePreviewSlide,
  type StyleColorSet,
  type StylePreset,
  type StylePresetCategory,
} from "../compose/stylePresets";

export type { StyleColorSet, StylePreset, StylePresetCategory };
export type StyleItem = StylePreset;
export { STYLE_PRESETS, STYLE_PRESET_CATEGORIES, STYLE_PROMPT_PREFIX, buildStylePreviewSlide };

/** 该风格生效的调色板（恒暗风格恒用暗色板） */
export function activePalette(st: StyleItem, scheme?: "light" | "dark"): StyleColorSet {
  if (st.forceDark) return st.palettes.dark;
  return scheme === "dark" ? st.palettes.dark : st.palettes.light;
}

export const TRANSITION_LABEL: Record<string, string> = {
  fade: "淡入",
  push: "上推",
  wipe: "擦除",
  none: "静态",
};

export const DECOR_LABEL: Record<string, string> = {
  none: "无",
  bar: "通栏线",
  tick: "短标条",
};

export const BASE_STYLE_LABEL: Record<string, string> = {
  classic: "Classic",
  swiss: "Swiss",
  editorial: "Editorial",
  "dark-tech": "Dark-Tech",
};

export const COLOR_KEY_LABEL: Record<keyof StyleColorSet, string> = {
  bg: "底色",
  card: "卡片",
  fg: "正文",
  subtle: "次要",
  brand: "结构色",
  brandSoft: "品牌浅底",
  gold: "点缀色",
  border: "边框",
  muted: "弱底",
};

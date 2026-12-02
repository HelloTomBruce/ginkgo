/**
 * 风格库的客户端投影类型与标签表（纯数据，零 React 依赖）。
 *
 * 数据单一事实来源在服务端 `STYLE_PROFILES`（经 dispatchAction style_list 投影下发）；
 * 本模块只负责**渲染侧归一化**——把可能缺字段的旧版投影补齐为读侧零守卫的形态。
 */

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

/** 服务端投影原始形态（旧版模块可能缺省 motion/imagery——版本混装窗口期） */
export interface StyleItemRaw {
  key: string;
  label: string;
  forceDark: boolean;
  decor: string;
  palettes: { light: StyleColorSet; dark: StyleColorSet };
  motion?: { transition: string; pacing: string; overrideLayouts: string[] };
  imagery?: { guidance: string; colors: Array<{ key: string; hex: string }> };
}

/** 归一化后的渲染形态（motion/imagery 必备，读侧零守卫） */
export interface StyleItem {
  key: string;
  label: string;
  forceDark: boolean;
  decor: string;
  palettes: { light: StyleColorSet; dark: StyleColorSet };
  motion: { transition: string; pacing: string; overrideLayouts: string[] };
  imagery: { guidance: string; colors: Array<{ key: string; hex: string }> };
}

/** 补齐旧服务端投影缺失的 motion/imagery（向后兼容，避免读 undefined 崩溃） */
export function normalizeStyle(st: StyleItemRaw): StyleItem {
  return {
    ...st,
    motion: st.motion ?? { transition: "fade", pacing: "", overrideLayouts: [] },
    imagery: st.imagery ?? { guidance: "", colors: [] },
  };
}

/** 该风格生效的调色板（恒暗风格恒用暗色板） */
export function activePalette(st: StyleItem): StyleColorSet {
  return st.forceDark ? st.palettes.dark : st.palettes.light;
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

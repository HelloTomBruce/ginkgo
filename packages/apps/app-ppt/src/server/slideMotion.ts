import JSZip from "jszip";
import { STYLE_PROFILES, type StyleMotion } from "./deckStyles";
import type {
  SlideAnimation,
  SlideAnimationEffect,
  SlidePage,
  SlideSpec,
  SlideTransitionKind,
} from "../pptSpec";

/**
 * 幻灯片动效后处理（确定性 OOXML 注入；pptxgenjs 无动效 API）：
 * - applySlideTransitions：切页动效（<p:transition>）；
 * - applySlideAnimations：元素级入场动画（<p:timing> 树，
 *   声明式 animations 模式参照 PPT Master 的原生预设注册表，MIT）。
 */
/** spec.transition → OOXML `<p:transition>` 子元素（WPS / PowerPoint 标准切页动效） */
const PPTX_TRANSITION_XML: Record<Exclude<SlideTransitionKind, "none">, string> = {
  fade: '<p:fade/>',
  push: '<p:push dir="u"/>',
  wipe: '<p:wipe dir="l"/>',
};

/**
 * 为 pptx 每页幻灯片注入切页动效。
 *
 * 为什么存在：pptxgenjs 不支持动效（无 transition/timing API），生成的
 * slide XML 里没有 `<p:transition>` 节点，WPS/PowerPoint 打开即静态翻页。
 * 本函数做确定性后处理——解包 zip → 每页注入 → 重打包。
 *
 * 注入位置遵循 OOXML schema 的 p:sld 子元素顺序：cSld → clrMapOvr → transition。
 * 注入式仅改 slide XML 文本，不触碰其余部件（缩略图/关联关系保持不变）。
 */
export async function applySlideTransitions(
  pptxBuffer: Buffer,
  transitions: SlideTransitionKind | SlideTransitionKind[]
): Promise<Buffer> {
  // 归一化为按页数组（页级 transition 覆盖 deck 级）
  const list = Array.isArray(transitions) ? transitions : [transitions];

  const zip = await JSZip.loadAsync(pptxBuffer);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/)![1]);
      const nb = Number(b.match(/slide(\d+)/)![1]);
      return na - nb;
    });
  for (let i = 0; i < slideFiles.length; i++) {
    const name = slideFiles[i];
    const transition = list[Math.min(i, list.length - 1)] ?? "none";
    if (transition === "none") continue;
    const transitionXml = `<p:transition spd="med">${PPTX_TRANSITION_XML[transition]}</p:transition>`;
    const xml = await zip.file(name)!.async("string");
    if (xml.includes("<p:transition")) continue; // 幂等：已注入不重复
    // 在 </p:sld> 前插入（clrMapOvr 之后，符合 schema 顺序）
    zip.file(name, xml.replace("</p:sld>", `${transitionXml}</p:sld>`));
  }
  return (await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  })) as Buffer;
}


// ---------------------------------------------------------------------------
// 元素级入场动画（<p:timing> 树；动效预设模式参照 PPT Master 的 OOXML 注册表）
// ---------------------------------------------------------------------------

/** 各布局形状的语义位添加顺序（与 addPptxSlide 的 addText/addChart 调用顺序一致） */
function semanticShapeNames(page: SlidePage): string[] {
  switch (page.layout) {
    case "title":
      return ["title", ...(page.subtitle ? ["subtitle"] : [])];
    case "section":
      return ["kicker", "title", ...(page.subtitle ? ["subtitle"] : [])];
    case "compose":
      return [];
    case "template":
      // template 页经 expandTemplates 展开为 compose 元素——此处不参与动效编排
      return [];
    case "image":
      return ["title", "image", ...(page.image?.caption ? ["caption"] : [])];
    case "bullets":
      return ["title", "content"];
    case "two-col":
      return ["title", "columnLeft", "columnRight"];
    case "quote":
      return ["quote", ...(page.attribution ? ["attribution"] : [])];
    case "big-number":
      return ["number", ...(page.caption ? ["caption"] : [])];
    case "stat-grid":
      return ["title", ...(page.title ? [] : []), "stats"].filter(Boolean);
    case "chart":
      return ["title", "chart", ...(page.chart?.caption ? ["caption"] : [])];
    case "diagram":
      return ["title", "diagram", ...(page.diagram?.caption ? ["caption"] : [])];
    case "closing":
      return ["title", ...(page.subtitle ? ["subtitle"] : []), ...(page.cta?.length ? ["cta"] : [])];
  }
}

/** 入场效果 → OOXML preset 参数（presetID/subtype 源自 PowerPoint 原生预设注册表） */
interface EffectPreset {
  presetId: number;
  subtype: number;
  /** animEffect filter（null = 无滤镜，如 appear/fly 用 p:anim 行为树） */
  filter: string | null;
  defaultDurationMs: number;
  /** fly 类的出发位置公式（ppt_x/ppt_y 起点偏移） */
  flyFromX?: string;
  flyFromY?: string;
}

const EFFECT_PRESETS: Record<SlideAnimationEffect, EffectPreset> = {
  appear: { presetId: 1, subtype: 0, filter: null, defaultDurationMs: 1 },
  fade: { presetId: 10, subtype: 0, filter: "fade", defaultDurationMs: 500 },
  wipeDown: { presetId: 22, subtype: 4, filter: "wipe(down)", defaultDurationMs: 500 },
  wipeUp: { presetId: 22, subtype: 1, filter: "wipe(up)", defaultDurationMs: 500 },
  wipeLeft: { presetId: 22, subtype: 8, filter: "wipe(left)", defaultDurationMs: 500 },
  wipeRight: { presetId: 22, subtype: 2, filter: "wipe(right)", defaultDurationMs: 500 },
  flyDown: {
    presetId: 2, subtype: 4, filter: null, defaultDurationMs: 500, flyFromY: "1+#ppt_h/2",
  },
  flyUp: {
    presetId: 2, subtype: 1, filter: null, defaultDurationMs: 500, flyFromY: "0-#ppt_h/2",
  },
  flyLeft: {
    presetId: 2, subtype: 8, filter: null, defaultDurationMs: 500, flyFromX: "0-#ppt_w/2",
  },
  flyRight: {
    presetId: 2, subtype: 2, filter: null, defaultDurationMs: 500, flyFromX: "1+#ppt_w/2",
  },
};

/** 提取 slide XML 中形状的 spid 列表（按文档顺序；跳过首个 spTree 画布组） */
function extractShapeSpids(slideXml: string): string[] {
  const all = [...slideXml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
  return all.slice(1); // 首个是 spTree 的画布组节点
}

/**
 * 布局感知的缺省入场编排（页未声明 animations 时使用——每页因布局而异）。
 * 风格档对当前布局声明了覆盖编排（styleMotion.layoutDefaults）时优先；
 * 未覆盖的布局回落 classic 基线编排（动效基线档）。
 */
function defaultAnimationsFor(
  page: SlidePage,
  styleMotion?: StyleMotion
): SlideAnimation[] {
  const override = styleMotion?.layoutDefaults?.[page.layout];
  if (override && override.length > 0) return override;
  switch (page.layout) {
    case "title":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious", durationMs: 420 },
        { target: "subtitle", effect: "fade", trigger: "afterPrevious", delayMs: 160, durationMs: 420 },
      ];
    case "section":
      return [
        { target: "kicker", effect: "fade", trigger: "afterPrevious" },
        { target: "title", effect: "flyUp", trigger: "afterPrevious", delayMs: 120 },
        { target: "subtitle", effect: "fade", trigger: "withPrevious", delayMs: 220 },
      ];
    case "compose":
      // compose 页无固定语义位——不做元素级缺省编排（可用 page.animations 显式编排或整页淡入）
      return [];
    case "template":
      return [];
    case "image":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "image", effect: "wipeRight", trigger: "afterPrevious", delayMs: 140 },
        { target: "caption", effect: "appear", trigger: "afterPrevious", delayMs: 400 },
      ];
    case "bullets":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "content", effect: "wipeUp", trigger: "afterPrevious", delayMs: 140 },
      ];
    case "two-col":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "columnLeft", effect: "flyLeft", trigger: "afterPrevious" },
        { target: "columnRight", effect: "flyRight", trigger: "withPrevious", delayMs: 140 },
      ];
    case "quote":
      return [
        { target: "quote", effect: "fade", trigger: "afterPrevious", durationMs: 700 },
        { target: "attribution", effect: "fade", trigger: "afterPrevious", delayMs: 220 },
      ];
    case "big-number":
      return [
        { target: "number", effect: "flyUp", trigger: "afterPrevious", durationMs: 600 },
        { target: "caption", effect: "fade", trigger: "afterPrevious", delayMs: 160 },
      ];
    case "stat-grid":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "stats", effect: "wipeRight", trigger: "afterPrevious", delayMs: 140 },
      ];
    case "chart":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "chart", effect: "wipeRight", trigger: "afterPrevious", delayMs: 140 },
        { target: "caption", effect: "appear", trigger: "afterPrevious", delayMs: 600 },
      ];
    case "diagram":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "diagram", effect: "wipeRight", trigger: "afterPrevious", delayMs: 140 },
        { target: "caption", effect: "appear", trigger: "afterPrevious", delayMs: 600 },
      ];
    case "closing":
      return [
        { target: "title", effect: "fade", trigger: "afterPrevious" },
        { target: "subtitle", effect: "fade", trigger: "withPrevious", delayMs: 150 },
        { target: "cta", effect: "wipeRight", trigger: "afterPrevious", delayMs: 220 },
      ];
  }
}

/** 单个入场效果的行为树（par 节点）——结构参照 PowerPoint 原生导出 */
function buildEffectPar(
  idc: { next: () => number },
  spid: string,
  effect: SlideAnimationEffect,
  nodeType: string,
  delayMs: number,
  durationMs: number
): string {
  const preset = EFFECT_PRESETS[effect];
  const dur = effect === "appear" ? 1 : durationMs;
  const idMain = idc.next();
  const idSet = idc.next();
  const visibility = `<p:set><p:cBhvr><p:cTn id="${idSet}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;

  let behaviors = "";
  if (preset.filter) {
    // fade / wipe：滤镜式过渡
    const idFx = idc.next();
    behaviors = `<p:animEffect transition="in" filter="${preset.filter}"><p:cBhvr><p:cTn id="${idFx}" dur="${dur}"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect>`;
  } else if (preset.flyFromX || preset.flyFromY) {
    // fly：位移式（ppt_x / ppt_y 公式动画）
    const fly = (attr: "ppt_x" | "ppt_y", from: string) => {
      const id = idc.next();
      return `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${id}" dur="${dur}" fill="hold"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#${attr}"/></p:val></p:tav></p:tavLst></p:anim>`;
    };
    const moves: Array<["ppt_x" | "ppt_y", string]> = [];
    if (preset.flyFromX) moves.push(["ppt_x", preset.flyFromX]);
    if (preset.flyFromY) moves.push(["ppt_y", preset.flyFromY]);
    behaviors = moves.map(([attr, from]) => fly(attr, from)).join("");
  }
  // appear：仅可见性 set（瞬时出现）

  return `<p:par><p:cTn id="${idMain}" presetID="${preset.presetId}" presetClass="entr" presetSubtype="${preset.subtype}" fill="hold" grpId="0" nodeType="${nodeType}"><p:stCondLst><p:cond delay="${delayMs}"/></p:stCondLst><p:childTnLst>${visibility}${behaviors}</p:childTnLst></p:cTn></p:par>`;
}

/** 为单页生成 <p:timing> 树（mainSeq + 分组 par + bldLst）。
 *
 * 编排模型对齐 WPS 实测有效的原生导出（PPT Master 系样本）：
 * - 自动组（afterPrevious 链）：组 par 带 nodeType="afterEffect" + delay=0，
 *   组内效果全部 nodeType="withEffect" + 累积 delay 错峰；
 * - 点击组：组 par 无 nodeType + delay=indefinite，首效果 clickEffect，
 *   withPrevious 效果以各自 delay 并入同组。 */
function buildTimingXml(page: SlidePage, shapeSpids: string[]): string {
  const animations = page.animations ?? [];
  if (animations.length === 0) return "";

  const semanticOrder = semanticShapeNames(page);
  const idc = { next: (() => {
    // id=1 已被 tmRoot、id=2 已被 mainSeq 占用——OOXML 要求 cTn id 在树内唯一，
    // 重复 id 会导致 WPS/PowerPoint 静默丢弃整棵动画树
    let n = 2;
    return () => ++n;
  })() };

  const spidOf = (target: string): string | null => {
    const idx = semanticOrder.indexOf(target);
    return idx >= 0 ? (shapeSpids[idx] ?? null) : null;
  };

  // 分组：onClick 开新点击组；withPrevious 并入当前组；afterPrevious 并入当前
  // 自动组（错峰），仅当当前组是点击组或无组时才开新自动组
  interface Group {
    autoStart: boolean;
    effects: Array<{ spid: string; effect: SlideAnimationEffect; nodeType: string; delayMs: number; durationMs: number }>;
  }
  const groups: Group[] = [];
  let runningDuration = 0; // 当前自动组已累积的时长（供 afterPrevious 错峰）
  for (const anim of animations) {
    const trigger = anim.trigger ?? "afterPrevious";
    const preset = EFFECT_PRESETS[anim.effect];
    const duration = anim.durationMs ?? preset.defaultDurationMs;
    const spid = spidOf(anim.target);
    if (!spid) continue;
    const current = groups[groups.length - 1];

    if (trigger === "onClick") {
      runningDuration = 0;
      groups.push({
        autoStart: false,
        effects: [{ spid, effect: anim.effect, nodeType: "clickEffect", delayMs: anim.delayMs ?? 0, durationMs: duration }],
      });
    } else if (trigger === "withPrevious" && current) {
      current.effects.push({ spid, effect: anim.effect, nodeType: "withEffect", delayMs: anim.delayMs ?? 0, durationMs: duration });
      runningDuration += duration + (anim.delayMs ?? 0);
    } else if (current && current.autoStart && trigger === "afterPrevious") {
      // 同一自动组内错峰续播（zentao 范式）
      current.effects.push({ spid, effect: anim.effect, nodeType: "withEffect", delayMs: runningDuration + (anim.delayMs ?? 0), durationMs: duration });
      runningDuration += duration + (anim.delayMs ?? 0);
    } else {
      // 开新自动组（首条 afterPrevious，或点击组后的 afterPrevious）
      runningDuration = 0;
      groups.push({
        autoStart: true,
        effects: [{ spid, effect: anim.effect, nodeType: "withEffect", delayMs: anim.delayMs ?? 0, durationMs: duration }],
      });
      runningDuration += duration + (anim.delayMs ?? 0);
    }
  }

  const groupXml = groups
    .map((group) => {
      const idOuter = idc.next();
      const idInner = idc.next();
      const startDelay = group.autoStart ? "0" : "indefinite";
      const groupNodeType = group.autoStart ? ' nodeType="afterEffect"' : "";
      const effectsXml = group.effects
        .map(({ spid, effect, nodeType, delayMs, durationMs }) =>
          buildEffectPar(idc, spid, effect, nodeType, delayMs, durationMs)
        )
        .join("");
      return `<p:par><p:cTn id="${idOuter}"${groupNodeType} fill="hold"><p:stCondLst><p:cond delay="${startDelay}"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${idInner}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effectsXml}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
    })
    .join("");

  const bldSpids = [...new Set(groups.flatMap((g) => g.effects.map((e) => e.spid)))];
  const bldXml = bldSpids
    .map((spid) => `<p:bldP spid="${spid}" grpId="0"/>`)
    .join("");

  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${groupXml}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${bldXml}</p:bldLst></p:timing>`;
}

/**
 * 为页面生成元素级入场动画。
 *
 * 缺省策略（对齐用户预期「直观看到效果」）：页面**未声明** animations 时，
 * 自动套用全要素淡入序列（标题先出、内容随后，自动续播）——不依赖模型自觉；
 * `animations: []` 为显式关闭；声明了条目则完全按自定义编排。
 */
export async function applySlideAnimations(
  pptxBuffer: Buffer,
  spec: SlideSpec
): Promise<Buffer> {
  const animatedPages = spec.pages
    .map((page, index) => ({ page, index }))
    .filter(({ page }) => page.animations === undefined || page.animations.length > 0);
  if (animatedPages.length === 0) return pptxBuffer;

  const zip = await JSZip.loadAsync(pptxBuffer);
  for (const { page, index } of animatedPages) {
    const name = `ppt/slides/slide${index + 1}.xml`;
    const file = zip.file(name);
    if (!file) continue;
    const xml = await file.async("string");
    const spids = extractShapeSpids(xml);

    // 缺省自动编排：按布局生成（每页动效因布局而异），
    // 并按风格档性格覆盖（styleMotion.layoutDefaults）——风格一致性；
    // 自动缺省过滤到实际存在的语义位（可选内容如 caption 未提供时不动画它）
    const profile = STYLE_PROFILES[spec.style ?? "classic"];
    const semanticOrder = semanticShapeNames(page);
    const list: SlideAnimation[] =
      page.animations === undefined
        ? defaultAnimationsFor(page, profile.motion).filter((a) =>
            semanticOrder.includes(a.target)
          )
        : page.animations;

    // 目标存在性校验：语义位必须在当前页的形状顺序里（如 subtitle 未提供则不可动画）
    for (const anim of list) {
      if (!semanticOrder.includes(anim.target)) {
        throw new Error(
          `动画目标 "${anim.target}" 在 ${name}（${page.layout} 布局）中不存在；可用目标：${semanticOrder.join(" / ")}`
        );
      }
    }

    const timing = buildTimingXml({ ...page, animations: list }, spids);
    zip.file(name, xml.replace("</p:sld>", `${timing}</p:sld>`));
  }
  return (await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  })) as Buffer;
}


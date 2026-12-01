import type {
  SlideChartSpec,
  SlidePage,
  SlideSpec,
} from "../pptSpec";

/**
 * 幻灯片 HTML 渲染器：spec → 单文件横向翻页 HTML。
 * 确定性输出（固定画布 / 语义 token 变量 / 亮暗双主题），供工作台 iframe 预览
 * 与新窗口放映；产物为离线自包含文件，调色板收敛于本文件 THEMES 一张表。
 */
export interface DeckPalette {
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

const THEMES: Record<"light" | "dark", DeckPalette> = {
  light: {
    bg: "#f6f8f7",
    card: "#ffffff",
    fg: "#17231f",
    subtle: "#5c6b66",
    brand: "#0d9488",
    brandSoft: "#dcf2ee",
    gold: "#a16207",
    border: "#e3e9e7",
    muted: "#eef2f1",
  },
  dark: {
    bg: "#0f1613",
    card: "#182420",
    fg: "#e8efec",
    subtle: "#9aaba5",
    brand: "#2dd4bf",
    brandSoft: "#1d3a34",
    gold: "#eab308",
    border: "#25332e",
    muted: "#1c2a25",
  },
};

/** PPTX 取色（无 alpha 概念，取同表实色） */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}


// ---------------------------------------------------------------------------
// HTML 编译
// ---------------------------------------------------------------------------

function renderChartSvg(chart: SlideChartSpec, T: DeckPalette): string {
  const W = 640;
  const H = 360;
  const pad = 40;
  const maxV = Math.max(...chart.values, 0.000001);
  const minV = Math.min(...chart.values, 0);
  const n = chart.values.length;

  if (chart.type === "pie") {
    const total = chart.values.reduce((s, v) => s + Math.max(v, 0), 0) || 1;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(W, H) / 2 - pad;
    const colors = [T.brand, T.gold, T.subtle, T.brandSoft, T.border, T.muted];
    let angle = -Math.PI / 2;
    const slices = chart.values
      .map((v, i) => ({ v: Math.max(v, 0), i }))
      .filter((s) => s.v > 0)
      .map((s) => {
        const sweep = (s.v / total) * Math.PI * 2;
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        angle += sweep;
        const x2 = cx + r * Math.cos(angle);
        const y2 = cy + r * Math.sin(angle);
        const large = sweep > Math.PI ? 1 : 0;
        const color = colors[s.i % colors.length];
        return `<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" stroke="${T.bg}" stroke-width="2"><title>${escapeHtml(chart.labels[s.i])}: ${s.v}</title></path>`;
      });
    return `<svg viewBox="0 0 ${W} ${H}" role="img">${slices.join("")}</svg>`;
  }

  if (chart.type === "line") {
    const span = maxV - minV || 1;
    const px = (i: number) => pad + (i * (W - pad * 2)) / Math.max(n - 1, 1);
    const py = (v: number) => H - pad - ((v - minV) / span) * (H - pad * 2);
    const pts = chart.values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`);
    const dots = chart.values
      .map(
        (v, i) =>
          `<circle cx="${px(i).toFixed(1)}" cy="${py(v).toFixed(1)}" r="5" fill="${T.brand}"><title>${escapeHtml(chart.labels[i])}: ${v}</title></circle>`
      )
      .join("");
    return `<svg viewBox="0 0 ${W} ${H}" role="img"><polyline points="${pts.join(" ")}" fill="none" stroke="${T.brand}" stroke-width="3" stroke-linejoin="round"/>${dots}</svg>`;
  }

  // bar
  const span = maxV - minV || 1;
  const slot = (W - pad * 2) / n;
  const bw = Math.min(slot * 0.62, 72);
  const bars = chart.values
    .map((v, i) => {
      const h = ((v - minV) / span) * (H - pad * 2);
      const x = pad + i * slot + (slot - bw) / 2;
      const y = H - pad - h;
      const color = v === Math.max(...chart.values) ? T.gold : T.brand;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 2).toFixed(1)}" rx="4" fill="${color}"><title>${escapeHtml(chart.labels[i])}: ${v}</title></rect><text x="${(x + bw / 2).toFixed(1)}" y="${H - pad + 22}" text-anchor="middle" font-size="13" fill="${T.subtle}">${escapeHtml(chart.labels[i])}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img">${bars}</svg>`;
}

function renderPage(page: SlidePage, T: DeckPalette): string {
  const notes = escapeHtml(page.notes ?? "");
  const notesAttr = `data-notes="${notes}"`;
  // 声明了元素动效（或缺省自动编排）的页面：子元素在激活时交错入场
  const animAttr =
    page.animations === undefined || page.animations.length > 0
      ? ' data-anim="1"'
      : "";
  const header = page.title
    ? `<header><i class="tick"></i><h2>${escapeHtml(page.title)}</h2>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</header>`
    : "";

  switch (page.layout) {
    case "title":
      return `<section class="slide layout-title" ${notesAttr}${animAttr}><div class="title-wrap"><div class="brand-mark"></div><h1>${escapeHtml(page.title ?? "")}</h1>${page.subtitle ? `<p class="subtitle">${escapeHtml(page.subtitle)}</p>` : ""}</div></section>`;
    case "bullets":
      return `<section class="slide layout-bullets" ${notesAttr}${animAttr}>${header}<ul>${(page.bullets ?? []).map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul></section>`;
    case "two-col": {
      const [left, right] = page.columns ?? [{}, {}];
      const col = (c: { heading?: string; bullets?: string[] }) =>
        `<div class="col">${c.heading ? `<h3>${escapeHtml(c.heading)}</h3>` : ""}${c.bullets?.length ? `<ul>${c.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>` : ""}</div>`;
      return `<section class="slide layout-two-col" ${notesAttr}${animAttr}>${header}<div class="cols">${col(left)}${col(right)}</div></section>`;
    }
    case "quote":
      return `<section class="slide layout-quote" ${notesAttr}${animAttr}><blockquote><span class="qmark">“</span>${escapeHtml(page.quote ?? "")}</blockquote>${page.attribution ? `<p class="attribution">—— ${escapeHtml(page.attribution)}</p>` : ""}</section>`;
    case "big-number":
      return `<section class="slide layout-big-number" ${notesAttr}${animAttr}><div class="num-wrap"><p class="num">${escapeHtml(page.number ?? "")}</p>${page.caption ? `<p class="caption">${escapeHtml(page.caption)}</p>` : ""}</div></section>`;
    case "chart": {
      const chart = page.chart!;
      return `<section class="slide layout-chart" ${notesAttr}${animAttr}>${header}<div class="chart-wrap">${renderChartSvg(chart, T)}<div class="legend">${chart.labels.map((l, i) => `<span><i style="background:${chart.type === "pie" ? "var(--deck-pie-" + (i % 6) + ")" : "var(--deck-brand)"}"></i>${escapeHtml(l)}</span>`).join("")}</div>${chart.caption ? `<p class="caption">${escapeHtml(chart.caption)}</p>` : ""}</div></section>`;
    }
    default:
      return `<section class="slide" ${notesAttr}><p>未知布局</p></section>`;
  }
}

/** spec → 单文件横向翻页 HTML（自包含：无外链、无构建依赖、跟随系统亮暗） */
export function renderDeckHtml(spec: SlideSpec): string {
  const T = THEMES.light;
  const TD = THEMES.dark;
  const pages = spec.pages.map((p) => renderPage(p, T)).join("\n");
  const pieVars = [T.brand, T.gold, T.subtle, T.brandSoft, T.border, T.muted]
    .map((c, i) => `--deck-pie-${i}: ${c};`)
    .join(" ");
  const pieVarsDark = [TD.brand, TD.gold, TD.subtle, TD.brandSoft, TD.border, TD.muted]
    .map((c, i) => `--deck-pie-${i}: ${c};`)
    .join(" ");
  const title = escapeHtml(spec.meta.title);
  const author = spec.meta.author ? ` · ${escapeHtml(spec.meta.author)}` : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root {
  --deck-bg: ${T.bg}; --deck-card: ${T.card}; --deck-fg: ${T.fg}; --deck-subtle: ${T.subtle};
  --deck-brand: ${T.brand}; --deck-brand-soft: ${T.brandSoft}; --deck-gold: ${T.gold};
  --deck-border: ${T.border}; --deck-muted: ${T.muted}; ${pieVars}
}
@media (prefers-color-scheme: dark) {
  :root {
    --deck-bg: ${TD.bg}; --deck-card: ${TD.card}; --deck-fg: ${TD.fg}; --deck-subtle: ${TD.subtle};
    --deck-brand: ${TD.brand}; --deck-brand-soft: ${TD.brandSoft}; --deck-gold: ${TD.gold};
    --deck-border: ${TD.border}; --deck-muted: ${TD.muted}; ${pieVarsDark}
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--deck-bg); color: var(--deck-fg);
  font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif; }
#stage { position: fixed; inset: 0; overflow: hidden; }
#canvas { width: 1280px; height: 720px; position: absolute; left: 50%; top: 50%;
  box-shadow: 0 24px 80px rgba(0,0,0,.18); border-radius: 12px; overflow: hidden; background: var(--deck-bg); }
.slide { position: absolute; inset: 0; padding: 72px 84px; display: flex; flex-direction: column;
  opacity: 0; visibility: hidden; transition: opacity 280ms ease; background: var(--deck-bg); }
.slide.active { opacity: 1; visibility: visible; }
.slide[data-anim] > * { opacity: 0; }
.slide.active[data-anim] > * { animation: deckEntrance 500ms ease forwards; }
.slide.active[data-anim] > *:nth-child(1) { animation-delay: 60ms; }
.slide.active[data-anim] > *:nth-child(2) { animation-delay: 240ms; }
.slide.active[data-anim] > *:nth-child(3) { animation-delay: 420ms; }
.slide.active[data-anim] > *:nth-child(4) { animation-delay: 600ms; }
.slide.active[data-anim] > *:nth-child(5) { animation-delay: 780ms; }
@keyframes deckEntrance { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
header { display: flex; flex-direction: column; gap: 6px; margin-bottom: 30px; }
header .tick { width: 42px; height: 5px; border-radius: 3px; background: var(--deck-gold); display: block; }
h2 { margin: 0; font-size: 36px; line-height: 1.25; }
.subtitle { margin: 0; color: var(--deck-subtle); font-size: 18px; }
/* title 布局 */
.layout-title { justify-content: center; align-items: center; text-align: center; }
.layout-title .title-wrap { max-width: 900px; }
.layout-title h1 { font-size: 56px; margin: 18px 0 0; line-height: 1.2; }
.layout-title .subtitle { margin-top: 16px; font-size: 22px; }
.brand-mark { width: 56px; height: 6px; border-radius: 3px; margin: 0 auto;
  background: linear-gradient(90deg, var(--deck-brand), var(--deck-gold)); }
/* bullets / two-col */
.slide > ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 22px; font-size: 23px; line-height: 1.5; }
.slide > ul li { padding-left: 26px; position: relative; }
.slide > ul li::before { content: ""; position: absolute; left: 0; top: .62em; width: 10px; height: 10px;
  border-radius: 3px; background: var(--deck-brand); }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; flex: 1; }
.col { background: var(--deck-card); border: 1px solid var(--deck-border); border-radius: 14px; padding: 30px 34px; }
.col h3 { margin: 0 0 16px; font-size: 24px; color: var(--deck-brand); }
.col ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 14px; font-size: 19px; }
.col ul li { padding-left: 22px; position: relative; }
.col ul li::before { content: ""; position: absolute; left: 0; top: .6em; width: 8px; height: 8px; border-radius: 2px; background: var(--deck-gold); }
/* quote */
.layout-quote { justify-content: center; }
.layout-quote blockquote { margin: 0; font-size: 38px; line-height: 1.5; font-weight: 500; max-width: 1000px; }
.layout-quote .qmark { color: var(--deck-gold); font-size: 64px; vertical-align: -.3em; margin-right: 10px; }
.attribution { color: var(--deck-subtle); font-size: 20px; text-align: right; margin: 34px 0 0; }
/* big-number */
.layout-big-number { justify-content: center; align-items: center; text-align: center; }
.layout-big-number .num { margin: 0; font-size: 130px; font-weight: 700; letter-spacing: -2px; color: var(--deck-brand); }
.layout-big-number .caption { margin: 18px 0 0; font-size: 24px; color: var(--deck-subtle); }
/* chart */
.chart-wrap { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.chart-wrap svg { flex: 1; min-height: 0; width: 100%; }
.legend { display: flex; flex-wrap: wrap; gap: 18px; margin-top: 14px; font-size: 15px; color: var(--deck-subtle); }
.legend span { display: inline-flex; align-items: center; gap: 7px; }
.legend i { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
.chart-wrap .caption { color: var(--deck-subtle); font-size: 16px; margin: 8px 0 0; }
/* HUD */
#hud { position: fixed; right: 18px; bottom: 14px; font-size: 13px; color: var(--deck-subtle);
  background: var(--deck-card); border: 1px solid var(--deck-border); border-radius: 999px; padding: 4px 12px; }
#bar { position: fixed; top: 0; left: 0; right: 0; height: 3px; background: var(--deck-muted); }
#bar i { display: block; height: 100%; width: 0; background: var(--deck-brand); transition: width 280ms ease; }
#deckmark { position: fixed; left: 18px; bottom: 14px; font-size: 12px; color: var(--deck-subtle); }
#notes { position: fixed; inset: auto 0 0 0; max-height: 34vh; overflow: auto; background: var(--deck-card);
  border-top: 2px solid var(--deck-gold); padding: 16px 28px; font-size: 16px; line-height: 1.6;
  color: var(--deck-fg); white-space: pre-wrap; }
#notes[hidden] { display: none; }
#notes b { color: var(--deck-gold); }
</style>
</head>
<body>
<div id="bar"><i></i></div>
<div id="stage"><div id="canvas">
${pages}
</div></div>
<div id="deckmark">${title}${author}</div>
<div id="hud">1 / ${spec.pages.length}</div>
<div id="notes" hidden></div>
<script>
(function () {
  var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
  var cur = 0, N = slides.length;
  var hud = document.getElementById("hud");
  var bar = document.querySelector("#bar i");
  var notes = document.getElementById("notes");
  function show(i) {
    cur = Math.max(0, Math.min(N - 1, i));
    slides.forEach(function (s, k) { s.classList.toggle("active", k === cur); });
    hud.textContent = (cur + 1) + " / " + N;
    bar.style.width = (((cur + 1) / N) * 100) + "%";
    notes.innerHTML = "<b>第 " + (cur + 1) + " 页备注</b>\\n" + (slides[cur].getAttribute("data-notes") || "（无）");
  }
  function fit() {
    var s = Math.min(window.innerWidth / 1280, window.innerHeight / 720) * 0.94;
    // 确定性居中：absolute left/top 50% + translate(-50%,-50%) + scale，
    // 不依赖 grid place-items（小视口 iframe 下会偏移裁切）
    document.getElementById("canvas").style.transform =
      "translate(-50%, -50%) scale(" + s + ")";
  }
  window.addEventListener("resize", fit); fit(); show(0);
  document.addEventListener("keydown", function (e) {
    if (["ArrowRight", "ArrowDown", "PageDown", " "].indexOf(e.key) >= 0) { e.preventDefault(); show(cur + 1); }
    else if (["ArrowLeft", "ArrowUp", "PageUp"].indexOf(e.key) >= 0) { e.preventDefault(); show(cur - 1); }
    else if (e.key === "Home") { show(0); }
    else if (e.key === "End") { show(N - 1); }
    else if (e.key === "s" || e.key === "S") { notes.hidden = !notes.hidden; }
    else if (e.key === "f" || e.key === "F") {
      if (document.fullscreenElement) { document.exitFullscreen(); } else { document.documentElement.requestFullscreen(); }
    }
  });
  document.getElementById("stage").addEventListener("click", function (e) {
    if (e.clientX < window.innerWidth * 0.3) { show(cur - 1); } else { show(cur + 1); }
  });
  var tx = null;
  document.addEventListener("touchstart", function (e) { tx = e.touches[0].clientX; }, { passive: true });
  document.addEventListener("touchend", function (e) {
    if (tx === null) return;
    var dx = e.changedTouches[0].clientX - tx; tx = null;
    if (dx < -40) show(cur + 1); else if (dx > 40) show(cur - 1);
  }, { passive: true });
})();
</script>
</body>
</html>
`;
}


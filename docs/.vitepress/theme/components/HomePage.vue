<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { useData } from "vitepress";

const GITHUB_URL = "https://github.com/HelloTomBruce/ginkgo";

/* i18n：zh 为根 locale，en 走 docs/en/。字典双份、结构同形——
 * 新增文案先补 zh 再补 en（漏 en 时回落 zh，不空白）。 */
const copy = {
  zh: {
    titleHtml: '智能体应用<br>的<mark class="grad-text">运行底座</mark>',
    tagline1: "统一对话宿主 · 可插拔应用体系 · 平台级 Agent Harness",
    tagline2: "确定性的交给工具，不确定性的交给对话——自然语言进，可交互看板出。",
    getStarted: "快速开始",
    gettingStartedHref: "/ginkgo/guide/getting-started",
    stats: [
      { b: "L0–L4", s: "五层底座" },
      { b: "15", s: "共享包" },
      { b: "5", s: "内置应用" },
      { b: "2300+", s: "守护测试" },
    ],
    orbitChips: [
      { label: "确定性 · 工具执行", accent: true, pos: { top: "10%", left: "4%" }, delay: "0s" },
      { label: "应用封装流程", pos: { top: "4%", right: "14%" }, delay: "-1.4s" },
      { label: "不确定性 · LLM 对话", accent: true, pos: { top: "48%", right: "-1%" }, delay: "-2.8s" },
      { label: "Plan-first", pos: { bottom: "6%", right: "10%" }, delay: "-4.2s" },
      { label: "可交互看板出", pos: { bottom: "8%", left: "8%" }, delay: "-5.6s" },
    ],
    quickTitle: "三分钟跑起来",
    terminalReady: "✓ 设置中填入 API Key，开始对话",
    archTitle: "壳 → 应用 → 能力 → 协议",
    archSub: "分层与依赖方向恒为单向，逆向与跨层禁止。应用接入零宿主改动。",
    layers: [
      { id: "L4", name: "宿主壳 src/", tech: "Next.js 16 · React 19", desc: "装配组合根 + 通用 UI 框架 + API 薄壳，零应用领域语义" },
      { id: "L3", name: "应用包 packages/apps/*", tech: "数据分析 · 体验设计 · 通用助手", desc: "领域语义全自持：prompt / 工具 / 交付物 / 客户端插槽" },
      { id: "L2", name: "能力包 packages/ginkgo-*", tech: "sandbox · datasources · components · models", desc: "沙箱原子工具、只读数据网关、看板渲染基建、模型元数据" },
      { id: "L1", name: "编排层 ginkgo-llm", tech: "领域中立", desc: "streamText + 模型链韧性 + StreamHub 流中继 + 三维熔断 + 四接缝" },
      { id: "L0", name: "协议层 ginkgo-app-sdk", tech: "契约唯一事实来源", desc: "类型 + defineApp：client 插槽与 server 接缝的一切声明" },
    ],
    matrixTitle: "能力总表：底座给什么、按需取什么",
    matrixSub: "中立底座所有应用共享，不绑定业务形态；领域能力是可选包——应用按需声明组合。",
    coreGroupTitle: "领域中立底座 · 所有应用共享",
    coreTh: ["能力域", "提供什么", "所在层 · 包"],
    coreMatrix: [
      { domain: "协议契约", gives: "defineApp + client/server 接缝类型——一切扩展点的唯一声明处", layer: "L0 · app-sdk" },
      { domain: "编排底座", gives: "streamText 模型链韧性、StreamHub 流中继、三维熔断、四接缝注入", layer: "L1 · ginkgo-llm" },
      { domain: "UI 原语", gives: "button / dialog / tabs / hint 等 16 个共享原语出口", layer: "L2 · components/ui" },
      { domain: "沙箱执行", gives: "命令 / 文件原子工具、工程目录隔离", layer: "L2 · sandbox" },
      { domain: "应用体系", gives: "应用包规范、npm / 安装双分发形态", layer: "L3 · packages/apps" },
      { domain: "宿主壳", gives: "会话流、消息时间线、设置中心、API 薄壳", layer: "L4 · src" },
    ],
    optGroupTitle: "领域可选包 · 应用按需声明组合",
    optTh: ["能力包", "提供什么", "包", "谁在用"],
    optMatrix: [
      { domain: "生成式看板", gives: "UiSpec → 24 种看板组件 + 图表 spec", layer: "components 看板库 · chart-spec", who: "数据分析" },
      { domain: "数据网关", gives: "SQL 方言 ×5（PG / MySQL / SQLite / ClickHouse / DuckDB）+ 文件，词法守卫 + 引擎级只读、跨源联合", layer: "datasources", who: "声明 requiresDataTools 的应用" },
      { domain: "方法论", gives: "分析方法论卡与 tier 评测约定", layer: "methodology", who: "数据分析 · PPT" },
      { domain: "网页浏览", gives: "网页抓取与浏览视图", layer: "browser · web", who: "通用助手" },
      { domain: "图示渲染", gives: "图架构 diagram 渲染", layer: "diagram", who: "通用助手 · PPT" },
    ],
    capsTitle: "底座能力",
    features: [
      { icon: "🧩", title: "可插拔应用体系", desc: "defineApp 一个入口，把任务流程封装为应用：契约在 app-sdk 声明，npm / 安装双形态分发，应用间经协议类型解耦。" },
      { icon: "🗄️", title: "多数据源编排", desc: "PostgreSQL / MySQL / SQLite / ClickHouse / DuckDB / 文件，词法守卫 + 引擎级只读双保险，跨源联合分析。" },
      { icon: "📊", title: "对话内生成式 UI", desc: "LLM 生成 ginkgo DSL，即时渲染为真实交互组件——内置 24 种看板组件，应用也可自持组件库扩展。" },
      { icon: "🛡️", title: "平台级 Agent 底座", desc: "模型链韧性、流中继、三维熔断、上下文治理、成本台账——长任务稳态运行的全套护栏。" },
      { icon: "🧭", title: "Plan-first 与人机审批", desc: "规划期权限档自动收敛只读，高危动作挂起审批卡片；确定性步骤工具执行，副作用全程可控。" },
      { icon: "🔌", title: "Slot 式界面扩展", desc: "工具栏、工作台、消息扩展、推荐位、快捷动作——界面扩展点全由 client 声明，应用按自己的形态设计，宿主零改动。" },
    ],
    modelsTitle: "一个平台，接入所有主流模型",
    providers: ["DeepSeek", "OpenAI", "Anthropic", "Kimi", "智谱 GLM", "Qwen", "火山方舟", "Gemini", "xAI Grok", "Mistral", "Groq", "硅基流动", "OpenRouter", "Ollama"],
    modelsMore: "+ 自定义 OpenAI / Anthropic 兼容端点",
    appsTitle: "一个底座，五种形态",
    appsSub: "同一套契约与底座能力，长出五个完全不同的应用——新形态只是再写一个 defineApp。",
    apps: [
      { id: "analytics", name: "智能数据分析师", tag: "数据分析", accent: "jade", visual: "chart", desc: "连接数据库与数据源，自然语言生成指标看板、归因漏斗与业务复盘报告。" },
      { id: "general", name: "通用智能助手", tag: "日常协同", accent: "info", visual: "chat", desc: "知识问答、方案撰写、网页自动化浏览、代码审查与日常工作协同。" },
      { id: "ppt", name: "演示工坊", tag: "演示创作", accent: "violet", visual: "slides", desc: "一句话需求 → 叙事大纲与逐页设计 → 可继续编辑的 .pptx，附可放映网页版幻灯片。" },
      { id: "video", name: "视频创作工坊", tag: "视频创作", accent: "gold", visual: "video", desc: "方案卡 → 风格帧 → 关键帧故事板 → 确定性渲染 MP4，工程留在沙箱可继续改稿。" },
      { id: "design", name: "体验设计工坊", tag: "体验设计", accent: "coral", visual: "canvas", desc: "交互式视觉画板（桌面 / 平板 / 移动多视口）、Design System Token、样式合规审计。" },
    ],
    finalTitleHtml: "现在就把第一个应用<br>接上底座",
    finalPrimary: "应用接入规范",
    /* 未译页面回落 zh 链接（en 文档补齐后切 /ginkgo/en/...） */
    finalPrimaryHref: "/ginkgo/app-integration-guide",
    finalGhost: "底座架构",
    finalGhostHref: "/ginkgo/guide/architecture",
  },
  en: {
    titleHtml: 'The <mark class="grad-text">Runtime Base</mark><br>for Agent Apps',
    tagline1: "Unified chat host · pluggable apps · platform-grade Agent Harness",
    tagline2: "Deterministic goes to tools, uncertain goes to conversation — natural language in, interactive dashboards out.",
    getStarted: "Get Started",
    gettingStartedHref: "/ginkgo/en/guide/getting-started",
    stats: [
      { b: "L0–L4", s: "foundation layers" },
      { b: "15", s: "shared packages" },
      { b: "5", s: "built-in apps" },
      { b: "2300+", s: "guard tests" },
    ],
    orbitChips: [
      { label: "Deterministic · tools", accent: true, pos: { top: "10%", left: "4%" }, delay: "0s" },
      { label: "App-packaged flows", pos: { top: "4%", right: "14%" }, delay: "-1.4s" },
      { label: "Uncertain · LLM chat", accent: true, pos: { top: "48%", right: "-1%" }, delay: "-2.8s" },
      { label: "Plan-first", pos: { bottom: "6%", right: "10%" }, delay: "-4.2s" },
      { label: "Interactive dashboards", pos: { bottom: "8%", left: "8%" }, delay: "-5.6s" },
    ],
    quickTitle: "Get running in three minutes",
    terminalReady: "✓ Drop your API Key in Settings and start chatting",
    archTitle: "Shell → Apps → Capabilities → Contracts",
    archSub: "Dependencies flow one way, always — reverse and cross-layer imports are forbidden. New apps need zero host changes.",
    layers: [
      { id: "L4", name: "Host shell src/", tech: "Next.js 16 · React 19", desc: "Composition root + shared UI shell + thin API routes — zero app domain semantics" },
      { id: "L3", name: "App packages packages/apps/*", tech: "Data analytics · Design · General assistant", desc: "Domain semantics fully self-owned: prompts / tools / deliverables / client slots" },
      { id: "L2", name: "Capability packages packages/ginkgo-*", tech: "sandbox · datasources · components · models", desc: "Sandbox atomic tools, read-only data gateway, dashboard rendering infra, model metadata" },
      { id: "L1", name: "Orchestration ginkgo-llm", tech: "Domain-neutral", desc: "streamText + model-chain resilience + StreamHub relay + circuit breaking + four seams" },
      { id: "L0", name: "Contracts ginkgo-app-sdk", tech: "Single source of truth", desc: "Types + defineApp: every client slot and server seam, declared" },
    ],
    matrixTitle: "Capability matrix: shared base, opt-in domain packs",
    matrixSub: "The neutral core is shared by every app and bound to no business shape; domain capabilities are optional packs — apps compose them by declaration.",
    coreGroupTitle: "Neutral foundation · shared by all apps",
    coreTh: ["Capability", "What it provides", "Layer · Package"],
    coreMatrix: [
      { domain: "Contracts", gives: "defineApp + client/server seam types — the single place every extension point is declared", layer: "L0 · app-sdk" },
      { domain: "Orchestration", gives: "streamText chain resilience, StreamHub relay, circuit breaking, four-seam injection", layer: "L1 · ginkgo-llm" },
      { domain: "UI primitives", gives: "button / dialog / tabs / hint and 16 shared primitive exports", layer: "L2 · components/ui" },
      { domain: "Sandbox", gives: "Command / file atomic tools, project-dir isolation", layer: "L2 · sandbox" },
      { domain: "App system", gives: "App package spec, npm / install dual distribution", layer: "L3 · packages/apps" },
      { domain: "Host shell", gives: "Session flow, message timeline, settings center, thin API routes", layer: "L4 · src" },
    ],
    optGroupTitle: "Domain packs · composed per app",
    optTh: ["Capability pack", "What it provides", "Package", "Who uses it"],
    optMatrix: [
      { domain: "Generative dashboards", gives: "UiSpec → 24 dashboard components + chart spec", layer: "components dashboards · chart-spec", who: "Data Analytics" },
      { domain: "Data gateway", gives: "5 SQL dialects (PG / MySQL / SQLite / ClickHouse / DuckDB) + files, lexical guard + engine-level read-only, cross-source joins", layer: "datasources", who: "Apps declaring requiresDataTools" },
      { domain: "Methodology", gives: "Analysis methodology cards & tier evaluation", layer: "methodology", who: "Data Analytics · PPT" },
      { domain: "Web browsing", gives: "Page fetching and browser view", layer: "browser · web", who: "General Assistant" },
      { domain: "Diagram rendering", gives: "Graph-architecture diagram rendering", layer: "diagram", who: "General Assistant · PPT" },
    ],
    capsTitle: "Foundation capabilities",
    features: [
      { icon: "🧩", title: "Pluggable apps", desc: "One defineApp entry wraps a task flow into an app: contracts declared in app-sdk, npm / install dual distribution, apps decoupled via protocol types." },
      { icon: "🗄️", title: "Multi-source data", desc: "PostgreSQL / MySQL / SQLite / ClickHouse / DuckDB / files — lexical guard + engine-level read-only, cross-source joins." },
      { icon: "📊", title: "Generative UI in chat", desc: "The LLM writes ginkgo DSL, rendered live as real interactive components — 24 dashboard components built in; apps can ship their own libraries." },
      { icon: "🛡️", title: "Platform-grade agent base", desc: "Model-chain resilience, stream relay, circuit breaking, context governance, cost ledger — the full guardrail set for steady long-running tasks." },
      { icon: "🧭", title: "Plan-first & approval", desc: "Planning-phase permission scopes collapse to read-only; risky actions pause on approval cards. Deterministic steps run as tools — side effects stay under control." },
      { icon: "🔌", title: "Slot-based UI extension", desc: "Toolbar, workspace, message extensions, presets, quick actions — every UI extension point is declared by the client. Apps design their own shape; zero host changes." },
    ],
    modelsTitle: "One platform, every mainstream model",
    providers: ["DeepSeek", "OpenAI", "Anthropic", "Kimi", "Zhipu GLM", "Qwen", "Volcano Ark", "Gemini", "xAI Grok", "Mistral", "Groq", "SiliconFlow", "OpenRouter", "Ollama"],
    modelsMore: "+ Custom OpenAI / Anthropic-compatible endpoints",
    appsTitle: "One base, five shapes",
    appsSub: "The same contracts and foundation grow five very different apps — a new shape is just another defineApp.",
    apps: [
      { id: "analytics", name: "Data Analyst", tag: "Analytics", accent: "jade", visual: "chart", desc: "Connect databases and sources; natural language generates metric dashboards, attribution funnels and business reviews." },
      { id: "general", name: "General Assistant", tag: "Daily work", accent: "info", visual: "chat", desc: "Q&A, proposals, automated web browsing, code review and everyday collaboration." },
      { id: "ppt", name: "Presentation Studio", tag: "Presenting", accent: "violet", visual: "slides", desc: "One-line brief → narrative outline & per-slide design → an editable .pptx, plus a web slideshow." },
      { id: "video", name: "Video Studio", tag: "Video", accent: "gold", visual: "video", desc: "Plan card → style frames → storyboard → deterministic MP4 rendering; the project stays in the sandbox for more edits." },
      { id: "design", name: "Design Studio", tag: "Design", accent: "coral", visual: "canvas", desc: "Interactive visual boards (desktop / tablet / mobile), Design System Tokens, style compliance audits." },
    ],
    finalTitleHtml: "Wire your first app<br>to the base",
    finalPrimary: "Integration guide",
    finalPrimaryHref: "/ginkgo/app-integration-guide",
    finalGhost: "Architecture",
    finalGhostHref: "/ginkgo/guide/architecture",
  },
};

const { lang } = useData();
const t = computed(() => (lang.value.startsWith("en") ? copy.en : copy.zh));

/* 3D 倾斜：鼠标跟手（reduced-motion / 触屏不生效，CSS 侧也有兜底） */
const onTilt = (e: MouseEvent) => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const card = e.currentTarget as HTMLElement;
  const r = card.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  card.style.setProperty("--rx", `${(-y * 5).toFixed(2)}deg`);
  card.style.setProperty("--ry", `${(x * 7).toFixed(2)}deg`);
};
const resetTilt = (e: MouseEvent) => {
  const card = e.currentTarget as HTMLElement;
  card.style.setProperty("--rx", "0deg");
  card.style.setProperty("--ry", "0deg");
};

/* 滚动浮现：进入视口的分区播放一次性 rise 动画。
 * 安全设计——默认态完全可见（不加 .rise-in 前不隐藏），禁 JS 时内容照常渲染，
 * prefers-reduced-motion 下被 theme.css 全局兜底压为瞬时。 */
let revealObserver: IntersectionObserver | null = null;

onMounted(() => {
  if (typeof IntersectionObserver === "undefined") return;
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("rise-in");
          revealObserver?.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.15, rootMargin: "0px 0px -48px 0px" }
  );
  document
    .querySelectorAll<HTMLElement>(".lp .rise:not(.rise-in)")
    .forEach((el) => revealObserver?.observe(el));
});

onUnmounted(() => {
  revealObserver?.disconnect();
  revealObserver = null;
});
</script>

<template>
  <div class="lp">
    <!-- ============ HERO ============ -->
    <section class="hero">
      <div class="hero-bg" aria-hidden="true">
        <div class="orb orb-a" />
        <div class="orb orb-b" />
        <div class="grid-overlay" />
      </div>

      <div class="hero-inner">
        <div class="hero-copy">
          <div class="hero-eyebrow">
            <span class="pulse-dot" />
            GINKGO AGENT PLATFORM
          </div>
          <h1 class="hero-title" v-html="t.titleHtml" />
          <p class="hero-tag">
            {{ t.tagline1 }}<br />
            {{ t.tagline2 }}
          </p>
          <div class="hero-actions">
            <a class="btn btn-primary" :href="t.gettingStartedHref">
              {{ t.getStarted }}
              <span class="btn-arrow">→</span>
            </a>
            <a class="btn btn-ghost" :href="GITHUB_URL" target="_blank" rel="noreferrer">
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/>
              </svg>
              GitHub
            </a>
          </div>
          <div class="hero-stats">
            <div class="stat" v-for="s in t.stats" :key="s.s">
              <b>{{ s.b }}</b><span>{{ s.s }}</span>
            </div>
          </div>
        </div>

        <div class="hero-visual" aria-hidden="true">
          <div class="ring ring-1" />
          <div class="ring ring-2" />
          <div class="leaf-glow" />
          <div class="leaf-wrap">
            <img class="leaf" src="/logo-gold.svg" alt="" />
            <span class="leaf-sheen" aria-hidden="true" />
          </div>
          <div class="orbit-chip" v-for="c in t.orbitChips" :key="c.label" :class="{ 'is-accent': c.accent }" :style="{ ...c.pos, animationDelay: c.delay }">
            {{ c.label }}
          </div>
        </div>
      </div>
    </section>

    <!-- ============ TERMINAL ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">QUICKSTART</span>
        <h2>{{ t.quickTitle }}</h2>
      </div>
      <div class="terminal rise">
        <div class="terminal-bar">
          <span class="t-dot t-r" /><span class="t-dot t-y" /><span class="t-dot t-g" />
          <span class="terminal-title">zsh — ginkgo</span>
        </div>
        <div class="terminal-body">
          <p><span class="t-prompt">➜</span> <span class="t-cmd">git clone</span> git@github.com:HelloTomBruce/ginkgo.git</p>
          <p><span class="t-prompt">➜</span> <span class="t-cmd">cd</span> ginkgo && <span class="t-cmd">pnpm install</span></p>
          <p><span class="t-prompt">➜</span> <span class="t-cmd">pnpm dev</span></p>
          <p class="t-out">▲ Next.js 16 ready on <span class="t-link">http://localhost:3006</span></p>
          <p class="t-out">{{ t.terminalReady }}<span class="cursor" /></p>
        </div>
      </div>
    </section>

    <!-- ============ ARCHITECTURE ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">ARCHITECTURE</span>
        <h2>{{ t.archTitle }}</h2>
        <p class="section-sub">{{ t.archSub }}</p>
      </div>
      <div class="layers rise">
        <div v-for="l in t.layers" :key="l.id" class="layer">
          <span class="layer-id">{{ l.id }}</span>
          <div class="layer-main">
            <div class="layer-name">{{ l.name }}</div>
            <div class="layer-tech">{{ l.tech }}</div>
          </div>
          <div class="layer-desc">{{ l.desc }}</div>
        </div>
      </div>
    </section>

    <!-- ============ 能力总表 ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">MATRIX</span>
        <h2>{{ t.matrixTitle }}</h2>
        <p class="section-sub">{{ t.matrixSub }}</p>
      </div>
      <div class="cap-group rise">
        <div class="cap-group-title">{{ t.coreGroupTitle }}</div>
        <div class="cap-table-wrap">
          <table class="cap-table">
            <thead>
              <tr>
                <th v-for="h in t.coreTh" :key="h">{{ h }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in t.coreMatrix" :key="row.domain">
                <td class="cap-name">{{ row.domain }}</td>
                <td>{{ row.gives }}</td>
                <td class="cap-layer"><code>{{ row.layer }}</code></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="cap-group rise">
        <div class="cap-group-title">{{ t.optGroupTitle }}</div>
        <div class="cap-table-wrap">
          <table class="cap-table">
            <thead>
              <tr>
                <th v-for="h in t.optTh" :key="h">{{ h }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in t.optMatrix" :key="row.domain">
                <td class="cap-name">{{ row.domain }}</td>
                <td>{{ row.gives }}</td>
                <td class="cap-layer"><code>{{ row.layer }}</code></td>
                <td>{{ row.who }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- ============ FEATURES ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">CAPABILITIES</span>
        <h2>{{ t.capsTitle }}</h2>
      </div>
      <div class="cards rise">
        <div v-for="f in t.features" :key="f.title" class="card">
          <div class="card-icon">{{ f.icon }}</div>
          <h3>{{ f.title }}</h3>
          <p>{{ f.desc }}</p>
        </div>
      </div>
    </section>

    <!-- ============ PROVIDERS ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">MODELS</span>
        <h2>{{ t.modelsTitle }}</h2>
      </div>
      <div class="pills rise">
        <span v-for="p in t.providers" :key="p" class="pill">{{ p }}</span>
        <span class="pill pill-more">{{ t.modelsMore }}</span>
      </div>
    </section>

    <!-- ============ 内置应用 ============ -->
    <section class="section">
      <div class="section-head rise">
        <span class="kicker">APPS</span>
        <h2>{{ t.appsTitle }}</h2>
        <p class="section-sub">{{ t.appsSub }}</p>
      </div>
      <div class="apps rise">
        <article
          v-for="a in t.apps"
          :key="a.id"
          class="app-card"
          :data-a="a.accent"
          @mousemove="onTilt"
          @mouseleave="resetTilt"
        >
          <div class="app-head">
            <span class="app-tag">{{ a.tag }}</span>
          </div>
          <div class="av" aria-hidden="true">
            <!-- chart -->
            <template v-if="a.visual === 'chart'">
              <span class="av-bar" style="left: 14%; height: 34%" />
              <span class="av-bar" style="left: 30%; height: 62%" />
              <span class="av-bar" style="left: 46%; height: 46%" />
              <span class="av-bar" style="left: 62%; height: 82%" />
              <span class="av-bar" style="left: 78%; height: 58%" />
              <span class="av-line" />
            </template>
            <!-- chat -->
            <template v-else-if="a.visual === 'chat'">
              <span class="av-bubble" style="right: 12%; top: 14%; width: 46%" />
              <span class="av-bubble is-app" style="left: 10%; top: 44%; width: 58%" />
              <span class="av-bubble" style="right: 16%; bottom: 10%; width: 34%" />
            </template>
            <!-- slides -->
            <template v-else-if="a.visual === 'slides'">
              <span class="av-slide" style="left: 16%; top: 26%; transform: rotate(-5deg)" />
              <span class="av-slide" style="left: 30%; top: 18%; transform: rotate(-1deg)" />
              <span class="av-slide is-front" style="left: 44%; top: 10%; transform: rotate(3deg)" />
            </template>
            <!-- video -->
            <template v-else-if="a.visual === 'video'">
              <span class="av-frame">
                <span class="av-play" />
              </span>
              <span class="av-track"><i /><i /><i class="is-hot" /></span>
            </template>
            <!-- canvas -->
            <template v-else>
              <span class="av-canvas">
                <i class="c1" /><i class="c2" /><i class="c3" />
                <span class="av-cursor" />
              </span>
            </template>
          </div>
          <h3>{{ a.name }}</h3>
          <p>{{ a.desc }}</p>
        </article>
      </div>
    </section>

    <!-- ============ FINAL CTA ============ -->
    <section class="final">
      <div class="final-glow" aria-hidden="true" />
      <div class="rise">
        <h2 v-html="t.finalTitleHtml" />
        <div class="hero-actions">
          <a class="btn btn-primary" :href="t.finalPrimaryHref">
            {{ t.finalPrimary }} <span class="btn-arrow">→</span>
          </a>
          <a class="btn btn-ghost" :href="t.finalGhostHref">{{ t.finalGhost }}</a>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* ============ 基础变量：全部别名到平台契约（theme.css 全局注入） ============
 * 亮暗自动跟随：契约 token 在 prefers-color-scheme 暗色块里整组翻转，
 * 落地页零改动即获得产品级暗色——此前自持的第三套金杏调色板已删除。
 * 中间层 token 只做「值组合」（color-mix），不再自持色相。 */
.lp {
  --lp-bg: var(--surface-page);
  --lp-paper: var(--card);
  --lp-ink: var(--foreground-strong);
  --lp-text: var(--foreground-strong);
  --lp-text-dim: var(--foreground-subtle);
  --lp-line: var(--border);
  --lp-line-strong: color-mix(in oklch, var(--foreground) 32%, transparent);
  --lp-gold: var(--gold-solid);
  --lp-gold-deep: var(--gold-fg);
  --lp-gold-soft: var(--gold-soft);
  --lp-gold-line: color-mix(in oklch, var(--gold-solid) 40%, transparent);
  --lp-gold-glow: color-mix(in oklch, var(--gold-solid) 60%, transparent);
  --lp-mark: linear-gradient(
    100deg,
    color-mix(in oklch, var(--gold-solid) 32%, transparent),
    color-mix(in oklch, var(--gold-solid) 48%, transparent)
  );
  --lp-ink-hover: color-mix(in oklch, var(--foreground-strong) 86%, var(--gold-solid) 14%);
  --lp-chip-bg: color-mix(in oklch, var(--card) 90%, transparent);
  background: var(--lp-bg);
  color: var(--lp-text);
  font-feature-settings: "ss01", "cv11";
}

/* ============ HERO ============ */
.hero {
  position: relative;
  overflow: hidden;
  padding: 96px 24px 120px;
}

.hero-bg { position: absolute; inset: 0; pointer-events: none; }

.orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(90px);
  animation: orbFloat 12s ease-in-out infinite alternate;
}
.orb-a {
  width: 520px; height: 520px;
  top: -180px; right: 6%;
  background: radial-gradient(circle, oklch(84% 0.11 88 / 0.6), transparent 70%);
}
.orb-b {
  width: 420px; height: 420px;
  bottom: -140px; left: 2%;
  background: radial-gradient(circle, oklch(88% 0.07 60 / 0.5), transparent 70%);
  animation-delay: -6s;
}

.grid-overlay {
  position: absolute; inset: 0;
  background-image:
    linear-gradient(var(--lp-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--lp-line) 1px, transparent 1px);
  background-size: 56px 56px;
  opacity: 0.55;
  mask-image: radial-gradient(ellipse 75% 65% at 50% 38%, black 20%, transparent 75%);
}

.hero-inner {
  position: relative;
  max-width: 1152px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 48px;
  align-items: center;
}

.hero-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  letter-spacing: 0.18em;
  color: var(--lp-gold-deep);
  border: 1px solid var(--lp-gold-line);
  border-radius: 999px;
  padding: 6px 14px;
  background: color-mix(in oklch, var(--lp-gold) 8%, transparent);
}

.pulse-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--lp-gold);
  box-shadow: 0 0 10px var(--lp-gold-glow);
  animation: pulse 2.2s ease-in-out infinite;
}

.hero-title {
  margin: 24px 0 0;
  font-size: clamp(40px, 6vw, 68px);
  font-weight: 800;
  line-height: 1.08;
  letter-spacing: -0.02em;
  color: var(--lp-ink);
  border: none;
}

/* 编辑风「马克笔高亮」（v-html 注入，须 :deep 穿透 scoped） */
.hero-title :deep(.grad-text) {
  background: var(--lp-mark);
  color: var(--lp-ink);
  padding: 0 0.12em;
  border-radius: 6px;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}

.hero-tag {
  margin-top: 20px;
  font-size: 17px;
  line-height: 1.75;
  color: var(--lp-text-dim);
}

.hero-actions { display: flex; gap: 14px; margin-top: 32px; flex-wrap: wrap; }

.btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 24px;
  border-radius: 12px;
  font-size: 15px;
  font-weight: 600;
  text-decoration: none !important;
  transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s, background 0.2s;
}
.btn-primary {
  color: var(--lp-paper) !important;
  background: var(--lp-ink);
  box-shadow: 0 10px 28px -10px oklch(24% 0.02 75 / 0.45);
}
.btn-primary:hover {
  transform: translateY(-2px);
  background: var(--lp-ink-hover);
  box-shadow: 0 16px 40px -10px color-mix(in oklch, var(--foreground) 40%, transparent);
}
.btn-arrow { transition: transform 0.2s; }
.btn-primary:hover .btn-arrow { transform: translateX(4px); }

.btn-ghost {
  color: var(--lp-ink) !important;
  border: 1px solid var(--lp-line-strong);
  background: var(--lp-paper);
}
.btn-ghost:hover {
  border-color: var(--lp-gold-line);
  transform: translateY(-2px);
}

.hero-stats {
  display: flex;
  gap: 36px;
  margin-top: 48px;
  padding-top: 28px;
  border-top: 1px solid var(--lp-line);
}
.stat { display: flex; flex-direction: column; gap: 2px; }
.stat b {
  font-size: 26px;
  font-weight: 800;
  color: var(--lp-gold-deep);
  font-variant-numeric: tabular-nums;
}
.stat span { font-size: 12.5px; color: var(--lp-text-dim); }

/* Hero 视觉：双环 + 金叶 */
.hero-visual {
  position: relative;
  height: 420px;
  display: grid;
  place-items: center;
}.ring {
  position: absolute;
  border-radius: 50%;
  border: 1px dashed var(--lp-gold-line);
  animation: spin 48s linear infinite;
}
.ring-1 { width: 300px; height: 300px; }
.ring-2 {
  width: 380px; height: 380px;
  border-style: solid;
  border-color: var(--lp-line);
  animation-duration: 72s;
  animation-direction: reverse;
}
.leaf-glow {
  position: absolute;
  width: 260px; height: 260px;
  border-radius: 50%;
  background: radial-gradient(circle, oklch(82% 0.12 88 / 0.75), transparent 70%);
  filter: blur(36px);
  animation: pulse 4s ease-in-out infinite;
}
/* 叶片本体：浮动动画已上移到 .leaf-wrap（流光层与浮动同源，避免双重位移） */
.leaf { width: 190px; }

.orbit-chip {
  position: absolute;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 11.5px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--lp-line);
  background: var(--lp-chip-bg);
  backdrop-filter: blur(6px);
  color: var(--lp-text-dim);
  box-shadow: 0 4px 14px -6px color-mix(in oklch, var(--foreground) 22%, transparent);
  animation: chipFloat 7s ease-in-out infinite alternate;
  white-space: nowrap;
}
.orbit-chip.is-accent {
  color: var(--lp-gold-deep);
  border-color: var(--lp-gold-line);
  background: color-mix(in oklch, var(--lp-gold) 9%, var(--lp-chip-bg));
  font-weight: 600;
}

/* ============ 通用 Section ============ */
.section {
  max-width: 1152px;
  margin: 0 auto;
  padding: 88px 24px 0;
}
.section-head { text-align: center; margin-bottom: 44px; }
.kicker {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  letter-spacing: 0.22em;
  color: var(--lp-gold-deep);
}
.section-head h2 {
  margin: 12px 0 0;
  font-size: clamp(26px, 3.4vw, 38px);
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--lp-ink);
  border: none;
}
.section-sub { margin-top: 12px; color: var(--lp-text-dim); font-size: 15px; }

/* ============ 终端窗口（墨黑对比块，编辑页面中的「图版」） ============ */
.terminal {
  max-width: 720px;
  margin: 0 auto;
  border-radius: 16px;
  border: 1px solid oklch(20% 0.015 75);
  background: oklch(20% 0.018 75);
  box-shadow:
    0 1px 0 oklch(98.6% 0.008 95 / 0.06) inset,
    0 32px 72px -28px oklch(24% 0.02 75 / 0.45);
  overflow: hidden;
}
.terminal-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid oklch(90% 0.01 90 / 0.08);
  background: oklch(24% 0.02 75);
}
.t-dot { width: 11px; height: 11px; border-radius: 50%; }
.t-r { background: #ff5f57; } .t-y { background: #febc2e; } .t-g { background: #28c840; }
.terminal-title {
  margin-left: 10px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  color: oklch(90% 0.01 90 / 0.5);
}
.terminal-body {
  padding: 20px 22px 24px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 13.5px;
  line-height: 2.05;
  color: oklch(92% 0.015 90);
}
.terminal-body p { margin: 0; }
.t-prompt { color: var(--lp-gold); font-weight: 700; }
.t-cmd { color: oklch(80% 0.13 88); }
.t-out { color: oklch(92% 0.015 90 / 0.55); }
.t-link { color: oklch(80% 0.13 88); text-decoration: underline; }
.cursor {
  display: inline-block;
  width: 8px; height: 16px;
  margin-left: 6px;
  vertical-align: -2px;
  background: var(--lp-gold);
  animation: blink 1.1s steps(2) infinite;
}

/* ============ 架构分层 ============ */
.layers {
  position: relative;
  max-width: 880px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.layers::before {
  content: "";
  position: absolute;
  left: 37px; top: 20px; bottom: 20px;
  width: 2px;
  background: linear-gradient(180deg, var(--lp-gold), oklch(58% 0.1 60), var(--lp-gold-deep));
  opacity: 0.45;
  border-radius: 2px;
}
.layer {
  position: relative;
  display: grid;
  grid-template-columns: 76px 1.1fr 1fr;
  gap: 18px;
  align-items: center;
  padding: 18px 22px 18px 0;
  border-radius: 14px;
  border: 1px solid transparent;
  transition: border-color 0.25s, background 0.25s, transform 0.25s;
}
.layer:hover {
  border-color: var(--lp-gold-line);
  background: var(--lp-paper);
  transform: translateX(6px);
}
.layer-id {
  justify-self: center;
  width: 40px; height: 40px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(135deg, oklch(68% 0.14 85), oklch(54% 0.12 74));
  box-shadow: 0 6px 16px -4px oklch(60% 0.13 80 / 0.5);
  position: relative;
  z-index: 1;
}
.layer-name { font-weight: 700; font-size: 15.5px; color: var(--lp-ink); }
.layer-tech {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  color: var(--lp-gold-deep);
  margin-top: 3px;
}
.layer-desc { font-size: 13.5px; line-height: 1.65; color: var(--lp-text-dim); }

/* ============ 特性卡（纸面卡片 + 墨色细边） ============ */
.cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 18px;
}
.card {
  position: relative;
  padding: 26px 24px;
  border-radius: 16px;
  border: 1px solid var(--lp-line);
  background: var(--lp-paper);
  overflow: hidden;
  transition: transform 0.25s, border-color 0.25s, box-shadow 0.25s;
}
.card::before {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: linear-gradient(90deg, var(--lp-gold), oklch(76% 0.13 80));
  opacity: 0;
  transition: opacity 0.25s;
}
.card:hover {
  transform: translateY(-5px);
  border-color: var(--lp-gold-line);
  box-shadow: 0 18px 40px -18px color-mix(in oklch, var(--foreground) 26%, transparent);
}
.card:hover::before { opacity: 1; }
.card-icon {
  width: 44px; height: 44px;
  display: grid;
  place-items: center;
  font-size: 21px;
  border-radius: 12px;
  border: 1px solid var(--lp-line);
  background: var(--lp-gold-soft);
}
.card h3 { margin: 16px 0 8px; font-size: 16.5px; font-weight: 700; color: var(--lp-ink); border: none; }
.card p { margin: 0; font-size: 13.5px; line-height: 1.7; color: var(--lp-text-dim); }

/* ============ 能力总表 ============ */
.cap-group { max-width: 1000px; margin: 0 auto 26px; }
.cap-group:last-child { margin-bottom: 0; }
.cap-group-title {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: var(--lp-gold-deep);
  margin: 0 4px 10px;
}
.cap-table-wrap {
  border: 1px solid var(--lp-line);
  border-radius: 16px;
  background: var(--lp-paper);
  overflow: hidden;
}
.cap-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}
.cap-table th {
  text-align: left;
  padding: 14px 18px;
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  letter-spacing: 0.12em;
  color: var(--lp-gold-deep);
  background: var(--lp-gold-soft);
  border-bottom: 1px solid var(--lp-line);
}
.cap-table td {
  padding: 13px 18px;
  border-bottom: 1px solid var(--lp-line);
  color: var(--lp-text-dim);
  line-height: 1.65;
  vertical-align: top;
}
.cap-table tbody tr:last-child td { border-bottom: none; }
.cap-table tbody tr { transition: background 0.2s; }
.cap-table tbody tr:hover { background: color-mix(in oklch, var(--lp-gold) 7%, transparent); }
.cap-name { font-weight: 700; color: var(--lp-ink); white-space: nowrap; }
.cap-layer code {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 12px;
  color: var(--lp-gold-deep);
  background: var(--lp-gold-soft);
  padding: 2px 8px;
  border-radius: 6px;
  white-space: nowrap;
}
@media (max-width: 720px) {
  .cap-table-wrap { overflow-x: auto; }
  .cap-table { min-width: 640px; }
}

/* ============ Provider Pills ============ */
.pills {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  max-width: 880px;
  margin: 0 auto;
}
.pill {
  padding: 8px 18px;
  border-radius: 999px;
  font-size: 13.5px;
  border: 1px solid var(--lp-line);
  background: var(--lp-paper);
  color: var(--lp-text-dim);
  transition: border-color 0.2s, color 0.2s, transform 0.2s;
}
.pill:hover {
  border-color: var(--lp-gold-line);
  color: var(--lp-gold-deep);
  transform: translateY(-2px);
}
.pill-more {
  border-style: dashed;
  color: var(--lp-gold-deep);
  border-color: var(--lp-gold-line);
}

/* ============ 内置应用（3D 倾斜卡 + 专属色 + CSS 微缩场景） ============ */
.apps {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 18px;
}
.app-card {
  /* --aa = 应用专属色，按 data-a 映射到平台状态/品牌语义 */
  --aa: var(--brand-solid);
  position: relative;
  padding: 16px 16px 20px;
  border-radius: 16px;
  border: 1px solid var(--lp-line);
  background: var(--lp-paper);
  overflow: hidden;
  transform: perspective(760px) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  transition: transform 0.25s ease-out, border-color 0.25s, box-shadow 0.25s;
  transform-style: preserve-3d;
}
.app-card::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: 3px;
  background: var(--aa);
  opacity: 0.85;
}
.app-card:hover {
  border-color: color-mix(in oklch, var(--aa) 55%, transparent);
  box-shadow: 0 20px 44px -20px color-mix(in oklch, var(--aa) 50%, transparent);
}
.app-card[data-a="jade"]  { --aa: var(--brand-solid); }
.app-card[data-a="info"]  { --aa: var(--info-solid); }
.app-card[data-a="violet"]{ --aa: oklch(50% 0.10 285); }
.app-card[data-a="gold"]  { --aa: var(--gold-solid); }
.app-card[data-a="coral"] { --aa: var(--danger-solid); }

.app-head { display: flex; justify-content: flex-end; min-height: 22px; }
.app-tag {
  font-family: ui-monospace, "SF Mono", Menlo, monospace;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--lp-gold-deep);
  border: 1px solid var(--lp-gold-line);
  border-radius: 999px;
  padding: 2px 10px;
  background: color-mix(in oklch, var(--lp-gold) 7%, transparent);
}
.app-card h3 { margin: 14px 0 8px; font-size: 16px; font-weight: 700; color: var(--lp-ink); border: none; }
.app-card p { margin: 0; font-size: 13px; line-height: 1.7; color: var(--lp-text-dim); }

/* ---- 微缩场景（纯 CSS，应用专属色描摹） ---- */
.av {
  position: relative;
  height: 86px;
  border-radius: 12px;
  border: 1px solid var(--lp-line);
  background: var(--lp-bg);
  overflow: hidden;
}
.av-bar {
  position: absolute;
  bottom: 14%;
  width: 9%;
  border-radius: 3px 3px 0 0;
  background: linear-gradient(180deg, color-mix(in oklch, var(--aa) 55%, transparent), var(--aa));
}
.av-line {
  position: absolute;
  left: 8%; right: 8%; bottom: 14%;
  height: 2px;
  background: linear-gradient(90deg, transparent, color-mix(in oklch, var(--aa) 70%, transparent), transparent);
}
.av-bubble {
  position: absolute;
  height: 16px;
  border-radius: 8px;
  background: color-mix(in oklch, var(--aa) 16%, var(--lp-paper));
  border: 1px solid color-mix(in oklch, var(--aa) 35%, transparent);
}
.av-bubble.is-app {
  background: color-mix(in oklch, var(--aa) 26%, var(--lp-paper));
}
.av-slide {
  position: absolute;
  width: 34%;
  height: 58%;
  border-radius: 6px;
  background: color-mix(in oklch, var(--aa) 14%, var(--lp-paper));
  border: 1px solid color-mix(in oklch, var(--aa) 40%, transparent);
}
.av-slide.is-front {
  background: color-mix(in oklch, var(--aa) 26%, var(--lp-paper));
  box-shadow: 0 8px 18px -8px color-mix(in oklch, var(--aa) 55%, transparent);
}
.av-frame {
  position: absolute;
  inset: 12% 18%;
  border-radius: 8px;
  border: 1px solid color-mix(in oklch, var(--aa) 45%, transparent);
  background: color-mix(in oklch, var(--aa) 10%, var(--lp-paper));
  display: grid;
  place-items: center;
}
.av-play {
  width: 0; height: 0;
  border-left: 11px solid var(--aa);
  border-top: 7px solid transparent;
  border-bottom: 7px solid transparent;
  filter: drop-shadow(0 0 6px color-mix(in oklch, var(--aa) 60%, transparent));
}
.av-track {
  position: absolute;
  left: 18%; right: 18%; bottom: 10%;
  height: 4px;
  border-radius: 2px;
  background: var(--lp-line);
  display: flex;
  gap: 3px;
  align-items: center;
  justify-content: center;
}
.av-track i { width: 10%; height: 100%; border-radius: 2px; background: color-mix(in oklch, var(--aa) 30%, transparent); }
.av-track i.is-hot { background: var(--aa); }
.av-canvas {
  position: absolute;
  inset: 12% 14%;
  border-radius: 6px;
  border: 1px dashed color-mix(in oklch, var(--aa) 50%, transparent);
}
.av-canvas i { position: absolute; border-radius: 4px; background: color-mix(in oklch, var(--aa) 22%, transparent); }
.av-canvas .c1 { left: 10%; top: 14%; width: 34%; height: 30%; }
.av-canvas .c2 { right: 12%; top: 22%; width: 22%; height: 44%; }
.av-canvas .c3 { left: 14%; bottom: 12%; width: 52%; height: 26%; }
.av-cursor {
  position: absolute;
  right: 24%; bottom: 20%;
  width: 0; height: 0;
  border-left: 9px solid var(--aa);
  border-bottom: 9px solid transparent;
  filter: drop-shadow(0 2px 4px color-mix(in oklch, var(--aa) 50%, transparent));
}

/* ============ 收尾 CTA ============ */
.final {
  position: relative;
  margin-top: 96px;
  padding: 110px 24px 130px;
  text-align: center;
  overflow: hidden;
  border-top: 1px solid var(--lp-line);
}
.final-glow {
  position: absolute;
  left: 50%; top: -30%;
  width: 720px; height: 720px;
  transform: translateX(-50%);
  background: radial-gradient(circle, oklch(84% 0.11 88 / 0.55), transparent 65%);
  filter: blur(60px);
  pointer-events: none;
}
.final h2 {
  position: relative;
  margin: 0 0 36px;
  font-size: clamp(28px, 4vw, 44px);
  font-weight: 800;
  line-height: 1.25;
  color: var(--lp-ink);
  border: none;
}
.final .hero-actions { justify-content: center; margin-top: 0; position: relative; }

/* ============ 展示编排 ============ */
/* Hero 入场：CSS-only 交错浮入（无 JS 依赖，SSR 首屏即播） */
.hero-copy > * { animation: heroIn 0.7s cubic-bezier(0.22, 1, 0.36, 1) both; }
.hero-copy > :nth-child(2) { animation-delay: 0.08s; }
.hero-copy > :nth-child(3) { animation-delay: 0.16s; }
.hero-copy > :nth-child(4) { animation-delay: 0.24s; }
.hero-copy > :nth-child(5) { animation-delay: 0.32s; }
.hero-visual { animation: heroIn 0.9s cubic-bezier(0.22, 1, 0.36, 1) both 0.18s; }
@keyframes heroIn {
  from { opacity: 0; transform: translate3d(0, 18px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}

/* 滚动浮现：默认可见（禁 JS 安全），进入视口时一次性播放 rise；
 * reduced-motion 由 theme.css 全局兜底压为瞬时 */
.rise.rise-in { animation: riseIn 0.6s cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes riseIn {
  from { opacity: 0; transform: translate3d(0, 22px, 0); }
  to { opacity: 1; transform: none; }
}

/* 叶片流光：每 5.5s 一道金光扫过（签名层的「贵」感——越少越贵） */
.leaf-wrap {
  position: relative;
  border-radius: 50%;
  overflow: hidden;
  animation: leafFloat 6s ease-in-out infinite alternate;
}
.leaf-wrap .leaf {
  position: relative;
  width: 190px;
  display: block;
  filter: drop-shadow(0 14px 32px color-mix(in oklch, var(--gold-solid) 40%, transparent));
}
.leaf-sheen {
  position: absolute;
  inset: -12%;
  background: linear-gradient(100deg, transparent 30%, oklch(97% 0.05 95 / 0.55) 48%, transparent 66%);
  transform: translate3d(-130%, 0, 0);
  animation: leafSheen 5.5s cubic-bezier(0.4, 0, 0.2, 1) infinite 2.2s;
  pointer-events: none;
}
@keyframes leafSheen {
  0% { transform: translate3d(-130%, 0, 0); }
  52%, 100% { transform: translate3d(130%, 0, 0); }
}

/* ============ 动效 ============ */
@keyframes orbFloat {
  from { transform: translate(0, 0) scale(1); }
  to { transform: translate(30px, -24px) scale(1.08); }
}
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}
@keyframes leafFloat {
  from { transform: translateY(10px) rotate(-2deg); }
  to { transform: translateY(-12px) rotate(2.5deg); }
}
@keyframes chipFloat {
  from { transform: translateY(6px); }
  to { transform: translateY(-8px); }
}
@keyframes blink { 50% { opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  .orb, .ring, .leaf-glow, .leaf-wrap, .leaf-sheen, .leaf, .orbit-chip, .pulse-dot, .cursor,
  .rise.rise-in, .hero-copy > *, .hero-visual, .app-card {
    animation: none;
  }
  .app-card { transform: none !important; }
}

/* ============ 响应式 ============ */
@media (max-width: 960px) {
  .hero-inner { grid-template-columns: 1fr; text-align: center; }
  .hero-visual { height: 320px; order: -1; }
  .leaf { width: 150px; }
  .hero-actions, .hero-stats { justify-content: center; }
  .hero-eyebrow { margin: 0 auto; }
  .cards { grid-template-columns: repeat(2, 1fr); }
  .layer { grid-template-columns: 60px 1fr; }
  .layer-desc { grid-column: 2; }
  .apps { grid-template-columns: repeat(2, 1fr); }
  .app-card { transform: none; } /* 小屏关闭 3D 倾斜，防误触滚动抖动 */
}
@media (max-width: 640px) {
  .hero { padding: 72px 20px 88px; }
  .cards { grid-template-columns: 1fr; }
  .hero-stats { gap: 22px; flex-wrap: wrap; }
  .section { padding-top: 64px; }
}
</style>

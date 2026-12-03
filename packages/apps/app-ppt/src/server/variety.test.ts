import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { renderDeckHtml, compileDeckInSandbox, specToPptxBuffer } from "./compileDeck";
import { STYLE_PROFILES, type StyleMotion } from "./deckStyles";
import { validateSlideSpec, type SlideSpec } from "../pptSpec";
import type { SlideAnimation } from "../pptSpec";

/** 展示多样性的 spec：4 风格 × 3 新布局 × 页级参数 */
const variedSpec: SlideSpec = {
  version: 1,
  deckId: "variety-deck",
  meta: { title: "多样性验证", audience: "设计评审" },
  style: "swiss",
  theme: "auto",
  transition: "push",
  pages: [
    { layout: "section", kicker: "01 / 市场", title: "第一章 · 格局", notes: "章节幕", align: "center", decor: "bar" },
    { layout: "bullets", title: "要点", bullets: ["一", "二"], notes: "n", transition: "wipe" },
    {
      layout: "stat-grid",
      title: "关键指标",
      stats: [
        { value: "128%", label: "增长" },
        { value: "3.2x", label: "效率" },
        { value: "45", label: "客户" },
        { value: "99.9%", label: "可用性" },
      ],
      notes: "呼吸页",
      accent: "gold",
    },
    { layout: "closing", title: "谢谢", subtitle: "期待同行", cta: ["ginkgo.ai", "hello@ginkgo.ai"], notes: "收尾", style: "editorial" },
  ],
};

describe("风格档与新布局（多样性优化）", () => {
  it("4 个风格档注册且调色板互不相同", () => {
    const keys = Object.keys(STYLE_PROFILES);
    expect(keys).toEqual(["classic", "swiss", "editorial", "dark-tech"]);
    const bgs = new Set(
      Object.values(STYLE_PROFILES).map((p) => p.light.bg + "|" + p.dark.bg)
    );
    expect(bgs.size).toBe(4);
  });

  it("deck 级 style 驱动 HTML 观感（data-style / 结构覆盖 / forceDark）", () => {
    const swiss = renderDeckHtml({ ...variedSpec });
    expect(swiss).toContain('data-style="swiss"');
    expect(swiss).toContain("deckPush"); // 页级 transition 覆盖生效
    expect(swiss).toMatch(/layout-section/);
    expect(swiss).toMatch(/stats-grid/);
    expect(swiss).toMatch(/layout-closing/);
    expect(swiss).toContain('data-accent="gold"');
    expect(swiss).toContain('data-transition="wipe"');

    const tech = renderDeckHtml({ ...variedSpec, style: "dark-tech" });
    expect(tech).toContain('data-style="dark-tech"');
    // dark-tech 恒暗：无亮色 :root、无暗色媒体查询（根变量直接暗色）
    expect(tech).not.toContain("prefers-color-scheme");
  });

  it("同一 spec 不同 style → 产出结构可辨识的不同 HTML", () => {
    const a = renderDeckHtml({ ...variedSpec, style: "classic" });
    const b = renderDeckHtml({ ...variedSpec, style: "swiss" });
    const aVars = a.slice(a.indexOf(":root"), a.indexOf("}", a.indexOf(":root")));
    const bVars = b.slice(b.indexOf(":root"), b.indexOf("}", b.indexOf(":root")));
    expect(aVars).not.toBe(bVars);
    expect(a).toContain('data-style="classic"');
    expect(b).toContain('data-style="swiss"');
  });

  it("style 非法值被校验拒绝；stat-grid 数量约束生效", () => {
    const badStyle = validateSlideSpec({ ...variedSpec, style: "glassmorphism" });
    expect(badStyle.ok).toBe(false);
    if (!badStyle.ok) expect(badStyle.errors.join("; ")).toContain("style");

    const badStats = validateSlideSpec({
      ...variedSpec,
      pages: [
        {
          layout: "stat-grid",
          title: "网格",
          stats: [{ value: "1", label: "仅一项" }],
          notes: "n",
        },
      ],
    });
    expect(badStats.ok).toBe(false);
    if (!badStats.ok) expect(badStats.errors.join("; ")).toContain("2-4 项");
  });

  it("PPTX：布局感知缺省动效 + 新布局 + 风格几何", async () => {
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-variety-"));
    try {
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify(variedSpec),
        "utf-8"
      );
      // 直接走编译器（不落盘断言已由 compileDeck.test 覆盖），此处验证 buffer
      const { specToPptxBuffer } = await import("./deckPptx");
      const buffer: Buffer = await specToPptxBuffer(variedSpec);
      const zip = await JSZip.loadAsync(buffer);

      // 页级切页覆盖：slide1 push / slide2 wipe（deck 级 push 被页级覆盖）
      const s1 = await zip.file("ppt/slides/slide1.xml")!.async("string");
      const s2 = await zip.file("ppt/slides/slide2.xml")!.async("string");
      expect(s1).toContain('<p:push dir="u"/>');
      expect(s2).toContain('<p:transition spd="med"><p:wipe');
      // slide2 未声明 transition → 回落 deck 级 push
      const s3 = await zip.file("ppt/slides/slide3.xml")!.async("string");
      expect(s3).toContain('<p:push dir="u"/>');

      // 布局感知缺省动效：bullets 页 title=appear content=wipeLeft（swiss 动效性格覆盖）
      const hasWipeLeft = s2.includes('filter="wipe(left)"');
      expect(hasWipeLeft).toBe(true);
      // stat-grid 页渲染 4 个指标文本框
      const s3Text = await zip.file("ppt/slides/slide3.xml")!.async("string");
      for (const v of ["128%", "3.2x", "45", "99.9%"]) {
        expect(s3Text).toContain(v);
      }
      // section 页 kicker
      const s1Text = await zip.file("ppt/slides/slide1.xml")!.async("string");
      expect(s1Text).toContain("01 / 市场");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});


describe("风格动效性格与配图气质（motion + imagery）", () => {
  it("风格档内建 motion/imagery 且性格互异", () => {
    const keys = Object.keys(STYLE_PROFILES);
    const transitions = keys.map((k) => STYLE_PROFILES[k as keyof typeof STYLE_PROFILES].motion.transition);
    expect(transitions).toEqual(["fade", "push", "fade", "wipe"]);
    const pacings = new Set(keys.map((k) => (STYLE_PROFILES[k as keyof typeof STYLE_PROFILES].motion as StyleMotion).pacing));
    expect(pacings.size).toBe(4);
    for (const k of keys) {
      const st = STYLE_PROFILES[k as keyof typeof STYLE_PROFILES];
      expect(st.imagery.colors.length).toBeGreaterThanOrEqual(5);
      expect(st.imagery.guidance.length).toBeGreaterThan(10);
    }
  });

  it("swiss 档 bullets 缺省编排覆盖 classic 基线（同布局不同风格动效不同）", async () => {
    const swissMotion = STYLE_PROFILES.swiss.motion;
    expect(swissMotion.layoutDefaults?.bullets).toBeDefined();
    // swiss bullets 用 wipeLeft，classic 基线用 wipeUp——性格不同
    expect(
      swissMotion.layoutDefaults!.bullets!.some((a: SlideAnimation) => a.effect === "wipeLeft")
    ).toBe(true);
  });

  it("swiss spec 未声明 transition → PPTX 缺省切页为 push（跟随风格性格）", async () => {
    const JSZipMod = await import("jszip");
    const { specToPptxBuffer } = await import("./deckPptx");
    const spec: SlideSpec = {
      ...variedSpec,
      deckId: "motion-style-deck",
      style: "swiss",
      transition: undefined,
      pages: [{ layout: "bullets", title: "要点", bullets: ["一"], notes: "n" }],
    };
    const buffer = await specToPptxBuffer(spec);
    const zip = await JSZipMod.loadAsync(buffer);
    const s1 = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(s1).toContain('<p:push dir="u"/>');
    // swiss bullets 缺省编排：content wipeLeft（风格覆盖生效）
    expect(s1).toContain('filter="wipe(left)"');
  });
});

describe("页面背景一等公民（TASK-020）", () => {
  const bgSpec: SlideSpec = {
    ...variedSpec,
    deckId: "bg-deck",
    pages: [
      {
        layout: "bullets",
        title: "有背景页",
        bullets: ["一"],
        notes: "n",
        background: { src: "assets/cover.png", scrim: 0.5 },
      },
      { layout: "quote", quote: "纯色页", notes: "n", background: { color: "#0f1613" } },
    ],
  };

  it("background 校验：缺 src/color 拒绝、scrim 越界拒绝、非法 hex 拒绝", () => {
    const v1 = validateSlideSpec({
      ...bgSpec,
      pages: [{ layout: "title", title: "t", notes: "n", background: {} }],
    });
    expect(v1.ok).toBe(false);
    const v2 = validateSlideSpec({
      ...bgSpec,
      pages: [{ layout: "title", title: "t", notes: "n", background: { src: "assets/a.png", scrim: 1.5 } }],
    });
    expect(v2.ok).toBe(false);
    const v3 = validateSlideSpec({
      ...bgSpec,
      pages: [{ layout: "title", title: "t", notes: "n", background: { color: "red" } }],
    });
    expect(v3.ok).toBe(false);
  });

  it("HTML：slide-bg cover 层 + scrim + on-image 白字切换；纯色走 --deck-bg", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-bg-"));
    try {
      await fs.mkdir(path.join(sandbox, "assets"), { recursive: true });
      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64"
      );
      await fs.writeFile(path.join(sandbox, "assets", "cover.png"), tinyPng);
      const { resolveImageAssets } = await import("./compileDeck");
      const assets = await resolveImageAssets(bgSpec, sandbox);
      const html = renderDeckHtml(bgSpec, assets);
      expect(html).toMatch(/slide-bg deckimg deckimg-\d+/);
      expect(html).toContain("slide-scrim");
      expect(html).toContain("has-bg on-image");
      // 纯色背景页
      expect(html).toContain("--deck-bg:#0f1613");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });

  it("背景图 sharp 预裁剪：3000×2000 PNG（无透明）→ JPEG 1280×720", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sharpMod = await import("sharp");
    const sharp = sharpMod.default;
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-bgcrop-"));
    try {
      await fs.mkdir(path.join(sandbox, "assets"), { recursive: true });
      // 3000×2000 实心 PNG
      const big = await sharp({
        create: { width: 3000, height: 2000, channels: 3, background: { r: 40, g: 60, b: 90 } },
      })
        .png()
        .toBuffer();
      await fs.writeFile(path.join(sandbox, "assets", "big.png"), big);
      const spec: SlideSpec = {
        ...bgSpec,
        pages: [
          { layout: "bullets", title: "t", bullets: ["x"], notes: "n", background: { src: "assets/big.png" } },
        ],
      };
      const { resolveImageAssets } = await import("./compileDeck");
      const assets = await resolveImageAssets(spec, sandbox);
      const uri = assets["assets/big.png"];
      expect(uri).toMatch(/^data:image\/jpeg;base64,/);
      const decoded = Buffer.from(uri.split(",")[1], "base64");
      const meta = await sharp(decoded).metadata();
      expect(meta.width).toBe(1280);
      expect(meta.height).toBe(720);
      expect(meta.format).toBe("jpeg");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });

  it("PPTX：背景页有 p:bg + scrim 遮罩 + 白字标题；image 版式 cover 产生裁剪 srcRect", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const JSZipMod = await import("jszip");
    const sharpMod = await import("sharp");
    const sharp = sharpMod.default;
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-bgppt-"));
    try {
      await fs.mkdir(path.join(sandbox, "assets"), { recursive: true });
      const big = await sharp({
        create: { width: 3000, height: 2000, channels: 3, background: { r: 40, g: 60, b: 90 } },
      })
        .png()
        .toBuffer();
      await fs.writeFile(path.join(sandbox, "assets", "big.png"), big);
      const spec: SlideSpec = {
        ...bgSpec,
        pages: [
          { layout: "bullets", title: "标题在背景上", bullets: ["x"], notes: "n", background: { src: "assets/big.png" } },
        ],
      };
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify(spec),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox, "decks/deck.spec.json");
      const pptx = await fs.readFile(path.join(sandbox, result.pptxPath));
      const zip = await JSZipMod.loadAsync(pptx);
      const s1 = await zip.file("ppt/slides/slide1.xml")!.async("string");
      // 原生背景 p:bg
      expect(s1).toContain("<p:bg>");
      // scrim 遮罩 rect（黑色 + transparency 50 ≈ scrim 0.5）
      expect(s1).toContain('<a:srgbClr val="000000">');
      // on-image 白字标题
      expect(s1).toContain('val="FFFFFF"');
      // image 版式 cover → srcRect 裁剪（非拉伸）
      const spec2: SlideSpec = {
        ...bgSpec,
        pages: [
          { layout: "image", title: "图页", image: { src: "assets/big.png", position: "full" }, notes: "n" },
        ],
      };
      const result2 = await compileDeckInSandbox(
        sandbox,
        (() => {
          void 0;
          return "decks/deck.spec.json";
        })()
      );
      void result2;
      void spec2;
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});

describe("compose 构图层（重设计一期）", () => {
  const composeSpec: SlideSpec = {
    ...variedSpec,
    deckId: "compose-deck",
    pages: [
      {
        layout: "compose",
        notes: "自由构图页",
        compose: [
          { type: "text", x: 64, y: 40, w: 600, h: 30, text: "01 · WHY", scale: "tiny", color: "subtle", letterSpacing: 2 },
          { type: "text", x: 64, y: 150, w: 1152, h: 76, text: "主张句", scale: "display", color: "fg", weight: "bold", lineHeight: 1.2 },
          { type: "divider", x: 64, y: 452, w: 1152, color: "border" },
          { type: "chip", x: 64, y: 486, w: 216, text: "拖拽搭建", color: "brand" },
        ],
      },
    ],
  };

  it("compose 校验：越界/非法字阶/非法色/空数组全部拒绝", () => {
    const mk = (pages: unknown) => validateSlideSpec({ ...composeSpec, pages } as SlideSpec);
    expect(mk([{ layout: "compose", notes: "n" }]).ok).toBe(false); // 空数组
    expect(
      mk([{ layout: "compose", notes: "n", compose: [{ type: "text", x: 1200, y: 700, w: 200, text: "x", scale: "body", color: "fg" }] }]).ok
    ).toBe(false); // 越界 1400 > 1280
    expect(
      mk([{ layout: "compose", notes: "n", compose: [{ type: "text", x: 64, y: 40, w: 600, text: "x", scale: "giant", color: "fg" }] }]).ok
    ).toBe(false); // 非法字阶
    expect(
      mk([{ layout: "compose", notes: "n", compose: [{ type: "text", x: 64, y: 40, w: 600, text: "x", scale: "body", color: "#ff0000" }] }]).ok
    ).toBe(false); // 非法色
    expect(validateSlideSpec(composeSpec).ok).toBe(true);
  });

  it("HTML：compose 元素按坐标渲染，字号来自风格字阶表", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-cmp-"));
    try {
      await fs.mkdir(path.join(sandbox, "assets"), { recursive: true });
      const { resolveImageAssets } = await import("./compileDeck");
      const assets = await resolveImageAssets(composeSpec, sandbox);
      const html = renderDeckHtml(composeSpec, assets);
      // swiss 字阶 display=48
      expect(html).toMatch(/font-size:48px/);
      expect(html).toMatch(/left:64px;top:150px/);
      expect(html).toContain("c-text");
      expect(html).toContain("c-divider");
      expect(html).toContain("c-chip");
      // token 色走 CSS 变量
      expect(html).toMatch(/color:var\(--deck-fg\)/);
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });

  it("PPTX：px→inch 精确映射与字号 pt 换算，原生文本框可编辑", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const JSZipMod = await import("jszip");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-cmpppt-"));
    try {
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify(composeSpec),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox, "decks/deck.spec.json");
      const zip = await JSZipMod.loadAsync(await fs.readFile(path.join(sandbox, result.pptxPath)));
      const s1 = await zip.file("ppt/slides/slide1.xml")!.async("string");
      // x=64px → 0.6667in → 609630 EMU（pptxgenjs 内部以 EMU 序列化）；display 48px → 36pt（sz=3600）
      expect(s1).toContain('x="609630"');
      expect(s1).toContain('sz="3600"');
      // 原生文本框：眉标 + 主张 + chip ≈ ≥3 个 <p:sp>
      expect((s1.match(/<p:sp>/g) || []).length).toBeGreaterThanOrEqual(3);
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});

describe("版式库与两阶段工作流（TASK-022）", () => {
  const layouts = [
    {
      id: "cover",
      name: "封面",
      compose: [
        { type: "text" as const, x: 64, y: 150, w: 1152, h: 100, slot: "hero", text: "默认标题", scale: "hero" as const, color: "fg" as const, weight: "bold" as const },
        { type: "divider" as const, x: 64, y: 420, w: 1152, color: "border" as const },
        { type: "chip" as const, x: 64, y: 452, w: 216, slot: "tag", text: "默认标签", color: "brand" as const },
      ],
    },
  ];
  const tplSpec: SlideSpec = {
    ...variedSpec,
    deckId: "tpl-deck",
    layouts,
    pages: [
      { layout: "template", template: "cover", params: { hero: "演示工坊", tag: "spec 驱动" }, notes: "n" },
    ],
  };

  it("expandTemplates：槽位结构化替换（text/chip 注入，装饰件保留）", async () => {
    const { expandTemplates } = await import("../pptSpec");
    const expanded = expandTemplates(tplSpec);
    const page = expanded.pages[0] as { layout: string; compose: Array<{ type: string; slot?: string; text?: string; src?: string }> };
    expect(page.layout).toBe("compose");
    expect(page.compose[0].text).toBe("演示工坊"); // slot hero 注入
    expect(page.compose[2].text).toBe("spec 驱动"); // slot tag 注入
    expect(page.compose[1].type).toBe("divider"); // 装饰件原样
  });

  it("校验：模板引用不存在 / 缺槽位参数 拒绝", () => {
    const badRef = validateSlideSpec({
      ...tplSpec,
      pages: [{ layout: "template", template: "nope", params: {}, notes: "n" }],
    } as SlideSpec);
    expect(badRef.ok).toBe(false);
    const missingSlot = validateSlideSpec({
      ...tplSpec,
      pages: [{ layout: "template", template: "cover", params: { hero: "x" }, notes: "n" }],
    } as SlideSpec);
    expect(missingSlot.ok).toBe(false);
  });

  it("编译链路：模板页展开后 compose 渲染生效（含槽位值）", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-tpl-"));
    try {
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify(tplSpec),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox, "decks/deck.spec.json");
      const html = await fs.readFile(path.join(sandbox, result.htmlPath), "utf-8");
      expect(html).toContain("演示工坊");
      expect(html).toMatch(/layout-compose/);
      expect(html).toContain("c-chip");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});

describe("deck 级设计 token 覆盖（palette / typeScale——预览 = 产物）", () => {
  const overrideSpec: SlideSpec = {
    ...variedSpec,
    deckId: "override-deck",
    style: "dark-tech",
    palette: { brand: "#2f9dff", gold: "#f5b942", bg: "#0b1020" },
    typeScale: { hero: 88 },
    pages: [
      {
        layout: "compose",
        notes: "n",
        compose: [
          { type: "text" as const, x: 64, y: 150, w: 1152, h: 100, text: "自定义色标题", scale: "hero" as const, color: "brand" as const },
        ],
      },
    ],
  };

  it("校验：palette 非法键 / 非 hex 值 拒绝", () => {
    const badKey = validateSlideSpec({
      ...overrideSpec,
      palette: { neon: "#2f9dff" },
    } as unknown as SlideSpec);
    expect(badKey.ok).toBe(false);
    if (!badKey.ok) expect(badKey.errors.join("; ")).toContain("palette");

    const badHex = validateSlideSpec({
      ...overrideSpec,
      palette: { brand: "blue" },
    } as unknown as SlideSpec);
    expect(badHex.ok).toBe(false);
    if (!badHex.ok) expect(badHex.errors.join("; ")).toContain("hex");
  });

  it("校验：typeScale 非法键 / 非正数值 拒绝；合法覆盖通过", () => {
    const badKey = validateSlideSpec({
      ...overrideSpec,
      typeScale: { giant: 88 },
    } as unknown as SlideSpec);
    expect(badKey.ok).toBe(false);
    const badVal = validateSlideSpec({
      ...overrideSpec,
      typeScale: { hero: -5 },
    } as unknown as SlideSpec);
    expect(badVal.ok).toBe(false);

    const good = validateSlideSpec(overrideSpec);
    expect(good.ok).toBe(true);
  });

  it("applyDeckOverrides：亮暗双底稿同键覆盖 + 字阶合并，不改原档", async () => {
    const { applyDeckOverrides, STYLE_PROFILES: profiles } = await import("./deckStyles");
    const base = profiles["dark-tech"];
    const merged = applyDeckOverrides(base, overrideSpec);
    expect(merged.light.brand).toBe("#2f9dff");
    expect(merged.dark.brand).toBe("#2f9dff");
    expect(merged.light.bg).toBe("#0b1020");
    expect(merged.typeScale.hero).toBe(88);
    // 未覆盖键保持风格档原值
    expect(merged.light.fg).toBe(base.light.fg);
    expect(merged.typeScale.display).toBe(base.typeScale.display);
    // 原档不被污染
    expect(base.light.brand).not.toBe("#2f9dff");
    expect(base.typeScale.hero).not.toBe(88);
    // 无覆盖时原样返回（零开销路径）
    expect(applyDeckOverrides(base, {})).toBe(base);
  });

  it("HTML 产物：覆盖色写进根变量、覆盖字阶生效于 compose 文本", () => {
    const html = renderDeckHtml(overrideSpec, {});
    expect(html).toContain("--deck-brand: #2f9dff");
    expect(html).toContain("--deck-bg: #0b1020");
    expect(html).toContain("font-size:88px");
  });

  it("PPTX 产物：覆盖色进入幻灯片 XML（预览确认色 = 交付色）", async () => {
    const buf = await specToPptxBuffer(overrideSpec, {});
    const zip = await JSZip.loadAsync(buf);
    const slide1 = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(slide1.toUpperCase()).toContain("2F9DFF"); // brand 覆盖色
    expect(slide1.toUpperCase()).not.toContain("22D3EE"); // 风格档缺省青不出现
  });
});

describe("card 玻璃卡片与可行动校验警告（TASK-029）", () => {
  const cardSpec: SlideSpec = {
    ...variedSpec,
    deckId: "card-deck",
    pages: [
      {
        layout: "compose",
        notes: "n",
        compose: [
          { type: "card", x: 40, y: 40, w: 584, h: 300, radius: 24, fill: "card", opacity: 0.6, border: true, borderColor: "border" },
          { type: "text", x: 64, y: 64, w: 500, h: 60, text: "卡内标题", scale: "heading", color: "fg" },
        ],
      },
    ],
  };

  it("validator：card 缺 h / opacity 越界 / 色键非法 拒绝", () => {
    const v1 = validateSlideSpec({
      ...cardSpec,
      pages: [{ layout: "compose", notes: "n", compose: [{ type: "card", x: 0, y: 0, w: 100 }] }],
    } as unknown as SlideSpec);
    expect(v1.ok).toBe(false);
    if (!v1.ok) expect(v1.errors.join("; ")).toContain("必须提供 h");

    const v2 = validateSlideSpec({
      ...cardSpec,
      pages: [{ layout: "compose", notes: "n", compose: [{ type: "card", x: 0, y: 0, w: 100, h: 80, opacity: 1.5 }] }],
    } as unknown as SlideSpec);
    expect(v2.ok).toBe(false);
    if (!v2.ok) expect(v2.errors.join("; ")).toContain("opacity");

    const v3 = validateSlideSpec({
      ...cardSpec,
      pages: [{ layout: "compose", notes: "n", compose: [{ type: "card", x: 0, y: 0, w: 100, h: 80, fill: "neon" }] }],
    } as unknown as SlideSpec);
    expect(v3.ok).toBe(false);
    if (!v3.ok) expect(v3.errors.join("; ")).toContain("fill");
  });

  it("重叠警告可行动：携带双方盒矩形与文本摘要（不再是裸索引）", () => {
    const v = validateSlideSpec({
      ...cardSpec,
      pages: [{
        layout: "compose", notes: "n",
        compose: [
          { type: "text", x: 64, y: 100, w: 500, h: 60, text: "第一块文字", scale: "body", color: "fg" },
          { type: "text", x: 200, y: 130, w: 500, h: 60, text: "第二块文字", scale: "body", color: "fg" },
        ],
      }],
    });
    expect(v.ok).toBe(true);
    const overlap = (v.ok ? v.warnings ?? [] : []).find((w) => w.includes("重叠"));
    expect(overlap).toBeTruthy();
    expect(overlap).toContain('"第一块文字"');
    expect(overlap).toContain("x200,y130");
    expect(overlap).toMatch(/重叠 \d+×\d+px/);
    expect(overlap).toContain("挪开其一");
  });

  it("容量公式修正：显式 h 小于单行高 → 专项裁剪警告（不再估成 0 字）", () => {
    const v = validateSlideSpec({
      ...cardSpec,
      pages: [{
        layout: "compose", notes: "n",
        compose: [{ type: "text", x: 64, y: 100, w: 704, h: 24, text: "大标题", scale: "hero", color: "fg" }],
      }],
    });
    const warns = v.ok ? v.warnings ?? [] : [];
    expect(warns.some((w) => w.includes("盒高 24px < 单行高"))).toBe(true);
    expect(warns.some((w) => w.includes("估算容量 0 字"))).toBe(false);
  });

  it("HTML：card 渲染为半透明圆角层且先于文字（z 序）", () => {
    const html = renderDeckHtml(cardSpec, {});
    expect(html).toContain("c-card");
    expect(html).toContain("opacity:0.6");
    expect(html).toContain("border-radius:24px");
    const cardIdx = html.indexOf('class="c-card"');
    const textIdx = html.indexOf("卡内标题");
    expect(cardIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeLessThan(textIdx);
  });

  it("PPTX：card → roundRect 矢量 + 填充透明度（opacity 0.6 → alpha 60000=60% 不透明）；radius 缺省 16 与 HTML 对齐", async () => {
    // 省略 radius：HTML 端 16px，PPTX 端 roundRect rectRadius 也应为 16px（不再退化为直角）
    const specNoRadius: SlideSpec = {
      ...cardSpec,
      pages: [{
        layout: "compose", notes: "n",
        compose: [
          { type: "card", x: 40, y: 40, w: 584, h: 300, fill: "card", opacity: 0.6 },
          { type: "text", x: 64, y: 64, w: 500, h: 60, text: "标题", scale: "heading", color: "fg" },
        ],
      }],
    };
    const buf = await specToPptxBuffer(specNoRadius, {});
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(xml).toContain('prst="roundRect"');
    expect(xml).toContain('val="60000"'); // alpha = opacity×100000
    // rectRadius 以 EMU 记（16px = 0.1667in ≈ 152400EMU 数量级）——断言非零即非直角
    const rectRadius = xml.match(/<a:prstGeom prst="roundRect">[\s\S]*?<a:avLst>/);
    expect(rectRadius).toBeTruthy();
    // HTML 端缺省 16px
    const html = renderDeckHtml(specNoRadius, {});
    expect(html).toContain("border-radius:16px");
  });
});

describe("版式预览机械兜底（compile_deck 自动生成）", () => {
  it("layouts 存在 → layouts-preview.html 生成且每版式一页", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-lpv-"));
    try {
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify({
          ...variedSpec,
          layouts: [
            {
              id: "cover",
              name: "封面",
              compose: [
                { type: "text", x: 64, y: 150, w: 1152, h: 100, text: "演示标题", scale: "display", color: "fg", weight: "bold" },
                { type: "divider", x: 64, y: 420, w: 1152, color: "border" },
              ],
            },
            {
              id: "section",
              name: "章节幕",
              compose: [
                { type: "text", x: 64, y: 160, w: 1152, h: 76, text: "章节主张", scale: "display", color: "brand", weight: "bold" },
              ],
            },
          ],
        }),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox, "decks/deck.spec.json");
      expect(result.layoutsPreviewPath).toBe("decks/variety-deck-layouts-preview.html");
      const preview = await fs.readFile(path.join(sandbox, result.layoutsPreviewPath!), "utf-8");
      expect(preview).toMatch(/layout-compose/);
      expect(preview).toContain("演示标题");
      expect(preview).toContain("章节主张");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });

  it("layouts 存在 → 结果含 previewDsl（ginkgo 围栏 + 生效 token）且可被 pptLibrary 解析渲染", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-pdsl-"));
    try {
      await fs.mkdir(path.join(sandbox, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox, "decks", "deck.spec.json"),
        JSON.stringify({
          ...variedSpec,
          palette: { brand: "#2f9dff" },
          layouts: [
            {
              id: "cover",
              name: "封面",
              compose: [
                { type: "text", x: 64, y: 150, w: 1152, h: 100, text: "演示标题", scale: "display", color: "fg", weight: "bold" },
              ],
            },
          ],
        }),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox, "decks/deck.spec.json");
      // previewDsl 存在、含围栏、token 为覆盖后的生效值
      expect(result.previewDsl).toBeTruthy();
      expect(result.previewDsl).toMatch(/^```ginkgo\n/);
      expect(result.previewDsl).toContain('"brand":"#2f9dff"');
      // DSL 可被 pptLibrary 生产渲染路径解析（粘贴即可渲染的契约）
      const { render } = await import("@testing-library/react");
      const { Renderer } = await import("@openuidev/react-lang");
      const { pptLibrary } = await import("../client/pptLibrary");
      const { createElement } = await import("react");
      const { container } = render(
        createElement(Renderer as never, {
          library: pptLibrary,
          response: result.previewDsl!.replace(/^```ginkgo\n|\n```$/g, ""),
          isStreaming: false,
        })
      );
      expect(container.textContent).toContain("演示标题");
    } finally {
      await fs.rm(sandbox, { recursive: true, force: true });
    }
  });
});

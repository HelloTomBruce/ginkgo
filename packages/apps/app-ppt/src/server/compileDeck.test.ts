import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import {
  compileDeckInSandbox,
  renderDeckHtml,
  specToPptxBuffer,
} from "./compileDeck";
import { validateSlideSpec, type SlideSpec } from "../pptSpec";

/** 覆盖全部 6 种布局的合法 spec（编译器金标本） */
const fullSpec: SlideSpec = {
  version: 1,
  deckId: "golden-deck",
  meta: { title: "金标演示", author: "Ginkgo", audience: "平台工程师" },
  theme: "auto",
  pages: [
    { layout: "title", title: "金标演示", subtitle: "六布局全覆盖", notes: "开场 30 秒" },
    { layout: "bullets", title: "要点页", bullets: ["第一点", "第二点", "第三点"], notes: "每点 20 秒" },
    {
      layout: "two-col",
      title: "双栏对比",
      columns: [
        { heading: "方案 A", bullets: ["快", "省"] },
        { heading: "方案 B", bullets: ["稳", "重"] },
      ],
      notes: "权衡讲 1 分钟",
    },
    { layout: "quote", quote: "界面只是状态投影", attribution: "演示工坊", notes: "金句停顿" },
    { layout: "big-number", number: "128%", caption: "效率提升", notes: "数据来源口头说明" },
    {
      layout: "chart",
      title: "增长曲线",
      chart: { type: "bar", labels: ["Q1", "Q2", "Q3"], values: [10, 25, 40] },
      notes: "逐季解读",
    },
  ],
};

describe("compileDeck 确定性编译器", () => {
  let sandboxDir: string;

  beforeAll(async () => {
    sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-compile-"));
    await fs.mkdir(path.join(sandboxDir, "decks"), { recursive: true });
    await fs.writeFile(
      path.join(sandboxDir, "decks", "deck.spec.json"),
      JSON.stringify(fullSpec),
      "utf-8"
    );
  });

  afterAll(async () => {
    await fs.rm(sandboxDir, { recursive: true, force: true });
  });

  it("合法 spec 经 compile_deck 产出 html + pptx 三件套", async () => {
    const result = await compileDeckInSandbox(sandboxDir, "decks/deck.spec.json");

    expect(result.success).toBe(true);
    expect(result.deckId).toBe("golden-deck");
    expect(result.htmlPath).toBe("decks/golden-deck.html");
    expect(result.pptxPath).toBe("decks/golden-deck.pptx");
    expect(result.pageCount).toBe(6);

    const html = await fs.readFile(path.join(sandboxDir, result.htmlPath), "utf-8");
    const pptx = await fs.readFile(path.join(sandboxDir, result.pptxPath));
    expect(html.length).toBeGreaterThan(1000);
    expect(pptx.length).toBeGreaterThan(1000);
    // 工作流阶段投影随编译结果返回：无 layouts 的单稿编译后产物新鲜 → deliverable（闭环可达）
    expect(result.workflow).toBeDefined();
    expect(result.workflow.stage).toBe("deliverable");
    expect(result.workflow.artifacts.html).toBe(true);
    expect(result.workflow.artifacts.fresh).toBe(true);
    expect(result.workflow.nextAction.length).toBeGreaterThan(0);
  });

  it("HTML 产物为自包含横向翻页 deck（六布局渲染、翻页脚本、无外链）", async () => {
    const html = renderDeckHtml(fullSpec);

    expect(html).toContain('id="canvas"');
    // 确定性居中（小视口 iframe 下 grid place-items 会偏移裁切，见 workbench 实测）
    expect(html).toContain("translate(-50%, -50%) scale(");
    expect(html).toMatch(/layout-title/);
    expect(html).toMatch(/layout-bullets/);
    expect(html).toMatch(/layout-two-col/);
    expect(html).toMatch(/layout-quote/);
    expect(html).toMatch(/layout-big-number/);
    expect(html).toMatch(/layout-chart/);
    expect(html).toContain("data-notes=");
    expect(html).toContain("prefers-color-scheme: dark");
    // 自包含：不引外部脚本/样式/图片
    expect(html).not.toMatch(/src="https?:\/\//);
    expect(html).not.toMatch(/href="https?:\/\//);
    // 文本转义：无未转义裸注入面
    expect(html).toContain("金标演示");
  });

  it("HTML 产物取色走主题变量表（调色板收敛于 THEMES，禁止散点硬编码）", () => {
    // theme:dark：仅暗色根变量（与 PPTX/previewDsl 同规则），不散落亮色或媒体查询
    const darkHtml = renderDeckHtml({ ...fullSpec, theme: "dark" });
    const darkStyle = darkHtml.slice(darkHtml.indexOf("<style>"), darkHtml.indexOf("</style>"));
    expect(darkStyle).toContain("--deck-brand: #2dd4bf");
    expect(darkStyle).not.toContain("#0d9488");
    expect(darkHtml).not.toContain("prefers-color-scheme");

    // theme:auto：亮色根变量 + 暗色媒体查询双套
    const autoHtml = renderDeckHtml({ ...fullSpec, theme: "auto" });
    const autoStyle = autoHtml.slice(autoHtml.indexOf("<style>"), autoHtml.indexOf("</style>"));
    expect(autoStyle).toContain("--deck-brand: #0d9488");
    expect(autoStyle).toContain("--deck-brand: #2dd4bf");
    expect(autoHtml).toContain("prefers-color-scheme");
  });

  it("PPTX 产物为合法 zip（[Content_Types].xml + slides + notesSlides）", async () => {
    const buffer = await specToPptxBuffer(fullSpec);
    expect(buffer.subarray(0, 2).toString("latin1")).toBe("PK");

    const zip = await JSZip.loadAsync(buffer);
    expect(zip.file("[Content_Types].xml")).toBeTruthy();
    expect(zip.file("ppt/presentation.xml")).toBeTruthy();
    expect(zip.file("ppt/slides/slide1.xml")).toBeTruthy();
    expect(zip.file("ppt/slides/slide6.xml")).toBeTruthy();
    // 演讲者备注每页必配（spec 校验强制，编译器落 notesSlides）
    expect(zip.file("ppt/notesSlides/notesSlide1.xml")).toBeTruthy();
    expect(zip.file("ppt/notesSlides/notesSlide6.xml")).toBeTruthy();

    // 切页动效：缺省 fade → 每页注入 <p:transition>（WPS/PowerPoint 标准节点）
    for (let i = 1; i <= 6; i++) {
      const xml = await zip.file(`ppt/slides/slide${i}.xml`)!.async("string");
      expect(xml).toContain('<p:transition spd="med"><p:fade/></p:transition>');
    }
  });

  it("切页动效按 spec.transition 注入（push 映射 / none 不注入）", async () => {
    const pushBuffer = await specToPptxBuffer({ ...fullSpec, transition: "push" });
    const pushZip = await JSZip.loadAsync(pushBuffer);
    const pushXml = await pushZip.file("ppt/slides/slide1.xml")!.async("string");
    expect(pushXml).toContain('<p:push dir="u"/>');

    const noneBuffer = await specToPptxBuffer({ ...fullSpec, transition: "none" });
    const noneZip = await JSZip.loadAsync(noneBuffer);
    const noneXml = await noneZip.file("ppt/slides/slide1.xml")!.async("string");
    expect(noneXml).not.toContain("<p:transition");
  });

  it("transition 非法值被校验拒绝", () => {
    const verdict = validateSlideSpec({
      ...fullSpec,
      transition: "rotate-3d",
    });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.errors.join("; ")).toContain("transition");
    }
  });

  it("配图：spec.image 引用沙箱图片 → HTML 内联 dataURI + PPTX media 嵌入", async () => {
    // 1x1 红色 PNG（最小合法位图）
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    const sandbox2 = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-img-"));
    try {
      await fs.mkdir(path.join(sandbox2, "assets"), { recursive: true });
      await fs.mkdir(path.join(sandbox2, "decks"), { recursive: true });
      await fs.writeFile(path.join(sandbox2, "assets", "cover.png"), tinyPng);
      const imgSpec: SlideSpec = {
        ...fullSpec,
        deckId: "img-deck",
        pages: [
          {
            layout: "image",
            title: "配图页",
            image: { src: "assets/cover.png", caption: "封面图", position: "right" },
            notes: "图示",
          },
          { layout: "title", title: "完", notes: "收" },
        ],
      };
      await fs.writeFile(
        path.join(sandbox2, "decks", "deck.spec.json"),
        JSON.stringify(imgSpec),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox2, "decks/deck.spec.json");
      expect(result.success).toBe(true);

      const html = await fs.readFile(path.join(sandbox2, result.htmlPath), "utf-8");
      expect(html).toContain("data:image/png;base64,");
      expect(html).toMatch(/layout-image/);

      const pptx = await fs.readFile(path.join(sandbox2, result.pptxPath));
      const zip = await JSZip.loadAsync(pptx);
      const media = Object.keys(zip.files).filter((n) => n.startsWith("ppt/media/"));
      expect(media.length).toBeGreaterThan(0);
    } finally {
      await fs.rm(sandbox2, { recursive: true, force: true });
    }
  });

  it("同一图片跨页复用 → HTML 只内联一次（配图去重）", async () => {
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    const sandbox4 = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-dedup-"));
    try {
      await fs.mkdir(path.join(sandbox4, "assets"), { recursive: true });
      await fs.mkdir(path.join(sandbox4, "decks"), { recursive: true });
      await fs.writeFile(path.join(sandbox4, "assets", "bg.png"), tinyPng);
      // 同一张图被 6 个页面引用（如背景图场景）
      const pages = Array.from({ length: 6 }, (_, i) => ({
        layout: "image" as const,
        title: `页 ${i + 1}`,
        image: { src: "assets/bg.png", position: "full" as const },
        notes: "n",
      }));
      await fs.writeFile(
        path.join(sandbox4, "decks", "deck.spec.json"),
        JSON.stringify({ ...fullSpec, deckId: "dedup", pages }),
        "utf-8"
      );
      const result = await compileDeckInSandbox(sandbox4, "decks/deck.spec.json");
      const html = await fs.readFile(path.join(sandbox4, result.htmlPath), "utf-8");
      // dataURI 只出现一次（不再逐页复制）
      const count = html.split("data:image/png;base64,").length - 1;
      expect(count).toBe(1);
      // 页面用 deckimg class 引用
      expect(html).toMatch(/deckimg-0/);
    } finally {
      await fs.rm(sandbox4, { recursive: true, force: true });
    }
  });

  it("配图缺失/越界给出可自修的错误提示", async () => {
    const sandbox3 = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-imgmiss-"));
    try {
      await fs.mkdir(path.join(sandbox3, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandbox3, "decks", "deck.spec.json"),
        JSON.stringify({
          ...fullSpec,
          deckId: "miss",
          pages: [
            {
              layout: "image",
              title: "缺图页",
              image: { src: "assets/ghost.png", caption: "x" },
              notes: "n",
            },
          ],
        }),
        "utf-8"
      );
      await expect(
        compileDeckInSandbox(sandbox3, "decks/deck.spec.json")
      ).rejects.toThrow(/配图不存在.*run_command/);

      await expect(
        compileDeckInSandbox(sandbox3, "../escape.json")
      ).rejects.toThrow();
    } finally {
      await fs.rm(sandbox3, { recursive: true, force: true });
    }
  });

  it("元素入场动画：timing 树生成 + spid 语义映射 + bldLst", async () => {
    const specWithAnim: SlideSpec = {
      ...fullSpec,
      pages: [
        {
          layout: "bullets",
          title: "动画要点页",
          bullets: ["第一", "第二"],
          notes: "备注",
          animations: [
            { target: "title", effect: "fade", trigger: "onClick" },
            { target: "content", effect: "wipeUp", trigger: "afterPrevious", delayMs: 120 },
            { target: "content", effect: "flyLeft", trigger: "withPrevious" },
          ],
        },
        { layout: "title", title: "静态页", notes: "无动画" },
      ],
    };
    const buffer = await specToPptxBuffer(specWithAnim);
    const zip = await JSZip.loadAsync(buffer);

    // 动画页：timing 树存在，且在 transition 之后（schema 顺序）
    const animXml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(animXml).toContain("<p:timing>");
    expect(animXml.indexOf("<p:transition")).toBeLessThan(animXml.indexOf("<p:timing>"));
    expect(animXml).toContain('nodeType="mainSeq"');
    expect(animXml).toContain('nodeType="clickEffect"'); // onClick 触发
    expect(animXml).toContain('nodeType="afterEffect"'); // afterPrevious 触发
    expect(animXml).toContain('nodeType="withEffect"'); // withPrevious 触发
    expect(animXml).toContain('filter="wipe(up)"'); // wipeUp 滤镜
    expect(animXml).toContain("0-#ppt_w/2"); // flyLeft 的水平出发公式
    expect(animXml).toContain("<p:bldLst>"); // 构建列表
    // spid 语义映射：title 是本页第一个形状（spid=2），content 是第二个（spid=3）
    const spids = [...animXml.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]).slice(1);
    expect(animXml).toContain(`<p:spTgt spid="${spids[0]}"/>`);
    expect(animXml).toContain(`<p:spTgt spid="${spids[1]}"/>`);

    // cTn id 必须在树内唯一——重复 id 会让 WPS/PowerPoint 静默丢弃整棵动画树
    const timingSection = animXml.slice(animXml.indexOf("<p:timing>"));
    const ctnIds = [...timingSection.matchAll(/<p:cTn id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ctnIds).size).toBe(ctnIds.length);

    // 静态页（未声明 animations）→ 自动套缺省淡入序列（标题先出）
    const staticXml = await zip.file("ppt/slides/slide2.xml")!.async("string");
    expect(staticXml).toContain("<p:timing>");
    expect(staticXml).toContain('nodeType="afterEffect"'); // 自动组
    expect(staticXml).toContain('nodeType="withEffect"'); // zentao 范式：组内效果 withEffect
    expect(staticXml).toContain('presetID="10"'); // fade
    expect(staticXml).not.toContain("clickEffect"); // 无点击触发
  });

  it("动画目标与布局/存在性不符时报错（spec 校验与编译运行时两道闸）", async () => {
    // 闸 1：spec 校验拦截布局不符的 target（报错更早、更清晰）
    const badLayout = validateSlideSpec({
      ...fullSpec,
      pages: [
        {
          layout: "bullets",
          title: "坏动画",
          bullets: ["x"],
          notes: "n",
          animations: [{ target: "columnLeft", effect: "fade" }],
        },
      ],
    });
    expect(badLayout.ok).toBe(false);
    if (!badLayout.ok) {
      expect(badLayout.errors.join("; ")).toContain("不适用于 bullets 布局");
    }

    // 闸 2：编译运行时拦截「语义位存在但内容未提供」（title 布局声明 subtitle 但未提供）
    const badPresence = {
      ...fullSpec,
      pages: [
        {
          layout: "title",
          title: "只有标题",
          notes: "n",
          animations: [{ target: "subtitle", effect: "fade" }],
        },
      ],
    };
    const sandboxDir2 = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-badanim-"));
    try {
      await fs.mkdir(path.join(sandboxDir2, "decks"), { recursive: true });
      await fs.writeFile(
        path.join(sandboxDir2, "decks", "bad.json"),
        JSON.stringify(badPresence),
        "utf-8"
      );
      await expect(
        compileDeckInSandbox(sandboxDir2, "decks/bad.json")
      ).rejects.toThrow(/动画目标 .*subtitle.*不存在/);
    } finally {
      await fs.rm(sandboxDir2, { recursive: true, force: true });
    }
  });

  it("spec 校验失败抛出含错误清单的异常（缺 notes / 非法布局 / 图表不等长）", () => {
    const bad = {
      version: 1,
      meta: { title: "坏 spec" },
      pages: [
        { layout: "bullets", title: "缺 bullets", notes: "x" },
        { layout: "title", title: "缺备注" },
        { layout: "chart", title: "图表不等长", chart: { type: "bar", labels: ["a"], values: [1, 2] }, notes: "x" },
        { layout: "mind-map", title: "未知布局", notes: "x" },
      ],
    };
    const verdict = validateSlideSpec(bad);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.errors.join("; ")).toContain("bullets");
      expect(verdict.errors.join("; ")).toContain("notes");
      expect(verdict.errors.join("; ")).toContain("等长");
      expect(verdict.errors.join("; ")).toContain("layout 非法");
    }

    const broken = { ...fullSpec, pages: [{ layout: "title", notes: "缺标题的页" }] };
    return expect(
      (async () => {
        await fs.mkdir(path.join(sandboxDir, "decks"), { recursive: true });
        await fs.writeFile(
          path.join(sandboxDir, "decks", "bad.spec.json"),
          JSON.stringify(broken),
          "utf-8"
        );
        await compileDeckInSandbox(sandboxDir, "decks/bad.spec.json");
      })()
    ).rejects.toThrow(/校验失败/);
  });

  it("路径穿越被拒绝（specPath 越出沙箱即抛错）", async () => {
    await expect(
      compileDeckInSandbox(sandboxDir, "../outside.spec.json")
    ).rejects.toThrow();
  });

  it("安全：演讲者备注含 HTML 标签时播放脚本不使用 innerHTML（防 XSS）", async () => {
    const xssSpec: SlideSpec = {
      version: 1,
      deckId: "notes-xss",
      meta: { title: "XSS 防护" },
      pages: [
        {
          layout: "title",
          title: "标题",
          notes: '备注 <img src=x onerror="alert(1)"> & <script>evil()</script>',
        },
      ],
    };
    const html = renderDeckHtml(xssSpec, {});
    expect(html).not.toContain("notes.innerHTML");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("<script>evil()</script>");
  });
});

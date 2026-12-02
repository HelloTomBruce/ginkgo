/**
 * 烟测：用一份逼真的发布会 spec 走完整编译链路（spec → html + pptx 落盘）。
 * 运行：pnpm --filter @ginkgolab/app-ppt test（产物落 os.tmpdir，供人工打开验收）
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { compileDeckInSandbox } from "./server/compileDeck";

describe("烟测：发布会 deck 全链路编译（产物落 /tmp 供人工验收）", () => {
  it("九页多样性 deck（swiss 风格档）编译为 html + pptx 三件套", async () => {
    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-smoke-"));
    const spec = {
      version: 1,
      deckId: "ginkgo-launch",
      meta: { title: "Ginkgo 智能体应用平台 发布演示", author: "Ginkgo Team", audience: "平台客户与生态伙伴" },
      theme: "auto" as const,
      pages: [
        {
      layout: "compose" as const,
      notes: "compose 自由构图封面：眉标+页码+hero+分割线+chips（workbuddy 式构图范式）",
      compose: [
        { type: "text" as const, x: 64, y: 40, w: 600, h: 30, text: "GINKGO  ·  PRODUCT OVERVIEW", scale: "tiny" as const, color: "subtle", letterSpacing: 2 },
        { type: "text" as const, x: 832, y: 40, w: 384, h: 30, text: "01 / 09", scale: "tiny" as const, color: "subtle", align: "right" as const },
        { type: "text" as const, x: 64, y: 150, w: 1152, h: 100, text: "演示工坊", scale: "hero" as const, color: "fg", weight: "bold" as const, lineHeight: 1.05 },
        { type: "text" as const, x: 64, y: 280, w: 1000, h: 52, text: "给每份演示以设计人格", scale: "heading" as const, color: "subtle", letterSpacing: 2 },
        { type: "divider" as const, x: 64, y: 420, w: 1152, color: "border" },
        { type: "chip" as const, x: 64, y: 452, w: 216, text: "spec 驱动", color: "brand" },
        { type: "chip" as const, x: 296, y: 452, w: 216, text: "确定性编译", color: "brand" },
        { type: "chip" as const, x: 528, y: 452, w: 216, text: "风格档", color: "brand" },
        { type: "text" as const, x: 64, y: 640, w: 600, h: 30, text: "前端工程 · 2026.12", scale: "tiny" as const, color: "subtle" },
      ],
    },
        {
      layout: "section" as const,
      kicker: "01 / 产品",
      title: "演示工坊",
      subtitle: "给每份演示以设计人格",
      notes: "章节幕，节奏呼吸点。",
      align: "center" as const,
      decor: "bar" as const,
    },
    { layout: "bullets" as const, title: "为什么是现在", bullets: ["软件的交互范式正在从「点界面」走向「说意图」", "数据不该躺在库里等人操作，而应被智能体随时读写推导", "交付物形态必须向后兼容：PPTX / HTML 双轨并存"], notes: "三个论点各 20 秒，最后一句停顿。", animations: [{ target: "title", effect: "fade", trigger: "onClick" }, { target: "content", effect: "wipeUp", trigger: "afterPrevious", delayMs: 150 }] },
        {
          layout: "two-col" as const,
          title: "传统应用 vs 智能体应用",
          columns: [
            { heading: "传统形态", bullets: ["人学界面：点按钮、拖卡片、填表单", "数据等人操作", "报告靠人手写"] },
            { heading: "智能体形态", bullets: ["人说意图，智能体直接操作数据", "界面只是状态的只读投影", "报告是智能体的交付物"] },
          ],
          notes: "左右对比讲 1 分钟，落点在「投影」一词。",
          animations: [
            { target: "title", effect: "fade", trigger: "onClick" },
            { target: "columnLeft", effect: "flyLeft", trigger: "afterPrevious" },
            { target: "columnRight", effect: "flyRight", trigger: "withPrevious" },
          ],
        },
        { layout: "quote" as const, quote: "改造一个应用，胜过再造十个演示。", attribution: "演示工坊设计原则", notes: "金句，停两秒再翻页。" },
        { layout: "big-number" as const, number: "20/20", caption: "包内测试全绿 · 宿主 1644 项测试通过", notes: "口播：质量门禁是平台的一部分。" },
        {
          layout: "stat-grid" as const,
          title: "平台关键指标",
          stats: [
            { value: "42", label: "包内测试用例" },
            { value: "12", label: "发布包数量" },
            { value: "4", label: "设计风格档" },
            { value: "9", label: "幻灯片布局" },
          ],
          notes: "大字页做呼吸点。",
          accent: "gold" as const,
        },
        {
          layout: "chart" as const,
          title: "四道门禁的守护",
          chart: { type: "bar" as const, labels: ["lint", "typecheck", "test", "build"], values: [98, 96, 99, 97] },
          notes: "逐项点名门禁，强调 verify 一条命令串联。",
        },
        {
          layout: "closing" as const,
          title: "让每个传统应用，都长出智能体",
          subtitle: "扫码体验 · 演示工坊",
          cta: ["ginkgo.ai/ppt", "hello@ginkgo.ai"],
          notes: "收尾 CTA + 联系方式，停 3 秒。",
        },
      ],
    };
    await fs.mkdir(path.join(sandboxDir, "decks"), { recursive: true });
    await fs.writeFile(path.join(sandboxDir, "decks", "deck.spec.json"), JSON.stringify(spec), "utf-8");

    const result = await compileDeckInSandbox(sandboxDir, "decks/deck.spec.json");
    expect(result.success).toBe(true);
    expect(result.pageCount).toBe(9);

    const outDir = path.join(os.tmpdir(), "ginkgo-ppt-smoke-out");
    await fs.mkdir(outDir, { recursive: true });
    await fs.copyFile(path.join(sandboxDir, result.htmlPath), path.join(outDir, "ginkgo-launch.html"));
    await fs.copyFile(path.join(sandboxDir, result.pptxPath), path.join(outDir, "ginkgo-launch.pptx"));
    await fs.copyFile(path.join(sandboxDir, "decks", "deck.spec.json"), path.join(outDir, "deck.spec.json"));
    console.log("[smoke] 产物目录:", outDir);
  });
});

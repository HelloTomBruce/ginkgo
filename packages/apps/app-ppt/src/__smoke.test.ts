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
  it("六布局中文 deck 编译为 html + pptx 三件套", async () => {
    const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ppt-smoke-"));
    const spec = {
      version: 1,
      deckId: "ginkgo-launch",
      meta: { title: "Ginkgo 智能体应用平台 发布演示", author: "Ginkgo Team", audience: "平台客户与生态伙伴" },
      theme: "auto" as const,
      pages: [
        { layout: "title" as const, title: "Ginkgo 智能体应用平台", subtitle: "让每个传统应用，都长出智能体", notes: "开场 30 秒：一句话点题——改造，而不是再造。" },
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
          layout: "chart" as const,
          title: "四道门禁的守护",
          chart: { type: "bar" as const, labels: ["lint", "typecheck", "test", "build"], values: [98, 96, 99, 97] },
          notes: "逐项点名门禁，强调 verify 一条命令串联。",
        },
      ],
    };
    await fs.mkdir(path.join(sandboxDir, "decks"), { recursive: true });
    await fs.writeFile(path.join(sandboxDir, "decks", "deck.spec.json"), JSON.stringify(spec), "utf-8");

    const result = await compileDeckInSandbox(sandboxDir, "decks/deck.spec.json");
    expect(result.success).toBe(true);
    expect(result.pageCount).toBe(6);

    const outDir = path.join(os.tmpdir(), "ginkgo-ppt-smoke-out");
    await fs.mkdir(outDir, { recursive: true });
    await fs.copyFile(path.join(sandboxDir, result.htmlPath), path.join(outDir, "ginkgo-launch.html"));
    await fs.copyFile(path.join(sandboxDir, result.pptxPath), path.join(outDir, "ginkgo-launch.pptx"));
    await fs.copyFile(path.join(sandboxDir, "decks", "deck.spec.json"), path.join(outDir, "deck.spec.json"));
    console.log("[smoke] 产物目录:", outDir);
  });
});

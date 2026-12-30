// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSkillsFromDir, SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX } from "./loader";
import { assembleSkillPrompt } from "./assembler";

/**
 * 加载器护栏与组装器契约（docs/skills-mechanism-plan.md §2/§5/§6）：
 * - 目录不存在 → 空表零开销；坏技能跳过 + warning 不阻塞全量；
 * - id 标识符规则（路径安全）；description 截断 ≤200；正文 >64KB 截断；
 * - 组装器：框架声明在前、正文原样保留（硬性约束一条不丢）。
 */

function makeSkillDir(root: string, id: string, skillMd: string): void {
  fs.mkdirSync(path.join(root, id), { recursive: true });
  fs.writeFileSync(path.join(root, id, "SKILL.md"), skillMd);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadSkillsFromDir", () => {
  it("目录不存在 → 空表零开销（无 warning，机制隐身）", () => {
    const res = loadSkillsFromDir(path.join(os.tmpdir(), "no-such-skills-dir-xyz"));
    expect(res.skills).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it("正常加载：id=目录名、name/description 取 frontmatter、body 为围栏后全文", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
    makeSkillDir(
      dir,
      "demo-skill",
      "---\nname: 演示技能\ndescription: 演示用排版技能\n---\n\n# 正文标题\n\n正文内容。"
    );
    const res = loadSkillsFromDir(dir);
    expect(res.warnings).toEqual([]);
    expect(res.skills).toHaveLength(1);
    expect(res.skills[0]).toMatchObject({
      id: "demo-skill",
      name: "演示技能",
      description: "演示用排版技能",
    });
    expect(res.skills[0]!.body).toContain("正文内容。");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("坏技能跳过 + warning：缺 SKILL.md / frontmatter 未闭合 / description 缺失", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
    fs.mkdirSync(path.join(dir, "no-skill-file"));
    makeSkillDir(dir, "unclosed", "---\nname: x\n");
    makeSkillDir(dir, "no-desc", "---\nname: x\ndescription:   \n---\nbody");
    makeSkillDir(dir, "good-skill", "---\ndescription: 好技能\n---\nbody");
    const res = loadSkillsFromDir(dir);
    expect(res.skills.map((s) => s.id)).toEqual(["good-skill"]);
    expect(res.warnings).toHaveLength(3);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("id 标识符规则：目录名非法（空格等）跳过", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
    // 注意：mkdir "../evil" 会落在 root 之外（readdir 扫不到），非法目录穿越的
    // 真正防线是「id 不合法即不拼路径」——本断言验证的是扫描面内的非法名跳过。
    makeSkillDir(dir, "has space", "---\ndescription: x\n---\nbody");
    makeSkillDir(dir, "ok_skill-1", "---\ndescription: 合法\n---\nbody");
    const res = loadSkillsFromDir(dir);
    expect(res.skills.map((s) => s.id)).toEqual(["ok_skill-1"]);
    expect(res.warnings).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("description 截断 ≤200；正文 >64KB 截断并 warning", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
    makeSkillDir(
      dir,
      "long-desc",
      `---\ndescription: ${"长".repeat(300)}\n---\nbody`
    );
    makeSkillDir(
      dir,
      "huge-body",
      `---\ndescription: ok\n---\n${"x".repeat(SKILL_BODY_MAX + 100)}`
    );
    const res = loadSkillsFromDir(dir);
    expect(res.skills.find((s) => s.id === "long-desc")!.description.length).toBeLessThanOrEqual(
      SKILL_DESCRIPTION_MAX
    );
    const huge = res.skills.find((s) => s.id === "huge-body")!;
    expect(huge.body.length).toBe(SKILL_BODY_MAX);
    expect(res.warnings.some((w) => w.includes("huge-body"))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("onWarning 回调逐条触达（供调用方接遥测）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
    fs.mkdirSync(path.join(dir, "broken"));
    const onWarning = vi.fn();
    loadSkillsFromDir(dir, { onWarning });
    expect(onWarning).toHaveBeenCalledTimes(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("assembleSkillPrompt", () => {
  it("框架声明在前；正文原样保留（含硬性约束逐字）", () => {
    const out = assembleSkillPrompt({
      name: "杂志排版",
      body: "## 硬性约束\n- 不许总结压缩内容\n- 输出完整 HTML 文档",
    });
    expect(out.startsWith("<!-- SKILL FRAMEWORK -->")).toBe(true);
    expect(out).toContain("以用户诉求为准");
    expect(out).toContain("不许总结压缩内容");
    expect(out).toContain("输出完整 HTML 文档");
    expect(out).toContain("# 技能：杂志排版");
  });

  it("执行指引包含工作区写入与产物路径要求", () => {
    const out = assembleSkillPrompt({ name: "x", body: "b" });
    expect(out).toContain("write_file");
    expect(out).toContain("当前工作区");
  });
});

// 真实技能库冒烟：本机 ~/.agents/skills（CI 无此目录时整体跳过）
const realDir = path.join(os.homedir(), ".agents", "skills");
describe.skipIf(!fs.existsSync(realDir))("真实 ~/.agents/skills 冒烟", () => {
  it("能加载技能且 html-design-skills 在列（正文非空）", () => {
    const res = loadSkillsFromDir(realDir);
    expect(res.skills.length).toBeGreaterThan(0);
    const hds = res.skills.find((s) => s.id === "html-design-skills");
    expect(hds).toBeDefined();
    expect(hds!.description.length).toBeGreaterThan(0);
    expect(hds!.body.length).toBeGreaterThan(100);
  });
});

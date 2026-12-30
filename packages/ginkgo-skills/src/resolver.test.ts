// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUserSkillsResolver, USER_SKILLS_DIR } from "./resolver";

/** 工厂行为：includeTags 过滤只裁目录可见面；resolve 全量放行；缓存 mtime 失效。 */
function makeSkill(root: string, id: string, description: string): void {
  fs.mkdirSync(path.join(root, id), { recursive: true });
  fs.writeFileSync(path.join(root, id, "SKILL.md"), `---\ndescription: ${description}\n---\nbody of ${id}`);
}

describe("createUserSkillsResolver", () => {
  it("includeTags 过滤裁目录可见面；resolve 全量放行", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-factory-"));
    makeSkill(dir, "html-poster", "html 海报排版");
    makeSkill(dir, "zentao-cli", "禅道 CLI 运维（需要 zentao 环境）");
    const resolver = createUserSkillsResolver({ includeTags: ["html", "海报"], skillsDir: dir });

    const list = resolver.list();
    expect(list.map((s) => s.id)).toEqual(["html-poster"]);
    // 过滤隐藏的 id 仍可 resolve（安全边界在 sandbox 不在目录）
    expect(resolver.resolve("zentao-cli")).toContain("SKILL FRAMEWORK");
    expect(resolver.resolve("html-poster")).toContain("SKILL FRAMEWORK");
    expect(resolver.resolve("no-such")).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("缺省词表 → 全量可见；缺省目录 = 用户根 ~/.agents/skills", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skills-factory-"));
    makeSkill(dir, "a-skill", "任意");
    const resolver = createUserSkillsResolver({ skillsDir: dir });
    expect(resolver.list().map((s) => s.id)).toEqual(["a-skill"]);
    // 缺省目录指向用户根（真实存在性因环境而异，只断言路径拼接正确）
    expect(USER_SKILLS_DIR).toContain(path.join(".agents", "skills"));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/**
 * @ginkgolab/skills · 用户技能库解析器工厂（docs/skills-mechanism-plan.md §4）
 * 从 ~/.agents/skills/ 统一加载（与 DSH/Claude agent 技能库同源同格式）——
 * 应用经此工厂接入技能机制（各应用独立消费 L2，禁止应用间互相 import）：
 *
 *   skills: createUserSkillsResolver({ includeTags: [...] })
 *
 * - 进程内缓存 + 目录树聚合 mtime 失效（技能库变更频率低）；
 * - includeTags 只裁「目录可见性」（system prompt 目录段），resolve 对全部
 *   已加载 id 放行——安全边界在 sandbox 不在目录（§4.1）；
 * - 数据源目录可覆盖（应用专属技能库场景），缺省用户根 ~/.agents/skills。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assembleSkillPrompt } from "./assembler";
import { loadSkillsFromDir } from "./loader";
import type { SkillManifest } from "@ginkgolab/app-sdk";
import type { SkillPack } from "./types";

/** 用户技能库根（锚定真实 home，不做 GINKGO_HOME 迁移——与 agent 生态同源） */
export const USER_SKILLS_DIR = path.join(os.homedir(), ".agents", "skills");

export interface UserSkillsResolverOptions {
  /**
   * 目录可见性过滤词表：命中（大小写不敏感子串匹配 id/name/description）
   * 才进目录段。缺省全量可见。
   */
  includeTags?: string[];
  /** 数据源目录覆盖（应用专属技能库场景；缺省 ~/.agents/skills） */
  skillsDir?: string;
}

export interface UserSkillsResolver {
  /** 目录清单（includeTags 过滤后的可见面） */
  list(): SkillManifest[];
  /** 按 id 取组装后的完整工作指令；未知/不可用返回 undefined（全量放行） */
  resolve(id: string): string | undefined;
}

export function createUserSkillsResolver(options: UserSkillsResolverOptions = {}): UserSkillsResolver {
  const { includeTags = [], skillsDir = USER_SKILLS_DIR } = options;
  const tagsLower = includeTags.map((t) => t.toLowerCase());

  const cache: { packs: SkillPack[] | undefined; dirMtime: number } = {
    packs: undefined,
    dirMtime: 0,
  };

  function dirTreeMtime(dir: string): number {
    let latest = 0;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return latest;
    }
    for (const entry of entries) {
      try {
        latest = Math.max(latest, fs.statSync(path.join(dir, entry.name)).mtimeMs);
      } catch {
        // 竞态删除：忽略单条
      }
    }
    return latest;
  }

  function loadPacks(): SkillPack[] {
    const mtime = fs.existsSync(skillsDir) ? dirTreeMtime(skillsDir) : 0;
    if (cache.packs && cache.dirMtime === mtime) return cache.packs;
    const { skills } = loadSkillsFromDir(skillsDir);
    cache.packs = skills;
    cache.dirMtime = mtime;
    return skills;
  }

  function matchesTags(pack: SkillPack): boolean {
    if (tagsLower.length === 0) return true;
    const haystack = `${pack.id} ${pack.name} ${pack.description}`.toLowerCase();
    return tagsLower.some((tag) => haystack.includes(tag));
  }

  return {
    list() {
      return loadPacks()
        .filter(matchesTags)
        .map(({ id, name, description }) => ({ id, name, description }));
    },
    resolve(id) {
      const pack = loadPacks().find((p) => p.id === id);
      return pack ? assembleSkillPrompt(pack) : undefined;
    },
  };
}

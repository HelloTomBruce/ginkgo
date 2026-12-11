// @vitest-environment node
import { describe, it, expect } from "vitest";
import { validateSeedEntry, type SeedAppManifestEntry } from "./seedInstaller";

/**
 * 种子清单词汇校验（路径注入防线）：manifest 来自 seeds 目录，其 package/file
 * 直接参与 path.join 与 `fs.rm({recursive:true})`——`../` 片段必须被拒绝，
 * 否则一次被篡改的清单就能删掉 plugins 之外任意目录。
 */
const base: SeedAppManifestEntry = {
  id: "analytics",
  name: "智能数据分析",
  package: "@ginkgolab/app-analytics",
  version: "0.2.0",
  file: "ginkgolab-app-analytics-0.2.0.tgz",
  sha256: "a".repeat(64),
};

describe("validateSeedEntry", () => {
  it("合法条目通过（含 scoped / 非 scoped 包名）", () => {
    expect(validateSeedEntry(base)).toBeNull();
    expect(validateSeedEntry({ ...base, package: "some-app", id: "x" })).toBeNull();
  });

  it("包名含路径穿越 / 绝对路径 / 空段 → 拒绝", () => {
    for (const pkg of ["../../evil", "../x", "/abs/pkg", "a/../b", "Upper/Case!!"]) {
      expect(validateSeedEntry({ ...base, package: pkg }), pkg).not.toBeNull();
    }
  });

  it("tarball 文件名含路径穿越或非 .tgz → 拒绝", () => {
    for (const file of ["../../x.tgz", "sub/dir.tgz", "noext", "x.tar.gz"]) {
      expect(validateSeedEntry({ ...base, file }), file).not.toBeNull();
    }
  });

  it("id 词汇受限（大写/路径字符/超长 → 拒绝）", () => {
    for (const id of ["../x", "Analytics", "a".repeat(65), "-lead"]) {
      expect(validateSeedEntry({ ...base, id }), id).not.toBeNull();
    }
  });
});

import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ALL_PACKAGES,
  EMBEDS,
  PRIVATE_PACKAGES,
  PUBLISHED_PACKAGES,
} from "../../scripts/published-packages.mjs";
import {
  collectContainers,
  computeContainerBumps,
  computeReleasePlan,
  filterBumpReleases,
  findZeroMajorReleases,
  isAlreadyPublishedError,
  latestTaggedVersion,
  parsePackageTag,
  readChangesetStatusFile,
} from "../../scripts/lib/release-graph.mjs";
import {
  findUnsatisfiedInternalDependencies,
  findWorkspaceProtocolDependencies,
} from "../../scripts/lib/published-manifest.mjs";

const REPO_ROOT = path.resolve(__dirname, "../..");

async function readManifest(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, dir, "package.json"), "utf-8")
  );
}

async function readVersionedPackages() {
  const packages = [];
  for (const dir of PUBLISHED_PACKAGES) {
    const manifest = await readManifest(dir);
    packages.push({
      dir,
      name: String(manifest.name),
      version: String(manifest.version),
      private: Boolean(manifest.private),
    });
  }
  return packages;
}

describe("独立版本发布守卫", () => {
  it("发布清单/私有包/嵌入元数据自洽，且 CLI 是全量聚合容器", async () => {
    // 新增 workspace 包必须登记进版本图（PUBLISHED_PACKAGES / PRIVATE_PACKAGES）
    const workspaceDirs: string[] = [];
    for (const base of ["packages", "packages/apps"]) {
      for (const entry of await fs.readdir(path.join(REPO_ROOT, base), {
        withFileTypes: true,
      })) {
        if (!entry.isDirectory()) continue;
        const dir = `${base}/${entry.name}`;
        try {
          await fs.access(path.join(REPO_ROOT, dir, "package.json"));
          workspaceDirs.push(dir);
        } catch {
          // 非包目录（如 scripts）
        }
      }
    }
    expect(new Set(workspaceDirs)).toEqual(new Set(ALL_PACKAGES));

    expect(new Set(ALL_PACKAGES).size).toBe(ALL_PACKAGES.length);
    for (const dir of PUBLISHED_PACKAGES) {
      expect(PRIVATE_PACKAGES).not.toContain(dir);
    }
    for (const dir of ["packages/ginkgo-browser", "packages/apps/app-general"]) {
      expect(PRIVATE_PACKAGES).toContain(dir);
    }

    const known = new Set<string>(ALL_PACKAGES);
    for (const [container, contents] of Object.entries(EMBEDS)) {
      expect(known.has(container), `EMBEDS 容器未知：${container}`).toBe(true);
      for (const content of contents) {
        expect(known.has(content), `EMBEDS 内容未知：${content}`).toBe(true);
        expect(content).not.toBe(container);
      }
    }

    // 传递闭包：browser → app-kit → app-general → cli
    const browserContainers = collectContainers(["packages/ginkgo-browser"]);
    for (const dir of [
      "packages/ginkgo-app-kit",
      "packages/apps/app-general",
      "packages/ginkgo-cli",
    ]) {
      expect(browserContainers.has(dir), `browser 未闭包到 ${dir}`).toBe(true);
    }

    // 任何平台包变化都必须带动 CLI（runtime / seeds / templates 全量聚合）
    for (const dir of ALL_PACKAGES) {
      if (dir === "packages/ginkgo-cli") continue;
      expect(
        EMBEDS["packages/ginkgo-cli"],
        `${dir} 未被 CLI 聚合元数据覆盖`
      ).toContain(dir);
    }
  });

  it("包内运行时依赖统一使用 workspace:^（发布后为 ^x.y.z），devDependencies 除外", async () => {
    const names = new Set<string>();
    for (const dir of ALL_PACKAGES) {
      const manifest = await readManifest(dir);
      names.add(String(manifest.name));
    }

    for (const dir of ALL_PACKAGES) {
      const manifest = await readManifest(dir);
      for (const field of ["dependencies", "peerDependencies"]) {
        const deps = (manifest[field] ?? {}) as Record<string, string>;
        for (const [name, range] of Object.entries(deps)) {
          if (!name.startsWith("@ginkgolab/")) continue;
          expect(
            range,
            `${dir} ${field}.${name} 必须为 workspace:^（发布为范围，不能精确 pin）`
          ).toBe("workspace:^");
          expect(names.has(name), `${dir} 引用了不存在的内部包 ${name}`).toBe(
            true
          );
        }
      }
    }
  });

  it("发布计划：按包级 tag 判待发布、按依赖顺序输出、容器缺失时报违规", async () => {
    const packages = await readVersionedPackages();
    const tags = packages.map(
      (pkg) => `${pkg.name}@${pkg.version}`
    );
    // 只把 llm 与 cli 各升一个小版本
    for (const pkg of packages) {
      if (pkg.dir === "packages/ginkgo-llm") pkg.version = "0.10.0";
      if (pkg.dir === "packages/ginkgo-cli") pkg.version = "0.10.0";
    }
    const plan = computeReleasePlan({ packages, tags });
    expect(plan.errors).toEqual([]);
    expect(plan.missingContainers).toEqual([]);
    expect(plan.pending).toEqual([
      "packages/ginkgo-llm",
      "packages/ginkgo-cli",
    ]);

    // llm 升版但 cli 未升 → 嵌入闭包违规
    const cli = packages.find((pkg) => pkg.dir === "packages/ginkgo-cli");
    if (cli) cli.version = "0.9.1";
    const badPlan = computeReleasePlan({ packages, tags });
    expect(badPlan.pending).toEqual(["packages/ginkgo-llm"]);
    expect(badPlan.missingContainers).toEqual(["packages/ginkgo-cli"]);
  });


  it("发布计划：私有包版本变化但 CLI 未升版时报错；CLI 待发布时放行", () => {
    const packages = [
      {
        dir: "packages/ginkgo-cli",
        name: "@ginkgolab/cli",
        version: "0.9.1",
        private: false,
      },
      {
        dir: "packages/ginkgo-browser",
        name: "@ginkgolab/browser",
        version: "0.2.0",
        private: true,
      },
    ];
    const tags = ["@ginkgolab/cli@0.9.1"];
    const privateBaseline = {
      containerName: "@ginkgolab/cli",
      containerTag: "@ginkgolab/cli@0.9.1",
      versions: new Map([["@ginkgolab/browser", "0.1.0"]]),
    };
    const args = {
      packages,
      tags,
      publishedDirs: ["packages/ginkgo-cli"],
      embeds: { "packages/ginkgo-cli": ["packages/ginkgo-browser"] },
      privateBaseline,
    };

    const blocked = computeReleasePlan(args);
    expect(blocked.pending).toEqual([]);
    expect(blocked.errors.join("\n")).toContain("私有包 @ginkgolab/browser@0.2.0");

    packages[0].version = "0.9.2";
    const carried = computeReleasePlan(args);
    expect(carried.pending).toEqual(["packages/ginkgo-cli"]);
    expect(carried.errors).toEqual([]);
  });

  it("版本不能回退；tag 比较取最高 semver；解析包级 tag", () => {
    const packages = [
      {
        dir: "packages/ginkgo-llm",
        name: "@ginkgolab/llm",
        version: "0.9.0",
        private: false,
      },
    ];
    const tags = ["@ginkgolab/llm@0.9.1", "@ginkgolab/llm@0.10.0"];
    expect(latestTaggedVersion(tags, "@ginkgolab/llm")).toBe("0.10.0");
    const plan = computeReleasePlan({
      packages,
      tags,
      publishedDirs: ["packages/ginkgo-llm"],
      embeds: {},
    });
    expect(plan.pending).toEqual([]);
    expect(plan.errors.join("\n")).toContain("落后");
    expect(parsePackageTag("@ginkgolab/llm@0.10.0")).toEqual({
      name: "@ginkgolab/llm",
      version: "0.10.0",
    });
    expect(() => parsePackageTag("v0.10.0")).toThrow();
    expect(() => parsePackageTag("@ginkgolab/llm@latest")).toThrow();
  });

  it("嵌入容器补齐：browser 传递到 app-kit/app-general/cli；llm 只到 cli", async () => {
    const packages = [];
    for (const dir of ALL_PACKAGES) {
      const manifest = await readManifest(dir);
      packages.push({
        dir,
        name: String(manifest.name),
        version: String(manifest.version),
        private: Boolean(manifest.private),
      });
    }
    const browserBumps = computeContainerBumps({
      releaseDirs: ["packages/ginkgo-browser"],
      packages,
    });
    for (const dir of [
      "packages/ginkgo-app-kit",
      "packages/apps/app-general",
      "packages/ginkgo-cli",
    ]) {
      expect(browserBumps).toContain(dir);
    }
    expect(browserBumps).not.toContain("packages/ginkgo-app-sdk");

    const llmBumps = computeContainerBumps({
      releaseDirs: ["packages/ginkgo-llm"],
      packages,
    });
    expect(llmBumps).toEqual(["packages/ginkgo-cli"]);

    const sdkBumps = computeContainerBumps({
      releaseDirs: ["packages/ginkgo-app-sdk"],
      packages,
    });
    expect(sdkBumps).toContain("packages/apps/app-general");
    expect(sdkBumps).toContain("packages/ginkgo-cli");
  });

  it("0.x 守卫：major 视为违规，minor 放行", () => {
    expect(
      findZeroMajorReleases([
        { name: "@ginkgolab/llm", oldVersion: "0.9.1", type: "major" },
      ])
    ).toHaveLength(1);
    expect(
      findZeroMajorReleases([
        { name: "@ginkgolab/llm", oldVersion: "0.9.1", type: "minor" },
      ])
    ).toHaveLength(0);
    expect(
      findZeroMajorReleases([
        { name: "@ginkgolab/llm", oldVersion: "1.2.0", type: "major" },
      ])
    ).toHaveLength(0);
  });


  it("发布编排辅助：过滤 type:none 与非变更 entry；缺失 status 文件返回 null；冲突匹配不吞无关错误", async () => {
    const releases = filterBumpReleases([
      {
        name: "@ginkgolab/app-general",
        type: "none",
        oldVersion: "0.9.1",
        newVersion: "0.9.1",
      },
      {
        name: "@ginkgolab/browser",
        type: "patch",
        oldVersion: "0.1.0",
        newVersion: "0.1.1",
      },
      {
        name: "@ginkgolab/app-kit",
        type: "patch",
        oldVersion: "0.9.1",
        newVersion: "0.9.1",
      },
    ]);
    expect(
      releases.map((release: { name: string }) => release.name)
    ).toEqual(["@ginkgolab/browser"]);

    expect(
      await readChangesetStatusFile(
        path.join(REPO_ROOT, ".changeset", "__missing-status.json")
      )
    ).toBeNull();

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-status-"));
    try {
      const file = path.join(tmpDir, "status.json");
      await fs.writeFile(file, JSON.stringify({ releases }));
      expect(await readChangesetStatusFile(file)).toEqual({ releases });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    expect(
      isAlreadyPublishedError(
        "You cannot publish over the previously published versions: 1.0.0"
      )
    ).toBe(true);
    expect(isAlreadyPublishedError("Error: EEXIST: file already exists")).toBe(
      false
    );
  });

  it("发布 manifest 守卫：拦截 workspace: 泄漏与不满足当前版本的内部范围", () => {
    const localVersions = {
      "@ginkgolab/app-sdk": "0.9.1",
      "@ginkgolab/harness-core": "0.10.0",
    };
    expect(
      findWorkspaceProtocolDependencies({
        dependencies: { "@ginkgolab/app-sdk": "workspace:^" },
        devDependencies: { "@ginkgolab/harness-core": "workspace:*" },
      })
    ).toHaveLength(1);

    const problems = findUnsatisfiedInternalDependencies(
      {
        dependencies: {
          "@ginkgolab/app-sdk": "^0.9.1",
          "@ginkgolab/harness-core": "^0.9.1",
          "@ginkgolab/external": "^1.0.0",
        },
        peerDependencies: { "@ginkgolab/app-sdk": "workspace:^" },
      },
      localVersions
    );
    expect(problems.join("\n")).toContain(
      "@ginkgolab/harness-core=^0.9.1 不满足工作区版本 0.10.0"
    );
    expect(problems.join("\n")).toContain("旧协议未改写");
    expect(problems.join("\n")).not.toContain("@ginkgolab/external");
  });
});

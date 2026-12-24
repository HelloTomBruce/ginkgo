import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseVersionFromDist,
  assertManifestVersionConsistency,
} from "./manifestVersion.mjs";

/** 构造临时应用目录 fixture：package.json + dist/manifestMeta.js */
async function makeFixture({ pkgVersion, manifestSource, noDist }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-manifest-version-"));
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture-app", type: "module", version: pkgVersion }),
    "utf-8"
  );
  if (!noDist) {
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "dist", "manifestMeta.js"),
      manifestSource ?? 'export const appManifest = { id: "demo", version: "1.2.3" };',
      "utf-8"
    );
  }
  return dir;
}

describe("parseVersionFromDist", () => {
  it("静态提取产物 version 字面量；缺失返回 undefined", () => {
    expect(parseVersionFromDist('export const m = { id: "a", version: "1.2.3" };')).toBe("1.2.3");
    expect(parseVersionFromDist("export const m = { id: 'b', version: '0.5.0-beta.1' };")).toBe("0.5.0-beta.1");
    expect(parseVersionFromDist("export const m = { id: 'c' };")).toBeUndefined();
  });
});

describe("assertManifestVersionConsistency（构建期版本身份硬闸）", () => {
  it("一致 → 通过并回读两版本", async () => {
    const dir = await makeFixture({ pkgVersion: "1.2.3" });
    const report = await assertManifestVersionConsistency({ cwd: dir });
    expect(report).toEqual({ manifestVersion: "1.2.3", pkgVersion: "1.2.3" });
  });

  it("漂移（2026-12-24 app-ppt 实测形态）→ throw 且报文含两侧版本与修复指引", async () => {
    const dir = await makeFixture({ pkgVersion: "0.5.0", manifestSource: 'export const m = { id: "a", version: "0.1.0" };' });
    await expect(assertManifestVersionConsistency({ cwd: dir })).rejects.toThrow(
      /manifest\.version \(0\.1\.0\) 与 package\.json version \(0\.5\.0\) 不一致/
    );
    await expect(assertManifestVersionConsistency({ cwd: dir })).rejects.toThrow(
      /同步 src\/manifestMeta\.ts/
    );
  });

  it("manifest 缺 version 字面量 → 按（缺失）拒绝", async () => {
    const dir = await makeFixture({
      pkgVersion: "1.0.0",
      manifestSource: "export const m = { id: 'a', bundledDeps: [] };",
    });
    await expect(assertManifestVersionConsistency({ cwd: dir })).rejects.toThrow(
      /manifest\.version \(\(缺失\)\)/
    );
  });

  it("dist/manifestMeta.js 缺失 → 可读指引（入口被裁剪/未构建）", async () => {
    const dir = await makeFixture({ pkgVersion: "1.0.0", noDist: true });
    await expect(assertManifestVersionConsistency({ cwd: dir })).rejects.toThrow(
      /manifestMeta\.js/
    );
  });

  it("package.json 缺 version → 拒绝（发布前提）", async () => {
    const dir = await makeFixture({
      pkgVersion: undefined,
      manifestSource: 'export const m = { id: "a", version: "1.0.0" };',
    });
    await expect(assertManifestVersionConsistency({ cwd: dir })).rejects.toThrow(
      /package\.json 缺少 version/
    );
  });
});

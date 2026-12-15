import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  splitDevCommandArgs,
  readDevLinksConfig,
  addDevLink,
  removeDevLink,
  resolveDevBuildTargets,
  allEntriesExist,
} from "./dev-links.mjs";

/** dev-links CLI 助手：参数拆分 / dev-apps.json 读写 / 构建目标解析 */
describe("splitDevCommandArgs", () => {
  it("位置参数为链接目录，flag 保留给 start 解析器", () => {
    const { dirs, startArgs } = splitDevCommandArgs([
      "/app/a",
      "-p",
      "3106",
      "/app/b",
      "--no-open",
    ]);
    expect(dirs).toEqual(["/app/a", "/app/b"]);
    expect(startArgs).toEqual(["-p", "3106", "--no-open"]);
  });

  it("flag 的值即使形如目录也归 start 参数", () => {
    const { dirs, startArgs } = splitDevCommandArgs(["--home", "/tmp/app", "/real/app"]);
    expect(dirs).toEqual(["/real/app"]);
    expect(startArgs).toEqual(["--home", "/tmp/app"]);
  });

  it("--build-cmd 是带值 flag：命令归 start 参数、命令值不算链接目录", () => {
    const { dirs, startArgs } = splitDevCommandArgs([
      "/app/a",
      "--build-cmd",
      "pnpm dev",
      "-p",
      "3106",
    ]);
    expect(dirs).toEqual(["/app/a"]);
    expect(startArgs).toEqual(["--build-cmd", "pnpm dev", "-p", "3106"]);
  });
});

describe("dev-apps.json 读写", () => {
  let tmp;
  let configFile;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-clidev-"));
    configFile = path.join(tmp, "config", "dev-apps.json");
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("读不存在的配置返回空", async () => {
    const { links, warning } = await readDevLinksConfig(configFile);
    expect(links).toEqual([]);
    expect(warning).toBeNull();
  });

  it("损坏 JSON 返回空 + warning（不抛错）", async () => {
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.writeFile(configFile, "{bad");
    const { links, warning } = await readDevLinksConfig(configFile);
    expect(links).toEqual([]);
    expect(warning).toContain("不是合法 JSON");
  });

  it("addDevLink 幂等去重；removeDevLink 移除", async () => {
    const added1 = await addDevLink(configFile, "/app/a");
    expect(added1.added).toBe(true);
    const added2 = await addDevLink(configFile, "/app/a");
    expect(added2.added).toBe(false);

    const { links } = await readDevLinksConfig(configFile);
    expect(links).toHaveLength(1);
    expect(links[0].path).toBe("/app/a");
    expect(links[0].addedAt).toBeTruthy();

    const removed = await removeDevLink(configFile, "/app/a");
    expect(removed.removed).toBe(true);
    const removedAgain = await removeDevLink(configFile, "/app/a");
    expect(removedAgain.removed).toBe(false);
    expect((await readDevLinksConfig(configFile)).links).toEqual([]);
  });
});

describe("resolveDevBuildTargets", () => {
  let tmp;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-clitarget-"));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("publishConfig.exports → server 入口 + 监听目录", async () => {
    const appRoot = path.join(tmp, "app");
    await fs.mkdir(path.join(appRoot, "dist"), { recursive: true });
    await fs.writeFile(path.join(appRoot, "dist", "install.mjs"), "export default {};");
    await fs.writeFile(path.join(appRoot, "dist", "server.mjs"), "export const x = 1;");
    await fs.writeFile(
      path.join(appRoot, "package.json"),
      JSON.stringify({
        name: "@scope/app-demo",
        publishConfig: {
          exports: {
            ".": { import: "./dist/install.mjs", default: "./dist/install.mjs" },
            "./server": { import: "./dist/server.mjs" },
          },
        },
      })
    );
    const targets = await resolveDevBuildTargets(appRoot);
    expect(targets.ok).toBe(true);
    expect(targets.packageName).toBe("@scope/app-demo");
    expect(targets.entryPaths).toEqual([
      path.join(appRoot, "dist", "install.mjs"),
      path.join(appRoot, "dist", "server.mjs"),
    ]);
    expect(targets.watchDirs).toEqual([path.join(appRoot, "dist")]);
    expect(allEntriesExist(targets.entryPaths)).toBe(true);
  });

  it("类型出口（.d.ts）被忽略；无 JS 出口时回退 dist/", async () => {
    const appRoot = path.join(tmp, "app-types");
    await fs.mkdir(path.join(appRoot, "dist"), { recursive: true });
    await fs.writeFile(path.join(appRoot, "package.json"), JSON.stringify({
      name: "@scope/app-types",
      publishConfig: { exports: { ".": { types: "./dist/install.d.ts" } } },
    }));
    const targets = await resolveDevBuildTargets(appRoot);
    expect(targets.ok).toBe(true);
    expect(targets.entryPaths).toEqual([]);
    expect(targets.watchDirs).toEqual([path.join(appRoot, "dist")]);
  });

  it("缺 package.json / 无可确定输出 → 可读错误", async () => {
    const missing = await resolveDevBuildTargets(path.join(tmp, "nope"));
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("package.json");

    const empty = path.join(tmp, "empty");
    await fs.mkdir(empty, { recursive: true });
    await fs.writeFile(path.join(empty, "package.json"), JSON.stringify({ name: "x" }));
    const noOut = await resolveDevBuildTargets(empty);
    expect(noOut.ok).toBe(false);
    expect(noOut.error).toContain("构建输出");
  });

  it("入口文件被构建删除 → allEntriesExist=false（supervisor 跳过本轮重启）", () => {
    expect(allEntriesExist([])).toBe(true);
    expect(allEntriesExist([path.join(tmp, "missing.mjs")])).toBe(false);
  });
});

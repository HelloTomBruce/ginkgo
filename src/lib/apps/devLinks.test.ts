// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isDevAppsEnabled,
  readDevLinksConfig,
  resolveDevLinkPaths,
  recordDevLink,
  listDevLinks,
  resetDevLinksForTesting,
  computeDevRevision,
  devLinksConfigPath,
  getDevLinkByAppId,
} from "./devLinks";

/** devLinks：dev 门禁 / 配置读取 / 路径解析 / revision 指纹 */
describe("devLinks", () => {
  let tmp: string;

  beforeEach(async () => {
    // macOS 下 /var → /private/var 符号链接：fixture 一律以 realpath 为准，
    // 与 resolveDevLinkPaths 的归一化行为对齐
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-devlinks-")));
    resetDevLinksForTesting();
    delete process.env.GINKGO_DEV_APPS;
    delete process.env.GINKGO_DEV_APP_PATHS;
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
    delete process.env.GINKGO_DEV_APPS;
    delete process.env.GINKGO_DEV_APP_PATHS;
    resetDevLinksForTesting();
  });

  it("门禁：仅 GINKGO_DEV_APPS=1 启用", () => {
    expect(isDevAppsEnabled({})).toBe(false);
    expect(isDevAppsEnabled({ GINKGO_DEV_APPS: "true" })).toBe(false);
    expect(isDevAppsEnabled({ GINKGO_DEV_APPS: "1" })).toBe(true);
  });

  it("readDevLinksConfig：合法/损坏/形态非法分别处理", async () => {
    const file = path.join(tmp, "dev-apps.json");
    expect((await readDevLinksConfig(file)).links).toEqual([]);

    await fs.writeFile(file, JSON.stringify({ version: 1, links: [{ path: "/a" }, { bad: 1 }] }));
    const ok = await readDevLinksConfig(file);
    expect(ok.links).toEqual(["/a"]);
    expect(ok.warning).toContain("非法条目");

    await fs.writeFile(file, "not json");
    const broken = await readDevLinksConfig(file);
    expect(broken.links).toEqual([]);
    expect(broken.warning).toContain("不是合法 JSON");

    await fs.writeFile(file, JSON.stringify({ version: 1 }));
    const noLinks = await readDevLinksConfig(file);
    expect(noLinks.links).toEqual([]);
    expect(noLinks.warning).toContain("links");
  });

  it("resolveDevLinkPaths：env 显式（含空数组）优先于持久配置", async () => {
    const configDir = tmp;
    const configFile = devLinksConfigPath(configDir);
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.writeFile(configFile, JSON.stringify({ version: 1, links: [{ path: "/persisted" }] }));

    const dirA = await fs.mkdtemp(path.join(tmp, "app-a-"));
    const env = { GINKGO_DEV_APPS: "1", GINKGO_DEV_APP_PATHS: JSON.stringify([dirA]) };
    const viaEnv = await resolveDevLinkPaths(env, configDir);
    expect(viaEnv.source).toBe("env");
    expect(viaEnv.paths).toEqual([dirA]);

    const viaEmptyEnv = await resolveDevLinkPaths(
      { GINKGO_DEV_APPS: "1", GINKGO_DEV_APP_PATHS: "[]" },
      configDir
    );
    expect(viaEmptyEnv.paths).toEqual([]);
    expect(viaEmptyEnv.source).toBe("env");

    const viaConfig = await resolveDevLinkPaths({ GINKGO_DEV_APPS: "1" }, configDir);
    expect(viaConfig.source).toBe("config");
    expect(viaConfig.paths).toEqual(["/persisted"]);
  });

  it("resolveDevLinkPaths：env JSON 损坏降级为空 + 告警", async () => {
    const result = await resolveDevLinkPaths(
      { GINKGO_DEV_APPS: "1", GINKGO_DEV_APP_PATHS: "{bad" },
      tmp
    );
    expect(result.paths).toEqual([]);
    expect(result.warnings.join(" ")).toContain("解析失败");
  });

  it("resolveDevLinkPaths：realpath 去重；不存在的路径保留占位并告警", async () => {
    const dir = await fs.mkdtemp(path.join(tmp, "app-"));
    const result = await resolveDevLinkPaths(
      {
        GINKGO_DEV_APPS: "1",
        GINKGO_DEV_APP_PATHS: JSON.stringify([dir, `${dir}/../${path.basename(dir)}`, "/no/such/dir-xyz"]),
      },
      tmp
    );
    expect(result.paths).toEqual([dir, "/no/such/dir-xyz"]);
    expect(result.warnings.some((w) => w.includes("/no/such/dir-xyz"))).toBe(true);
  });

  it("computeDevRevision：dev 关闭或无记录返回 null；产物变化驱动指纹变化", async () => {
    expect(await computeDevRevision()).toBeNull();

    process.env.GINKGO_DEV_APPS = "1";
    expect(await computeDevRevision()).toBeNull();

    const entry = path.join(tmp, "dist", "install.mjs");
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, "export const v = 1;");
    recordDevLink({ appRoot: tmp, appId: "demo", entryPath: entry, status: "ready" });

    const r1 = await computeDevRevision();
    expect(r1).toBeTruthy();

    // 内容变化（mtime/size 变化）→ 指纹变化
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fs.writeFile(entry, "export const v = 2;");
    const r2 = await computeDevRevision();
    expect(r2).not.toBe(r1);

    // 不变 → 指纹稳定
    expect(await computeDevRevision()).toBe(r2);

    // 入口缺失 → 占位指纹（gone）≠ 正常指纹
    await fs.rm(entry);
    const r3 = await computeDevRevision();
    expect(r3).not.toBe(r2);
  });

  it("recordDevLink/listDevLinks：按 appRoot 去重与查询", () => {
    recordDevLink({ appRoot: "/a", appId: "a-app", status: "ready" });
    recordDevLink({ appRoot: "/a", appId: "a-app", status: "ready", overrideInstalled: true });
    recordDevLink({ appRoot: "/b", status: "error", error: "boom" });

    expect(listDevLinks()).toHaveLength(2);
    expect(getDevLinkByAppId("a-app")?.overrideInstalled).toBe(true);
    expect(getDevLinkByAppId("b-app")).toBeUndefined();
  });
});

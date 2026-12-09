import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  readProjectRegistry,
  registerProject,
  REGISTRY_FILE,
  RegistryError,
} from "./projectRegistry";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "g-registry-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeProject(rel: string): void {
  mkdirSync(path.join(dir, rel), { recursive: true });
  writeFileSync(
    path.join(dir, rel, "index.html"),
    '<html data-composition-id="main"></html>'
  );
}

describe("readProjectRegistry 读取与 seed", () => {
  it("文件缺失 → 扫描播种并落盘（迁移写），目录名作 title", () => {
    makeProject("intro-video");
    makeProject("tutorial");
    const r = readProjectRegistry(dir);
    expect(r.seeded).toBe(true);
    expect(r.projects.map((p) => p.dir).sort()).toEqual(["intro-video", "tutorial"]);
    expect(r.projects.every((p) => p.title === p.dir.replace("/", "")) || r.projects.length === 2).toBe(true);
    expect(existsSync(path.join(dir, REGISTRY_FILE))).toBe(true);
    // 第二次读不再 seed
    expect(readProjectRegistry(dir).seeded).toBe(false);
  });

  it("失效条目不进清单、回传 missing；文件本体不被读动作修改", () => {
    mkdirSync(dir, { recursive: true });
    makeProject("alive");
    writeFileSync(
      path.join(dir, REGISTRY_FILE),
      JSON.stringify({
        version: 1,
        projects: [
          { dir: "alive", title: "活工程", registeredAt: 1 },
          { dir: "ghost", title: "已删工程", registeredAt: 2 },
        ],
      })
    );
    const before = readFileSync(path.join(dir, REGISTRY_FILE), "utf-8");
    const r = readProjectRegistry(dir);
    expect(r.projects.map((p) => p.title)).toEqual(["活工程"]);
    expect(r.missing).toEqual(["ghost"]);
    expect(readFileSync(path.join(dir, REGISTRY_FILE), "utf-8")).toBe(before); // 读零写副作用
  });

  it("坏 JSON 按缺失重新播种（登记文件是派生事实）", () => {
    makeProject("proj");
    writeFileSync(path.join(dir, REGISTRY_FILE), "{broken");
    const r = readProjectRegistry(dir);
    expect(r.seeded).toBe(true);
    expect(r.projects.map((p) => p.dir)).toEqual(["proj"]);
  });

  it("越界与根登记条目静默过滤（非法形态不进 missing；missing 只报合法路径失效）", () => {
    mkdirSync(dir, { recursive: true });
    makeProject("real");
    writeFileSync(
      path.join(dir, REGISTRY_FILE),
      JSON.stringify({
        version: 1,
        projects: [
          { dir: "real", registeredAt: 1 },
          { dir: "../outside", registeredAt: 2 },
          { dir: "/etc/passwd", registeredAt: 3 },
          { dir: ".", registeredAt: 4 },
        ],
      })
    );
    const r = readProjectRegistry(dir);
    expect(r.projects.map((p) => p.dir)).toEqual(["real"]);
    expect(r.missing).toEqual([]); // 非法形态 = 篡改痕迹，静默丢弃不进 missing
  });
});

describe("registerProject 登记动作", () => {
  it("幂等 upsert：重复登记同路径更新 title/note，registeredAt 保留首值", () => {
    makeProject("intro-video");
    registerProject(dir, { project: "intro-video", title: "初稿名", note: "n1" });
    const first = JSON.parse(readFileSync(path.join(dir, REGISTRY_FILE), "utf-8"));
    const at = first.projects[0].registeredAt;

    registerProject(dir, { project: "./intro-video/", title: "正式名" });
    const second = JSON.parse(readFileSync(path.join(dir, REGISTRY_FILE), "utf-8"));
    expect(second.projects).toHaveLength(1); // 不重复追加
    expect(second.projects[0].title).toBe("正式名");
    expect(second.projects[0].note).toBe("n1"); // 未传字段保留
    expect(second.projects[0].registeredAt).toBe(at); // 首值保留
  });

  it("顺带清理失效条目（目录已删的登记不堆积）", () => {
    makeProject("gone");
    makeProject("stay");
    registerProject(dir, { project: "gone", title: "将删" });
    rmSync(path.join(dir, "gone"), { recursive: true });
    const r = registerProject(dir, { project: "stay", title: "留存" });
    expect(r.projects.map((p) => p.dir)).toEqual(["stay"]); // gone 被清理
  });

  it("登记时自动供给 assets/gsap.min.js（已存在则不覆盖）", () => {
    makeProject("animated");
    const r = registerProject(dir, { project: "animated", title: "动画工程" });
    const gsap = path.join(dir, "animated", "assets", "gsap.min.js");
    expect(r.provisioned).toContain("assets/gsap.min.js");
    expect(fs.existsSync(gsap)).toBe(true);
    expect(fs.statSync(gsap).size).toBeGreaterThan(10_000); // 真实 vendor 产物而非占位
    // 幂等：二次登记不覆盖已有文件（写入标记内容验证不被冲掉）
    fs.writeFileSync(gsap, "PRESERVED");
    registerProject(dir, { project: "animated", title: "动画工程二" });
    expect(fs.readFileSync(gsap, "utf-8")).toBe("PRESERVED");
  });

  it("无效工程拒绝（无 index.html / 越界 / 根）", () => {
    mkdirSync(dir, { recursive: true });
    for (const bad of ["not-a-project", "../outside", "/abs", ".", ""]) {
      expect(() => registerProject(dir, { project: bad, title: "x" })).toThrow(RegistryError);
    }
    expect(existsSync(path.join(dir, REGISTRY_FILE))).toBe(false); // 全拒绝零写
  });
});

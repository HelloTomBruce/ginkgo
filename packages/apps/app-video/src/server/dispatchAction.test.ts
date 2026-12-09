import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mkdirSync, writeFileSync, utimesSync } from "node:fs";

/**
 * 动作分发网关状态机（spawn / fetch 全 mock，零真 CLI / 零真网络）：
 * 1. video_preview_link：复用（探活通过不再 spawn）/ 死链重启 / 启动失败诊断回传；
 * 2. video_render_status：渲染作业注册表转发（running → done）；
 * 3. 未知动作：toolFailure 语义（success:false + isError）。
 *
 * mock 面：cliBridge 底层的 node:child_process.spawn（preview 长驻进程与 render
 * 作业都从这里起）+ 全局 fetch（previewAlive 的 HEAD 探活）。execFile 保留真实
 * 实现（runHyperframes 只在 timeline/check 面，不在本测试触发路径上）。
 */
const spawnMock = vi.fn();
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: (...args: unknown[]) => spawnMock(...(args as unknown[])) };
});

// runHyperframes（execFile 真跑 CLI）换 noop：切工程守卫的 preview --stop、
// timeline/check 等短命令不在本测试的断言面，真执行只会拖慢测试
vi.mock("../cliBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cliBridge")>();
  return {
    ...actual, // spawnCliProcess（长驻进程）保持真实实现——内部 spawn 已被上方拦截
    runHyperframes: vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 })),
  };
});

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exitCode: number | null = null;
  killed = false;
  kill = vi.fn(() => {
    this.killed = true;
    return true;
  });
}

const children: FakeChild[] = [];
spawnMock.mockImplementation(() => {
  const child = new FakeChild();
  children.push(child);
  return child;
});

/** previewAlive 探活的可控回应：URL → ok 布尔 */
const headAlive = new Map<string, boolean>();
vi.stubGlobal("fetch", ((input: unknown) => {
  const url = String(input);
  return Promise.resolve({ ok: headAlive.get(url.replace(/#.*$/, "")) ?? false });
}) as typeof fetch);

const { dispatchVideoAction } = await import("./dispatchAction");
const { startRenderJob } = await import("./renderJobs");
const { releasePreviewResources } = await import("./previewSession");

const sandboxDirPromise = fs.mkdtemp(path.join(os.tmpdir(), "app-video-dispatch-"));

function makeCtx(sessionId: string, workspaceDir: string) {
  return {
    appId: "video",
    sessionId,
    workspaceDir,
  };
}

describe("dispatchVideoAction 动作网关", () => {
  beforeEach(() => {
    spawnMock.mockClear();
    headAlive.clear();
  });

  afterEach(async () => {
    // 收尾：释放各会话预览注册表（内部 preview --stop 走 runHyperframes/execFile——
    // 本地不会真执行（无工程），异常被 previewSession 内部吞掉）
    const dir = await sandboxDirPromise;
    void dir;
    for (const sid of ["sess-dispatch-a", "sess-dispatch-b", "sess-dispatch-c"]) {
      await releasePreviewResources(sid).catch(() => {});
    }
  });

  /**
   * 驱动一次完整启动：spawnCliProcess 内部有 await resolveCliBin() 间隙，
   * 必须精确等待「本测试新 spawn 的 child」就位（children 数组跨用例累积，
   * >0 判断会命中上一用例的旧 child 而打错对象）。
   */
  async function startAndReady(
    sessionId: string,
    dir: string,
    opts: { port: number; project?: string; alive?: boolean; failWith?: string }
  ) {
    const startLen = children.length;
    const pending = dispatchVideoAction("video_preview_link", {}, makeCtx(sessionId, dir));
    await vi.waitFor(() => expect(children.length).toBe(startLen + 1));
    const child = children[children.length - 1];
    if (opts.failWith) {
      child.stderr.emit("data", opts.failWith);
      child.exitCode = 1;
      child.emit("exit", 1, null);
    } else {
      headAlive.set(`http://localhost:${opts.port}/`, opts.alive ?? false);
      child.stdout.emit(
        "data",
        `Preview ready at http://localhost:${opts.port}/#project/${opts.project ?? "intro-video"}\n`
      );
      child.exitCode = 0;
      child.emit("exit", 0, null);
    }
    return (await pending) as { ok?: boolean; url?: string; project?: string; error?: string };
  }

  it("video_preview_link：首次启动探活成功返回 url+project（原样含 fragment）", async () => {
    const dir = await sandboxDirPromise;
    const r = await startAndReady("sess-dispatch-a", dir, { port: 4173, alive: true });
    expect(r.ok).toBe(true);
    // URL 原样下发（含 fragment；工程真相归服务端——TASK-047 契约）
    expect(r.url).toBe("http://localhost:4173/#project/intro-video");
    expect(r.project).toBe("intro-video");
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("video_preview_link：存活复用不新起进程（探活通过）", async () => {
    const dir = await sandboxDirPromise;
    await startAndReady("sess-dispatch-a", dir, { port: 4173, alive: true });
    const before = spawnMock.mock.calls.length;
    const second = (await dispatchVideoAction(
      "video_preview_link",
      {},
      makeCtx("sess-dispatch-a", dir)
    )) as { ok?: boolean };
    expect(second.ok).toBe(true);
    expect(spawnMock.mock.calls.length).toBe(before); // 零新 spawn：复用存活实例
  });

  it("video_preview_link：死链不外发（探活失败 ok:false）", async () => {
    const dir = await sandboxDirPromise;
    const r = await startAndReady("sess-dispatch-b", dir, { port: 4174, alive: false });
    expect(r.ok).toBe(false); // 死链不外发
    expect(spawnMock.mock.calls.length).toBe(1);
  });

  it("video_preview_link：wrapper 未产出 URL → ok:false + 诊断尾带", async () => {
    const dir = await sandboxDirPromise;
    const r = await startAndReady("sess-dispatch-c", dir, {
      port: 4175,
      failWith: "boom: no composition found",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("预览服务未产出链接");
  }, 20_000);

  it("video_render_status：注册表转发（running → done）", async () => {
    const dir = await sandboxDirPromise;
    const { job, reused } = startRenderJob("sess-dispatch-render", dir);
    expect(reused).toBe(false);
    await vi.waitFor(() => expect(job.child).toBeTruthy());

    const running = (await dispatchVideoAction(
      "video_render_status",
      { jobId: job.id },
      makeCtx("sess-dispatch-render", dir)
    )) as { status?: string };
    expect(running.status).toBe("running");

    (job.child as unknown as FakeChild).emit("exit", 0, null);
    const done = (await dispatchVideoAction(
      "video_render_status",
      { jobId: job.id },
      makeCtx("sess-dispatch-render", dir)
    )) as { status?: string };
    expect(done.status).toBe("done");
  });

  it("未知动作：toolFailure 语义（success:false + isError）", async () => {
    const dir = await sandboxDirPromise;
    const r = (await dispatchVideoAction(
      "bogus_action",
      {},
      makeCtx("sess-dispatch-x", dir)
    )) as { success?: boolean; isError?: boolean; error?: string };
    expect(r.success).toBe(false);
    expect(r.isError).toBe(true);
    expect(r.error).toContain("未知动作");
  });

  it("video_list_projects：空沙箱返回空清单（ok:true）", async () => {
    const dir = await sandboxDirPromise;
    const r = (await dispatchVideoAction(
      "video_list_projects",
      {},
      makeCtx("sess-dispatch-empty", dir)
    )) as { ok?: boolean; projects?: string[] };
    expect(r.ok).toBe(true);
    expect(r.projects).toEqual([]);
  });
});

// ---------- TASK-055：工程选择器（payload.project 透传 / 清单过滤 / 预览切工程） ----------

/** 双工程夹具：a/ 与 b/ 各含 index.html + 变量声明 + renders/ 成片；mtime 受控 */
async function makeTwoProjects(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "app-video-multiproj-"));
  const html = (title: string) =>
    `<!doctype html><html data-composition-variables='[{"id":"headline","type":"string","label":"标题","default":"${title}"}]'><body><div data-composition-id="main"></div></body></html>`;
  for (const [name, title] of [["proj-a", "工程甲"], ["proj-b", "工程乙"]] as const) {
    mkdirSync(path.join(dir, name, "renders"), { recursive: true });
    writeFileSync(path.join(dir, name, "index.html"), html(title));
    writeFileSync(path.join(dir, name, "renders", "clip.mp4"), "fake");
  }
  // mtime 受控：b 比 a 新（「自动」语义应选 b）。listProjectDirs 以【目录】mtime
  // 排序——目录 mtime 来自其内最后写入（renders/clip.mp4），CI 快速连写会并列，
  // 字典序 tie-break 回到 proj-a（0.2.0 CI 实测翻车）。目录/clip.mp4/index.html
  // 三处全部显式 pin，且间隔拉大到 60s，任何文件系统粒度下都确定性成立。
  const t = Date.now();
  for (const [name, offset] of [
    ["proj-a", -60_000],
    ["proj-b", 0],
  ] as const) {
    const when = new Date(t + offset);
    for (const p of [
      path.join(dir, name),
      path.join(dir, name, "index.html"),
      path.join(dir, name, "renders", "clip.mp4"),
    ]) {
      utimesSync(p, when, when);
    }
  }
  return dir;
}

describe("工程选择器（payload.project 透传）", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await makeTwoProjects();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    await releasePreviewResources("sess-multi-a").catch(() => {});
  });

  it("video_list_variables：payload.project 命中目标工程；缺省走自动（最近修改）", async () => {
    const picked = (await dispatchVideoAction(
      "video_list_variables",
      { project: "proj-a" },
      makeCtx("sess-multi", dir)
    )) as { ok?: boolean; project?: string; groups?: { vars: { default?: unknown }[] }[] };
    expect(picked.ok).toBe(true);
    expect(picked.project).toBe("proj-a");
    expect(picked.groups?.[0]?.vars?.[0]?.default).toBe("工程甲");

    // 缺省（自动）：b 的 mtime 更新 → 落在 proj-b
    const auto = (await dispatchVideoAction(
      "video_list_variables",
      {},
      makeCtx("sess-multi", dir)
    )) as { project?: string; groups?: { vars: { default?: unknown }[] }[] };
    expect(auto.project).toBe("proj-b");
    expect(auto.groups?.[0]?.vars?.[0]?.default).toBe("工程乙");
  });

  it("project 越出沙箱被拒绝（safeProjectDir 收敛）", async () => {
    const r = (await dispatchVideoAction(
      "video_list_variables",
      { project: "../outside" },
      makeCtx("sess-multi", dir)
    )) as { success?: boolean; isError?: boolean };
    expect(r.success).toBe(false);
    expect(r.isError).toBe(true);
  });

  it("video_list_renders / video_list_snapshots：按选中工程过滤清单", async () => {
    mkdirSync(path.join(dir, "proj-a", "storyboard"), { recursive: true });
    writeFileSync(path.join(dir, "proj-a", "storyboard", "frame.png"), "fake");

    const all = (await dispatchVideoAction(
      "video_list_renders",
      {},
      makeCtx("sess-multi", dir)
    )) as { renders?: { path?: string }[] };
    expect(all.renders).toHaveLength(2); // 不带 project：跨工程聚合（现行为）

    const filtered = (await dispatchVideoAction(
      "video_list_renders",
      { project: "proj-a" },
      makeCtx("sess-multi", dir)
    )) as { renders?: { path?: string }[] };
    expect(filtered.renders).toHaveLength(1);
    expect(filtered.renders?.[0]?.path).toContain("proj-a/");

    const snaps = (await dispatchVideoAction(
      "video_list_snapshots",
      { project: "proj-a" },
      makeCtx("sess-multi", dir)
    )) as { snapshots?: { path?: string }[] };
    expect(snaps.snapshots).toHaveLength(1);
    expect(snaps.snapshots?.[0]?.path).toContain("proj-a/");
  });

  it("video_preview_link：切工程先停旧再拉新（返回新工程名）", async () => {
    headAlive.set("http://localhost:4180/", true);
    // 首启：显式工程 proj-a（缺省自动语义会选 mtime 最新的 proj-b，与切换目标相同
    // 就触发不了切工程守卫——显式指定才构成「a → b」切换场景）。
    // children 数组跨用例累积——以当前长度为基准等待「本次 spawn」就位
    const firstStart = children.length;
    const first = dispatchVideoAction(
      "video_preview_link",
      { project: "proj-a" },
      makeCtx("sess-multi-a", dir)
    );
    await vi.waitFor(() => expect(children.length).toBe(firstStart + 1));
    const firstChild = children[firstStart];
    firstChild.stdout.emit("data", "Preview ready at http://localhost:4180/#project/proj-a\n");
    firstChild.exitCode = 0;
    firstChild.emit("exit", 0, null);
    await first;
    const startLen = children.length;
    const second = dispatchVideoAction(
      "video_preview_link",
      { project: "proj-b" },
      makeCtx("sess-multi-a", dir)
    );
    await vi.waitFor(() => expect(children.length).toBe(startLen + 1));
    const newChild = children[children.length - 1];
    headAlive.set("http://localhost:4181/", true); // 新实例探活登记
    newChild.stdout.emit("data", "Preview ready at http://localhost:4181/#project/proj-b\n");
    newChild.exitCode = 0;
    newChild.emit("exit", 0, null);
    const r = (await second) as { ok?: boolean; project?: string; url?: string };
    expect(r.ok).toBe(true);
    expect(r.project).toBe("proj-b");
    // 旧 wrapper 已退出（exitCode=0）故无需 SIGKILL——守卫的正确性在于「旧会话
    // 已从注册表移除」：切回 proj-a 不得复用 4180 旧链接，须重新拉起
    const thirdStart = children.length;
    headAlive.set("http://localhost:4182/", true);
    const third = dispatchVideoAction(
      "video_preview_link",
      { project: "proj-a" },
      makeCtx("sess-multi-a", dir)
    );
    await vi.waitFor(() => expect(children.length).toBe(thirdStart + 1));
    const thirdChild = children[children.length - 1];
    thirdChild.stdout.emit("data", "Preview ready at http://localhost:4182/#project/proj-a\n");
    thirdChild.exitCode = 0;
    thirdChild.emit("exit", 0, null);
    const r3 = (await third) as { ok?: boolean; project?: string; url?: string };
    expect(r3.ok).toBe(true);
    expect(r3.project).toBe("proj-a");
    expect(r3.url).toBe("http://localhost:4182/#project/proj-a"); // 非 4180 旧链
  });
});

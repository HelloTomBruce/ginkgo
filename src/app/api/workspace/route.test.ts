// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GET, POST } from "./route";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { resolveWorkspaceContext } from "@/lib/workspaceResolver";
import { resetStorageRootCacheForTesting } from "@/lib/storagePaths";

/**
 * 工作区根随存储根解析：用例必须显式指定临时 GINKGO_HOME，
 * 否则会写到开发机 ~/.ginkgo（全新克隆环境下 CI 也会污染 runner 家目录）。
 */
let tmpHome: string;

beforeAll(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "ginkgo-ws-api-"));
  process.env.GINKGO_HOME = tmpHome;
  resetStorageRootCacheForTesting();
});

afterAll(async () => {
  delete process.env.GINKGO_HOME;
  resetStorageRootCacheForTesting();
  await fs.rm(tmpHome, { recursive: true, force: true }).catch(() => {});
});

describe("GET /api/workspace", () => {
  it("扫描工作区文件树列表", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_api",
    });
    // 写入一个测试文件
    await fs.writeFile(path.join(ws.sandboxDir, "hello.txt"), "world", "utf-8");

    const req = new Request("http://localhost/api/workspace?appId=general&sessionId=test_ws_api");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.appId).toBe("general");
    expect(data.sessionId).toBe("test_ws_api");
    expect(Array.isArray(data.files)).toBe(true);
    const hasHello = data.files.some((f: { name: string }) => f.name === "hello.txt");
    expect(hasHello).toBe(true);
  });

  it("读取指定文件内容", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_api",
    });
    await fs.writeFile(path.join(ws.sandboxDir, "code.ts"), "const x = 42;", "utf-8");

    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&filePath=code.ts"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.path).toBe("code.ts");
    expect(data.content).toBe("const x = 42;");
  });

  it("阻止非法路径逃逸", async () => {
    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&filePath=../../outside.txt"
    );
    const res = await GET(req);
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.error).toContain("越权访问被拒绝");
  });

  it("自动过滤 node_modules、.next、dist 等目录", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_api",
    });
    // 创建 node_modules 和 dist 文件夹及内部文件
    const nmDir = path.join(ws.sandboxDir, "node_modules", "some-pkg");
    await fs.mkdir(nmDir, { recursive: true });
    await fs.writeFile(path.join(nmDir, "index.js"), "module.exports = {};", "utf-8");

    const distDir = path.join(ws.sandboxDir, "dist");
    await fs.mkdir(distDir, { recursive: true });
    await fs.writeFile(path.join(distDir, "bundle.js"), "console.log(1);", "utf-8");

    const req = new Request("http://localhost/api/workspace?appId=general&sessionId=test_ws_api");
    const res = await GET(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    const filePaths = data.files.map((f: { path: string }) => f.path);
    // 确保没有 node_modules 和 dist 及其内部文件
    expect(filePaths.some((p: string) => p.includes("node_modules"))).toBe(false);
    expect(filePaths.some((p: string) => p.includes("dist"))).toBe(false);
  });

  it("对二进制文件返回预览占位，避免 utf-8 乱码", async () => {
    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&filePath=icon.png"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.isBinary).toBe(true);
    expect(data.content).toContain("二进制文件");
  });

  it("action=git_status 查询工作区 Git 状态", async () => {
    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&action=git_status"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(typeof data.isGitRepo).toBe("boolean");
    expect(Array.isArray(data.changes)).toBe(true);
  });


  it("文件树扫描过滤点开头的目录与文件", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_tree_filter",
    });
    const sandbox = ws.sandboxDir;
    await fs.mkdir(path.join(sandbox, ".hidden-dir"), { recursive: true });
    await fs.writeFile(path.join(sandbox, ".hidden-dir", "x.txt"), "x");
    await fs.writeFile(path.join(sandbox, ".env.local"), "SECRET=1");
    await fs.writeFile(path.join(sandbox, ".esbuild"), "marker");
    await fs.writeFile(path.join(sandbox, "visible.txt"), "ok");

    const res = await GET(
      new Request(
        "http://localhost/api/workspace?appId=general&sessionId=test_tree_filter"
      )
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    const names = (data.files ?? []).map((f: { name: string }) => f.name);
    expect(names).toContain("visible.txt");
    for (const n of names) {
      expect(n.startsWith("."), `点开头条目不应出现: ${n}`).toBe(false);
    }
  });

  it("git_status：压缩/二进制文件不读取内容（binary 标记，防大文件炸前端）", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_git_binary",
    });
    const sandbox = ws.sandboxDir;
    const git = (args: string[]) =>
      execFileAsync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: sandbox,
      });
    await git(["init", "-q"]);
    await fs.writeFile(path.join(sandbox, "a.txt"), "hello");
    await git(["add", "."]);
    await git(["commit", "-q", "-m", "init"]);

    // 场景 1：新增 zip（扩展名黑名单）；场景 2：无扩展名 NUL 二进制（嗅探）
    await fs.writeFile(path.join(sandbox, "a.txt"), "changed");
    await fs.writeFile(
      path.join(sandbox, "bundle.zip"),
      Buffer.from("PK\x03\x04" + "x".repeat(2048))
    );
    await fs.writeFile(
      path.join(sandbox, "blobdata"),
      Buffer.concat([Buffer.alloc(1024, 0x41), Buffer.alloc(16)]) // 含 NUL 字节
    );

    const res = await GET(
      new Request(
        "http://localhost/api/workspace?appId=general&sessionId=test_git_binary&action=git_status"
      )
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    const zip = data.changes.find((c: { path: string }) => c.path === "bundle.zip");
    const blob = data.changes.find((c: { path: string }) => c.path === "blobdata");
    expect(zip?.binary).toBe(true);
    expect(zip?.diff).toBeUndefined();
    expect(blob?.binary).toBe(true);
    expect(blob?.diff).toBeUndefined();
    // 文本文件的 diff 正常返回
    const txt = data.changes.find((c: { path: string }) => c.path === "a.txt");
    expect(txt?.diff).toContain("+changed");
  });

  it("POST /api/workspace 在沙箱执行轻量终端命令", async () => {
    const req = new Request("http://localhost/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId: "general",
        sessionId: "test_ws_api",
        command: "echo 'hello terminal'",
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.stdout).toContain("hello terminal");
    expect(data.exitCode).toBe(0);
  });

  it("raw=true 输出图片时携带 nosniff 与私有缓存语义", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_api",
    });
    // 写入带 PNG 魔数的真实二进制（1x1 透明 PNG）
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64"
    );
    await fs.writeFile(path.join(ws.sandboxDir, "shot.png"), pngBytes);

    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&filePath=shot.png&raw=true"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=60");
  });

  it("raw=true 时 SVG 不做同源内联（防 Stored-XSS），回落 octet-stream 下载语义", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_api",
    });
    await fs.writeFile(
      path.join(ws.sandboxDir, "untrusted.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "utf-8"
    );

    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_api&filePath=untrusted.svg&raw=true"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).not.toBe("image/svg+xml");
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("action=context 返回 AppWorkspaceContextInfo 上下文信息", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "general",
      sessionId: "test_ws_context",
    });

    const req = new Request(
      "http://localhost/api/workspace?appId=general&sessionId=test_ws_context&action=context"
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.workspace).toMatchObject({
      id: "ws_default",
      name: "默认工作区",
      sandboxDir: ws.sandboxDir,
      isGitRepo: false,
    });
  });
});

describe("GET /api/workspace raw 分支（媒体直出与 Range）", () => {
  it("mp4 在 MIME 白名单内直出（200 + video/mp4 + Accept-Ranges）", async () => {
    const ws = await resolveWorkspaceContext({
      appId: "video",
      sessionId: "range_test",
    });
    const mp4 = path.join(ws.sandboxDir, "renders", "out.mp4");
    await fs.mkdir(path.dirname(mp4), { recursive: true });
    await fs.writeFile(mp4, Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(2048, 7)]));

    const url = `http://localhost/api/workspace?appId=video&sessionId=range_test&filePath=${encodeURIComponent(mp4)}&raw=true`;
    const res = await GET(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("Range 前缀请求回 206 + Content-Range（nosniff 同样在位）", async () => {
    const url = `http://localhost/api/workspace?appId=video&sessionId=range_test&filePath=${encodeURIComponent(
      path.join("renders", "out.mp4")
    )}&raw=true`;
    const res = await GET(
      new Request(url, { headers: { Range: "bytes=0-1023" } })
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("content-range")).toMatch(/^bytes 0-1023\/\d+$/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const body = await res.arrayBuffer();
    expect(body.byteLength).toBe(1024);
  });

  it("后缀区间 bytes=-N 回末 N 字节", async () => {
    const url = `http://localhost/api/workspace?appId=video&sessionId=range_test&filePath=${encodeURIComponent(
      path.join("renders", "out.mp4")
    )}&raw=true`;
    const res = await GET(new Request(url, { headers: { Range: "bytes=-100" } }));
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toMatch(/bytes \d+-\d+\/\d+$/);
    expect((await res.arrayBuffer()).byteLength).toBe(100);
  });

  it("起点越界回 416 + bytes */size", async () => {
    const url = `http://localhost/api/workspace?appId=video&sessionId=range_test&filePath=${encodeURIComponent(
      path.join("renders", "out.mp4")
    )}&raw=true`;
    const res = await GET(new Request(url, { headers: { Range: "bytes=99999999-" } }));
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toMatch(/^bytes \*\/\d+$/);
  });
});

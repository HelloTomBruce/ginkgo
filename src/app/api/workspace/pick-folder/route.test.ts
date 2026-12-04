// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import os from "node:os";
import fs from "node:fs/promises";
import { POST } from "./route";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    default: {
      ...actual,
      platform: vi.fn(() => "darwin"),
    },
    platform: vi.fn(() => "darwin"),
  };
});

vi.mock("node:child_process", () => ({
  exec: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    default: {
      ...actual,
      stat: vi.fn(),
    },
    stat: vi.fn(),
  };
});

vi.mock("@/lib/workspaceStore", () => ({
  workspaceStore: {
    create: vi.fn().mockImplementation(async (data) => ({
      id: "ws_mock_id",
      name: data.name,
      path: data.path,
      appId: data.appId,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    })),
  },
}));

/** 让 fs.stat 认为目标路径是真实目录 */
function stubDirectory() {
  vi.mocked(fs.stat).mockResolvedValue({
    isDirectory: () => true,
  } as unknown as Awaited<ReturnType<typeof fs.stat>>);
}

/** 让 fs.stat 认为目标路径是普通文件 */
function stubFile() {
  vi.mocked(fs.stat).mockResolvedValue({
    isDirectory: () => false,
  } as unknown as Awaited<ReturnType<typeof fs.stat>>);
}

/** 让 fs.stat 抛错（目录不存在） */
function stubMissing() {
  vi.mocked(fs.stat).mockRejectedValue(new Error("ENOENT"));
}

function pickerRequest(body: Record<string, unknown> = {}) {
  return new Request("http://localhost/api/workspace/pick-folder", {
    method: "POST",
    body: JSON.stringify({ appId: "general", ...body }),
  });
}

describe("POST /api/workspace/pick-folder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(os.platform).mockReturnValue("darwin");
  });

  describe("手输路径模式（全平台确定性入口）", () => {
    it("macOS 传 path 时直接校验并注册，不唤起系统选择器", async () => {
      const { exec } = await import("node:child_process");
      stubDirectory();

      const res = await POST(pickerRequest({ path: "/Users/test/my-project" }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe("/Users/test/my-project");
      expect(data.workspace.name).toBe("my-project");
      // 关键：显式路径不得触发 GUI 选择器（否则后台运行时会静默失败）
      expect(exec).not.toHaveBeenCalled();
    });

    it("非 macOS 也支持传 path（旧实现只在非 macOS 分支受理）", async () => {
      vi.mocked(os.platform).mockReturnValue("linux");
      stubDirectory();

      const res = await POST(pickerRequest({ path: "/var/projects/demo" }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe("/var/projects/demo");
    });

    it("展开 ~ 为用户主目录", async () => {
      stubDirectory();

      const res = await POST(pickerRequest({ path: "~/code/demo" }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe(`${os.homedir()}/code/demo`);
    });

    it("路径不存在 → 400 且给出可读原因", async () => {
      stubMissing();

      const res = await POST(pickerRequest({ path: "/nope/missing" }));
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("目录不存在");
    });

    it("相对路径 → 400（避免被解析到服务进程 cwd 的运行时目录）", async () => {
      stubDirectory();

      const res = await POST(pickerRequest({ path: "code/my-project" }));
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("请填写绝对路径");
    });

    it("路径是文件而非目录 → 400", async () => {
      stubFile();

      const res = await POST(pickerRequest({ path: "/tmp/a.txt" }));
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("不是目录");
    });
  });

  describe("系统选择器模式（best-effort）", () => {
    it("macOS: 用户取消返回 canceled: true", async () => {
      const { exec } = await import("node:child_process");
      (exec as unknown as ReturnType<typeof vi.fn>).mockImplementation((_cmd, _opts, callback) => {
        callback(new Error("User canceled. (-128)"), { stdout: "", stderr: "" });
      });

      const res = await POST(pickerRequest());
      expect(res.status).toBe(200);
      expect((await res.json()).canceled).toBe(true);
    });

    it("macOS: 选中目录后校验并创建", async () => {
      const { exec } = await import("node:child_process");
      (exec as unknown as ReturnType<typeof vi.fn>).mockImplementation((_cmd, _opts, callback) => {
        callback(null, { stdout: "/Users/test/my-project/\n", stderr: "" });
      });
      stubDirectory();

      const res = await POST(pickerRequest());
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe("/Users/test/my-project");
      expect(data.workspace.name).toBe("my-project");
    });

    it("macOS: 选择器不可用时返回 502 + pickerUnavailable（客户端据此引导手输）", async () => {
      const { exec } = await import("node:child_process");
      (exec as unknown as ReturnType<typeof vi.fn>).mockImplementation((_cmd, _opts, callback) => {
        callback(new Error("Not authorized to send Apple events (-1743)"), {
          stdout: "",
          stderr: "",
        });
      });

      const res = await POST(pickerRequest());
      expect(res.status).toBe(502);
      const data = await res.json();
      expect(data.pickerUnavailable).toBe(true);
      expect(data.error).toContain("请直接填写绝对路径");
    });

    it("macOS: 选择器超时（killed/signal）按取消处理，不误判为不可用", async () => {
      const { exec } = await import("node:child_process");
      (exec as unknown as ReturnType<typeof vi.fn>).mockImplementation((_cmd, _opts, callback) => {
        const err = Object.assign(new Error("Command failed"), {
          killed: true,
          signal: "SIGTERM",
        });
        callback(err, { stdout: "", stderr: "" });
      });

      const res = await POST(pickerRequest());
      expect(res.status).toBe(200);
      expect((await res.json()).canceled).toBe(true);
    });

    it("非 macOS 未传 path → 400 + pickerUnavailable", async () => {
      vi.mocked(os.platform).mockReturnValue("linux");

      const res = await POST(pickerRequest());
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.pickerUnavailable).toBe(true);
      expect(data.error).toContain("不支持原生文件夹对话框");
    });
  });
});

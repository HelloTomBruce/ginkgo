// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import { POST, resetPickerInFlightForTesting } from "./route";
import { pickNativeDirectory } from "@/lib/nativeFolderPicker";

/**
 * 原生选择器模块整体 mock：路由层只验证「三态 outcome → HTTP 契约」的映射
 * 与防叠框锁；osascript/PowerShell/zenity 的命令与失败分类归
 * nativeFolderPicker 自身的单测（见 nativeFolderPicker.test.ts）。
 */
vi.mock("@/lib/nativeFolderPicker", () => ({
  pickNativeDirectory: vi.fn(),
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

const mockedPick = vi.mocked(pickNativeDirectory);

describe("POST /api/workspace/pick-folder", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPickerInFlightForTesting();
  });

  afterEach(() => {
    resetPickerInFlightForTesting();
  });

  describe("手输路径模式（全平台确定性入口）", () => {
    it("传 path 时直接校验并注册，不唤起系统选择器", async () => {
      stubDirectory();

      const res = await POST(pickerRequest({ path: "/Users/test/my-project" }));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe("/Users/test/my-project");
      expect(data.workspace.name).toBe("my-project");
      // 关键：显式路径不得触发 GUI 选择器（否则后台运行时会静默失败）
      expect(mockedPick).not.toHaveBeenCalled();
    });

    it("非 macOS 平台传 path 同样受理（选择器不可用时的确定性兜底）", async () => {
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
      expect(data.workspace.path).toMatch(/\/code\/demo$/);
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

  describe("系统选择器模式（三态 + 防叠框）", () => {
    it("选中目录 → 校验并创建（200 + workspace）", async () => {
      mockedPick.mockResolvedValue({
        status: "picked",
        path: "/Users/test/my-project",
      });
      stubDirectory();

      const res = await POST(pickerRequest());
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.workspace.path).toBe("/Users/test/my-project");
      expect(data.workspace.name).toBe("my-project");
      expect(mockedPick).toHaveBeenCalledTimes(1);
    });

    it("用户取消 → 200 {canceled:true}（正常分支，前端静默关闭）", async () => {
      mockedPick.mockResolvedValue({ status: "cancelled" });

      const res = await POST(pickerRequest());
      expect(res.status).toBe(200);
      expect((await res.json()).canceled).toBe(true);
    });

    it("选择器不可用 → 503 + pickerUnavailable + 可执行 hint", async () => {
      mockedPick.mockResolvedValue({
        status: "unavailable",
        reason: "找不到 zenity",
        hint: "缺少 zenity：Debian/Ubuntu 执行 `sudo apt install zenity`。",
      });

      const res = await POST(pickerRequest());
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.pickerUnavailable).toBe(true);
      expect(data.error).toContain("无法唤起系统文件夹选择器");
      expect(data.hint).toContain("zenity");
    });

    it("防叠框：已有选择框在等待时，第二个请求 → 409 PICKER_BUSY", async () => {
      // 第一个请求挂起（模拟用户正面对着原生框）
      let release!: (v: { status: "cancelled" }) => void;
      mockedPick.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          })
      );

      const first = POST(pickerRequest());
      // 显式等第一个请求越过 json 解析、真正拿到锁（release 已赋值）再发第二个，
      // 消除对微任务调度顺序的依赖（否则两个请求谁先拿锁是不确定的）
      await vi.waitFor(() => {
        if (release === undefined) throw new Error("first request not holding lock yet");
      });

      const second = await POST(pickerRequest());

      expect(second.status).toBe(409);
      const secondData = await second.json();
      expect(secondData.code).toBe("PICKER_BUSY");

      release({ status: "cancelled" });
      expect((await (await first).json()).canceled).toBe(true);
      // 收尾后锁释放，新请求恢复正常
      mockedPick.mockResolvedValue({ status: "cancelled" });
      const third = await POST(pickerRequest());
      expect(third.status).toBe(200);
    });

    it("选择器抛错 → 500 兜底（不把异常抛给调用方）", async () => {
      mockedPick.mockRejectedValue(new Error("boom"));

      const res = await POST(pickerRequest());
      expect(res.status).toBe(500);
      expect((await res.json()).error).toBe("boom");
    });
  });
});

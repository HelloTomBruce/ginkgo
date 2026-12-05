// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  PICKER_TIMEOUT_MS,
  pickerCommand,
  classifyStdout,
  classifyFailure,
  pickNativeDirectory,
} from "./nativeFolderPicker";

/**
 * 三态分类与跨平台命令的单元测试。
 * 平台差异全部经 options 注入（platform / run），不真跑外部命令。
 */
describe("nativeFolderPicker", () => {
  describe("pickerCommand 平台映射", () => {
    it("darwin → osascript，且不带 System Events activate（TCC 权限陷阱回归守卫）", () => {
      const cmd = pickerCommand("darwin");
      expect(cmd?.cmd).toBe("osascript");
      expect(cmd?.args.join(" ")).toContain("choose folder");
      expect(cmd?.args.join(" ")).not.toContain("System Events");
    });

    it("win32 → PowerShell FolderBrowserDialog；linux → zenity", () => {
      expect(pickerCommand("win32")?.cmd).toBe("powershell");
      expect(pickerCommand("linux")?.cmd).toBe("zenity");
    });

    it("未知平台 → null（调用方报 unavailable）", () => {
      expect(pickerCommand("sunos" as NodeJS.Platform)).toBeNull();
    });

    it("超时上限为 10 分钟（用户可能挂着对话框去做别的事）", () => {
      expect(PICKER_TIMEOUT_MS).toBe(10 * 60_000);
    });
  });

  describe("classifyStdout", () => {
    it("有路径输出 → picked（去除首尾空白）", () => {
      expect(classifyStdout("/Users/test/demo/\n")).toEqual({
        status: "picked",
        path: "/Users/test/demo/",
      });
    });

    it("空输出 → cancelled（Windows/部分 zenity 的取消形态）", () => {
      expect(classifyStdout("")).toEqual({ status: "cancelled" });
      expect(classifyStdout("   \n")).toEqual({ status: "cancelled" });
    });
  });

  describe("classifyFailure 失败分类", () => {
    it("osascript 取消（-128 / 用户已取消 / User canceled）→ cancelled", () => {
      for (const stderr of [
        "execution error: 用户已取消。 (-128)",
        "User canceled. (-128)",
      ]) {
        expect(classifyFailure("darwin", { stderr })).toEqual({
          status: "cancelled",
        });
      }
    });

    it("zenity 取消（退出码 1 且无 stderr）→ cancelled", () => {
      expect(
        classifyFailure("linux", { code: 1, stderr: "" })
      ).toEqual({ status: "cancelled" });
    });

    it("命令缺失（ENOENT）→ unavailable + 可安装 hint", () => {
      const outcome = classifyFailure("linux", {
        code: "ENOENT",
        message: "spawn zenity ENOENT",
      });
      expect(outcome.status).toBe("unavailable");
      if (outcome.status === "unavailable") {
        expect(outcome.reason).toContain("zenity");
        expect(outcome.hint).toContain("apt install zenity");
      }
    });

    it("超时（killed + signal）→ unavailable 超时原因，不误判为取消", () => {
      const outcome = classifyFailure("darwin", {
        killed: true,
        signal: "SIGTERM",
        message: "Command failed: osascript -e …",
      });
      expect(outcome.status).toBe("unavailable");
      if (outcome.status === "unavailable") {
        expect(outcome.reason).toContain("超时");
      }
    });

    it("TCC 权限拒绝（-1743）→ unavailable 并透传原因", () => {
      const outcome = classifyFailure("darwin", {
        message: "Not authorized to send Apple events (-1743)",
      });
      expect(outcome.status).toBe("unavailable");
      if (outcome.status === "unavailable") {
        expect(outcome.reason).toContain("-1743");
      }
    });
  });

  describe("pickNativeDirectory 注入式端到端", () => {
    it("runner 成功输出路径 → picked", async () => {
      const outcome = await pickNativeDirectory({
        platform: "darwin",
        run: async () => ({ stdout: "/tmp/demo\n", stderr: "" }),
      });
      expect(outcome).toEqual({ status: "picked", path: "/tmp/demo" });
    });

    it("runner 以取消错误退出 → cancelled（不抛错）", async () => {
      const outcome = await pickNativeDirectory({
        platform: "darwin",
        run: async () => {
          const err = new Error("User canceled. (-128)") as Error & {
            stderr?: string;
          };
          err.stderr = "execution error: User canceled. (-128)";
          throw err;
        },
      });
      expect(outcome).toEqual({ status: "cancelled" });
    });

    it("未知平台 → unavailable 且不调用 runner", async () => {
      const run = vi.fn();
      const outcome = await pickNativeDirectory({
        platform: "sunos" as NodeJS.Platform,
        run,
      });
      expect(outcome.status).toBe("unavailable");
      expect(run).not.toHaveBeenCalled();
    });
  });
});

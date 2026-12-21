import fssync from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppActionContext, AppServerContext } from "./types";

/**
 * @ginkgolab/app-sdk · 测试套件（子出口 `./testing`，S6）。
 *
 * 应用作者的服务端上下文桩——避免每个应用各自发明 ctx mock（脚手架模板附带
 * 同款示例测试）。纯对象构造、零框架依赖；需要真实临时沙箱目录时由调用方
 * 自行 mkdtemp 后经 sandboxDir / workspaceDir 注入（本模块不替调用方管文件）。
 */

export interface MockServerContextOptions {
  appId?: string;
  sessionId?: string;
  /** 会话档位（缺省 "build"——全量工具档；plan 档会触发 readonly 装配语义） */
  mode?: "plan" | "build";
  /** 会话沙箱物理目录（提供时注入 ctx.workspace；缺省不挂工作区） */
  sandboxDir?: string;
  locale?: string;
  outputLocale?: string;
  userQuery?: string;
}

/** 构造 AppServerContext 测试桩（字段按需注入，未提供的不出现） */
export function createMockServerContext(
  opts: MockServerContextOptions = {}
): AppServerContext {
  const ctx = {
    appId: opts.appId ?? "test-app",
    sessionId: opts.sessionId ?? "sess-mock",
    mode: opts.mode ?? "build",
    ...(opts.locale ? { locale: opts.locale } : {}),
    ...(opts.outputLocale ? { outputLocale: opts.outputLocale } : {}),
    ...(opts.userQuery ? { userQuery: opts.userQuery } : {}),
    ...(opts.sandboxDir
      ? {
          workspace: {
            appId: opts.appId ?? "test-app",
            sessionId: opts.sessionId ?? "sess-mock",
            sandboxDir: opts.sandboxDir,
          },
        }
      : {}),
  };
  return ctx as AppServerContext;
}

export interface MockActionContextOptions {
  appId?: string;
  sessionId?: string;
  /** 工作区物理目录（缺省 OS 临时目录——动作处理器只读场景够用） */
  workspaceDir?: string;
}

/** 构造 AppActionContext 测试桩（默认工作区目录自动创建，写入场景开箱可用） */
export function createMockActionContext(
  opts: MockActionContextOptions = {}
): AppActionContext {
  const workspaceDir =
    opts.workspaceDir ?? path.join(os.tmpdir(), "ginkgo-mock-workspace");
  if (!opts.workspaceDir) {
    fssync.mkdirSync(workspaceDir, { recursive: true });
  }
  return {
    appId: opts.appId ?? "test-app",
    sessionId: opts.sessionId ?? "sess-mock",
    workspaceDir,
  };
}

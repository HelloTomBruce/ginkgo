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


// ===== C4 门禁语义桩（详设 docs/track-c-plan.md §4） =====
// ⚠️ 定位声明：以下桩**模拟宿主语义**供应用单测快速反馈（复用 L0 同源函数，
// 非重新实现执法）；执法点在宿主（gateAppTools/executionGate），桩不是执法——
// 发布前仍须 `ginkgo app verify` 集成验证。

import { filterToolsByPermission } from "./permissions";
import {
  matchApprovalRuleForTool,
  type ToolApprovalMatch,
} from "./contracts/approval";
import type { AppPermission } from "./contracts/manifest";
import type { AppToolApprovalRule } from "./contracts/client";

export interface SimulateToolGateInput {
  tools: Record<string, unknown>;
  /** 工具名 → 所需权限（server.toolPermissions 声明面） */
  toolPermissions: Record<string, AppPermission>;
  /** 用户授权：fullAccess 通配 或 有限权限集（apps-state grants 语义） */
  grants:
    | { fullAccess: true; grantedPermissions?: string[] }
    | { fullAccess?: false; grantedPermissions: string[] };
}

export interface SimulateToolGateResult {
  /** 门禁后幸存的工具表（可直接断言键集） */
  tools: Record<string, unknown>;
  /** 被剥离的工具与原因（含 L0 人读 detail——诚实透传，评审 R2） */
  stripped: Record<string, { reason: string; detail?: string }>;
}

/**
 * 模拟宿主 gateAppTools 的 default-deny 剥离语义：未映射工具 = policy-missing、
 * 已映射但权限不在 grants = permission-not-granted（trust 豁免不模拟——那是
 * 安装面语义，应用单测按第三方判定演练）。
 */
export function simulateToolGate(input: SimulateToolGateInput): SimulateToolGateResult {
  const result = filterToolsByPermission({
    appId: "test-app",
    grants: {
      fullAccess: input.grants.fullAccess === true,
      grantedPermissions: input.grants.grantedPermissions ?? [],
    },
    toolPermissions: input.toolPermissions,
    tools: input.tools,
  });
  return result as unknown as SimulateToolGateResult;
}

/**
 * 模拟工具审批规则求值（A1 服务端口径：condition 异常 fail-closed）——
 * L0 matchApprovalRuleForTool 直通，与宿主审批门同一判定源。
 */
export function simulateApprovalMatch(
  rules: readonly (AppToolApprovalRule)[],
  toolName: string,
  args: Record<string, unknown> | undefined
): ToolApprovalMatch | undefined {
  return matchApprovalRuleForTool(rules, toolName, args);
}

export interface MockAppStorageEntry {
  value: unknown;
}

/**
 * 内存版应用私有存储（createAppStorage 同语义、零 fs——单测不落盘）：
 * collection 增量合并语义与真实通道一致（get/update/原子 set）。
 */
export function createMockAppStorage(): {
  collection<T>(name: string): {
    get(): Promise<T | undefined>;
    set(value: T): Promise<void>;
    update(fn: (prev: T | undefined) => T): Promise<T>;
  };
} {
  const collections = new Map<string, unknown>();
  return {
    collection<T>(name: string) {
      return {
        async get(): Promise<T | undefined> {
          return collections.get(name) as T | undefined;
        },
        async set(value: T): Promise<void> {
          collections.set(name, value);
        },
        async update(fn: (prev: T | undefined) => T): Promise<T> {
          const next = fn(collections.get(name) as T | undefined);
          collections.set(name, next);
          return next;
        },
      };
    },
  };
}

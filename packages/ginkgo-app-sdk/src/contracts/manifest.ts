/**
 * @ginkgolab/app-sdk · 应用清单域
 * AppManifest / 生命周期契约 / 安装与健康检查上下文 / 环境校验报告 /
 * AppPackageDefinition（完整应用包定义）。
 * 本文件为 types.ts 按域拆分的物理归位（类型语义零变化，
 * 见 docs/package-structure-remediation-plan.md P1-②）。
 */
import type { AppClientContract } from "./client";
import type { AppServerContract } from "./server";

/**
 * @ginkgolab/app-sdk
 *
 * UiSpec 平台应用规范协议底座。
 * 遵循「外层暴露插槽 (Slots)，应用声明扩展点；能力归属于应用」的设计哲学。
 */

export type AppPermission =
  | "datasources.read"
  | "workspace.read"
  | "workspace.write"
  | "shell.execute"
  | "network.outbound"
  | "mcp.access"
  /** MCP 工具面消费门（A3，详设 security-track-a-plan.md §3）：声明/授权后该应用轮次才挂载已启用 MCP 工具——区别于 mcp.access 的只读目录（ctx.mcp listTools 元数据） */
  | "mcp.tools"
  /** 应用私有持久化（平台存储区 data/apps/<appId>/，S2；ctx.storage 注入门） */
  | "app.storage";

export interface AppInstallContext {
  workspaceDir: string;
  configDir: string;
  pluginsDir: string;
}

export interface AppHealthCheckContext {
  configDir: string;
  env?: Record<string, string | undefined>;
}

export interface AppHealthCheckResult {
  healthy: boolean;
  status: "ready" | "degraded" | "missing_deps";
  missingCapabilities?: string[];
  remediationGuide?: string;
  message?: string;
}

/**
 * 环境校验单项（安装期/升级期环境探测的最小报告单元）。
 *
 * 职责边界：**应用侧写探测逻辑与文案，底座负责执行时机与守卫**——
 * checkEnvironment 由应用实现（探测什么、怎么探、是否 required），
 * 宿主安装器负责何时执行、超时、结果聚合与 UI 提示渲染。
 */
export interface EnvCheckItem {
  /**
   * 稳定标识，如 "node-version"。**单次报告内必须唯一**——UI 键控
   * （React key）与审计留痕（config/apps.json 快照）均依赖唯一性，
   * 重复 id 会导致键冲突与审计歧义；底座不做去重，由应用自律保证。
   */
  id: string;
  /** 展示标题，如 "Node.js 版本" */
  title: string;
  /** ready 满足 / degraded 可用但有降级（可继续） / missing 缺失 */
  status: "ready" | "degraded" | "missing";
  /**
   * missing 时是否建议阻断：true → 安装面板红色强提示（仍保留用户
   * 「仍然安装」决策权）；false → 黄色提示。degraded 项忽略本字段。
   */
  required: boolean;
  /** 实测明细，如 "v25.0.0（要求 ≥ 22.19.0）" */
  detail?: string;
  /** 修复指引，如 "brew upgrade node" */
  remediationGuide?: string;
}

/**
 * 环境校验报告（AppServerContract.checkEnvironment 的返回形状）。
 *
 * 一次实现、两处消费：安装/升级期由底座安装器执行（浅探测、非阻断、
 * 结果随安装响应返回并快照留痕）；运行期由 healthCheck 复用同一探测
 * （深探测、30s 缓存）驱动应用健康徽章。
 */
export interface EnvCheckReport {
  /** 聚合态：任一 required+missing → missing_deps；任一 degraded → degraded */
  status: "ready" | "degraded" | "missing_deps";
  items: EnvCheckItem[];
  /**
   * 执行元信息：应用可预填探测自耗时（如自测 durationMs），底座安装器
   * 执行时以墙钟耗时覆盖。
   */
  meta?: { durationMs?: number };
}

export interface AppLifecycleContract {
  /** 应用安装时触发：准备目录、预置文件等 */
  onInstall?: (ctx: AppInstallContext) => Promise<{ success: boolean; message?: string }>;
  /** 应用卸载时触发：清理缓存、断开外部连接等 */
  onUninstall?: (ctx: AppInstallContext) => Promise<void>;
  /** 应用更新时触发：执行数据或状态迁移 */
  onUpdate?: (ctx: AppInstallContext, fromVersion: string, toVersion: string) => Promise<void>;
  /** 运行前健康检查探针：返回能力满足情况及修复指引 */
  onHealthCheck?: (ctx: AppHealthCheckContext) => Promise<AppHealthCheckResult>;
}

export interface AppManifest {
  /** 唯一标识，如 "analytics", "general", "devops" */
  id: string;
  /** 应用展示名，如 "智能数据分析师", "通用智能助手" */
  name: string;
  /** 简要描述 */
  description: string;
  /** 图标标识（支持 Lucide 图标名） */
  icon: string;
  /** 版本号 */
  version?: string;
  /**
   * 应用要求的平台版本范围（semver 子集：`>=a.b.c` / `^a.b.c` / 空格组合，详见
   * compatibility.ts）。声明后宿主装载时强校验：不满足 → 不注册，错误直接可见。
   * **未声明视为未知旧包：0.3.x 放行 + 告警"未验证"，0.4 收紧为拒绝。**
   */
  engines?: { platform?: string };
  /**
   * 客户端运行期 ABI：应用编译时针对的 `window.__GINKGO_RUNTIME__` 形状版本
   * （整数，只增不减）。应用 ABI 高于宿主 → 拒绝装载；低于 → 允许（宿主向后兼容）。
   */
  clientAbi?: number;
  /** 关联 npm 包名称，如 "@ginkgolab/app-design" */
  package?: string;
  /** 业务分类，如 "数据智能", "通用助理", "研发效能" */
  category?: string;
  /** 标签 */
  tags?: string[];
  /** 作者或团队 */
  author?: string;
  /**
   * 客户端组件入口（npm 安装形态专用，领域中立机制）。
   *
   * 第三方应用经 npm 安装后，其客户端插槽组件与运行期函数无法随
   * `clientProjection` 纯数据投影送达浏览器。声明本字段后，宿主经
   * `GET /api/apps/[appId]/client-entry` 下发该入口（包内相对路径，如
   * `dist/client-runtime.global.js`），浏览器以 IIFE 加载并由宿主从全局注册表取回
   * `AppClientRuntimeExports`（含 `WorkspaceComponent`、`InputAccessoryComponent`、
   * `uiSpecLibrary`、`sidebarTabs`、`sidebarQuickActions`、`settingsSections`、
   * `toolRenderers`、`approvalRules`、`resolvePresetQueries`）。
   *
   * 约定（构建侧）：入口须打包为 **IIFE + globalName `__GINKGO_PLUGIN__`**，
   * `react` / `react/jsx-runtime` 走 `window.__GINKGO_RUNTIME__`（宿主注入的
   * 同一 React 实例），其余依赖内联。
   *
   * 未声明时宿主不尝试加载客户端组件，工作台回落宿主通用文件产物视图。
   */
  clientEntry?: string;
  /**
   * 产物自包含的依赖清单（安装态供给契约：安装器按它判定「产物已自包含 →
   * 零安装」，不反向解析 bundle 内容）。
   *
   * 枚举 server/install 产物已内联的 npm 包名；`@ginkgolab/app-build` 在构建期
   * 断言：`bundledDeps` 必须与产物实际内联面（dist 外部 import 扫描）逐项相等，
   * 不一致即构建失败。安装器消费本字段做「产物已供给 → 零安装」判定——不反向
   * 解析 bundle 内容（契约先行）。
   *
   * 未声明 = 旧包：所有依赖按 §3.2 分支 1/3/4 供给（向后兼容）。
   */
  bundledDeps?: string[];
  /** 最小权限申请声明清单 */
  permissions?: AppPermission[];
  /** 应用生命周期钩子 */
  lifecycle?: AppLifecycleContract;
}
/**
 * 完整应用包定义（App Package Definition）
 */
export interface AppPackageDefinition {
  manifest: AppManifest;
  client: AppClientContract;
  server: AppServerContract;
}

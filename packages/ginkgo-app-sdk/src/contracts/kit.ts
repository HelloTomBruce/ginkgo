/**
 * @ginkgolab/app-sdk · 能力工具集规格契约（S1 app-kit，docs/iteration-plan-v0.5.md §4.1）
 *
 * 归属 L0 的理由：工具装配是「机制」不是「语义」——组合器实现住在 L2 聚合包
 * `@ginkgolab/app-kit`（唯一允许 import 能力包的聚合位，架构边界 K2 白名单单向），
 * 但规格契约必须先于实现、且独立于 kit 包的存废（契约先行，五原则之一）。
 *
 * 权限语义：spec 显式给的 "readonly" 是**强制档**（无视会话模式）；
 * 未指定档位的包跟随会话模式（permissionForMode：plan → readonly / build → full），
 * 与 app-general 手工装配的现有行为逐字节对齐。
 */
import type { AppPermission } from "./manifest";

export interface CapabilityToolsetSpec {
  /**
   * 沙箱原子工具：read_file / list_dir 常驻；"full" 另有 write_file / edit_file /
   * run_command / checkpoint（plan 会话自动降 readonly）；"readonly" 强制只读档
   * 并附 request_build_permission 提权申请工具。
   */
  sandbox?: "full" | "readonly" | false;
  /**
   * 浏览器自动化："core"（25 高频）/" all"（39 全量）；"readonly" 强制只读档；
   * 会话作用域（sessionId 隔离）由组合器按 ctx 注入。
   */
  browser?: "core" | "all" | "readonly" | false;
  /** 轻量网页能力：web_fetch 常驻；web_search 需经 extras 提供搜索后端才装配 */
  web?: boolean;
  /** 出版级图表工程（diagram_*；python3 导入增强由能力包探测自理） */
  diagram?: boolean;
}

export interface ComposedToolset {
  /** 预装配工具集（AI SDK Tool 形态，直接展开进 server.getTools 返回值） */
  tools: Record<string, unknown>;
  /** 聚合 prompt 段（与 tools 同源派生：装了什么工具，提示词才说什么） */
  promptSection: string;
  /**
   * 建议 toolPermissions 映射：应用合并进自己的 server 契约后由宿主
   * default-deny 门禁消费（未映射工具一律不挂载）。
   */
  toolPermissions: Record<string, AppPermission>;
}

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

/**
 * 建议映射静态快照（A5 旗舰演练 + 评审 R6 上移 L0）：`composeCapabilityTools`
 * 全 spec 装载时 toolPermissions 的并集快照。归属 L0 的理由：**dev 与 install
 * 双形态的 server 契约都必须引用同一份**（install 形态可用 kit，workspace 形态
 * 主入口 client-safe 不能 import kit——只有 L0 两面合法可达）。
 *
 * 同源纪律：`composeCapabilityTools` 是运行时唯一生成源，本快照由 app-kit 的
 * parity 测试锁定（组合器输出键集 ⊆ 快照且值一致）；映射里有而工具未装配 =
 * 无害冗余（gateAppTools 只按实际工具表过滤）。
 */
export const KIT_SUGGESTED_TOOL_PERMISSIONS: Record<string, AppPermission> = {
  // sandbox 六件 + 提权工具（固定名）
  run_command: "shell.execute",
  write_file: "workspace.write",
  edit_file: "workspace.write",
  checkpoint: "workspace.write",
  read_file: "workspace.read",
  list_dir: "workspace.read",
  request_build_permission: "workspace.read",
  // web（固定名）
  web_fetch: "network.outbound",
  web_search: "network.outbound",
  // 技能取用（docs/skills-mechanism-plan.md）：只读提示词素材取回，无工作区
  // 写副作用；读取的是用户技能库（~/.agents/skills），归 workspace.read 读语义
  use_skill: "workspace.read",
  // browser core 全集（dsh-browser collectToolDefinitions core 白名单运行时快照；
  // web_search 为搜索后端装配条件键，快照冗余无害）
  browser_open: "network.outbound",
  browser_status: "network.outbound",
  browser_close: "network.outbound",
  browser_tabs: "network.outbound",
  browser_click: "network.outbound",
  browser_type: "network.outbound",
  browser_press: "network.outbound",
  browser_select: "network.outbound",
  browser_eval: "network.outbound",
  browser_download: "network.outbound",
  browser_upload: "network.outbound",
  browser_snapshot: "network.outbound",
  browser_find: "network.outbound",
  browser_elements: "network.outbound",
  browser_screenshot: "network.outbound",
  browser_wait: "network.outbound",
  browser_wait_for: "network.outbound",
  browser_assert: "network.outbound",
  browser_network: "network.outbound",
  browser_wait_for_login: "network.outbound",
  browser_pause_for_human: "network.outbound",
  browser_confirm: "network.outbound",
  browser_pick_element: "network.outbound",
  browser_doctor: "network.outbound",
  browser_batch: "network.outbound",
  // diagram 五件套（快照）
  diagram_check: "workspace.write",
  diagram_export: "workspace.write",
  diagram_get_spec: "workspace.write",
  diagram_import: "workspace.write",
  diagram_list_types: "workspace.write",
};

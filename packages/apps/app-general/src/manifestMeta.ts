import type { AppManifest } from "@ginkgolab/app-sdk";

/**
 * general manifest（纯元数据，服务端安全）。
 * 与 ./manifest.ts（客户端契约，含组件引用）分离——安装出口 ./manifest 与
 * install 定义只指向本文件，避免客户端组件链拖入服务端消费方
 * （app-design / app-ppt 同款拆分）。
 */
export const generalManifest: AppManifest = {
  id: "general",
  name: "通用智能助手",
  description: "多领域知识问答、方案撰写、网页自动化浏览、代码审查与日常工作协同",
  icon: "Bot",
  version: "1.0.0",
  /**
   * 权限声明（strict default-deny 前置补齐，RFC-2 §10.1 过渡声明；TASK-116）。
   * app-kit 四族工具所需最小集：sandbox 原子工具（workspace.read/write +
   * shell.execute）、browser/web 出网（network.outbound）、diagram 落盘写面
   * （workspace.write）。platform-seed trust 仍在（D2）——豁免依据是种子身份
   * 不是权限缺省（C10/F6.8），本声明是「最小集公示」而非「豁免依赖」；
   * 种子豁免下零运行时变化，纯审计对齐。
   */
  permissions: [
    "workspace.read",
    "workspace.write",
    "shell.execute",
    "network.outbound",
    // A3：通用助手消费已启用 MCP 工具面（信任通道声明即生效，详设 security-track-a-plan.md §3）
    "mcp.tools",
  ],
  /** 平台版本契约（W1）：针对宿主应用 API 0.3.x（PLATFORM_APP_API_VERSION，
   *  非 npm 产品版本）+ 客户端 ABI 2 构建与验证 */
  engines: { platform: ">=0.3.0 <0.4.0" },
  clientAbi: 2,
  /** 客户端插槽组件入口（IIFE，宿主 client-entry 路由下发） */
  clientEntry: "dist/client-runtime.global.js",
  /**
   * 产物自包含的依赖（安装态供给契约，§3.2 分支 2）：安装器见到它们即零安装。
   * 与构建产物实际内联面由 @ginkgolab/app-build 构建期断言锁死（不一致即构建失败）。
   */
  bundledDeps: ["@ginkgolab/app-sdk", "@ginkgolab/app-kit", "@ginkgolab/components", "@ginkgolab/web", "lucide-react", "ajv", "ajv-formats"],
  category: "通用助理",
  tags: ["对话", "助手", "通用", "代码", "浏览器"],
  author: "Ginkgo Team",
};

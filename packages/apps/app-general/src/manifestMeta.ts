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

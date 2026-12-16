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
  /** 平台版本契约（W1）：针对平台 0.3.x + 客户端 ABI 1 构建与验证 */
  engines: { platform: ">=0.3.0 <0.4.0" },
  clientAbi: 1,
  /** 客户端插槽组件入口（IIFE，宿主 client-entry 路由下发） */
  clientEntry: "dist/client-runtime.global.js",
  category: "通用助理",
  tags: ["对话", "助手", "通用", "代码", "浏览器"],
  author: "Ginkgo Team",
};

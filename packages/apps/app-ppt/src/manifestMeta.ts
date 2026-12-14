import type { AppManifest } from "@ginkgolab/app-sdk";

/**
 * ppt manifest（纯元数据，服务端安全）。
 * 与 ./manifest.ts（客户端契约，含组件引用）分离——发布出口 ./manifest
 * 只指向本文件，避免客户端组件链拖入服务端消费方（app-design 同款拆分）。
 */
export const pptManifest: AppManifest = {
  id: "ppt",
  name: "演示工坊",
  description:
    "把传统演示文稿应用改造为智能体应用：一句话需求到叙事大纲与逐页设计，交付可在 PowerPoint / WPS 打开继续编辑的 .pptx，附可放映网页版幻灯片；工作台只是沙箱产物的只读投影。",
  icon: "Presentation",
  version: "0.1.0",
  /** 平台版本契约（W1）：针对平台 0.3.x + 客户端 ABI 1 构建与验证 */
  engines: { platform: ">=0.3.0 <0.4.0" },
  clientAbi: 1,
  /** npm 包名（宿主据此在 plugins 目录定位包与客户端入口） */
  package: "@ginkgolab/app-ppt",
  /**
   * 客户端组件入口（npm 安装形态）：宿主经 GET /api/apps/ppt/client-entry
   * 下发该 IIFE 产物（全局名 __GINKGO_PLUGIN__，react 走宿主运行时），
   * 浏览器取回后即用应用自己的 PptWorkspace 渲染工作台。
   */
  clientEntry: "dist/client-runtime.global.js",
  category: "演示创作",
  tags: ["PPT", "pptx", "幻灯片", "演示", "叙事"],
  author: "Ginkgo Team",
};

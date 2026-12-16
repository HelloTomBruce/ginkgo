import { defineConfig } from "tsup";

/**
 * 发布构建：external 保留全部依赖（路线 B：依赖链已发布，不再内联），
 * 仅编译本包源码。开发期仍由消费方直接吃 `src`（见 package.json exports）。
 */
const external = [
    "@ginkgolab/chart-spec",
    "@openuidev/lang-core",
    "@openuidev/react-lang",
    "class-variance-authority",
    "cn",
    "lucide-react",
    "radix-ui",
    "react",
    "recharts",
    "zod",
    /^@ginkgolab\//,
];

const shared = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  target: "node22",
  platform: "neutral" as const,
  external,
};

export default defineConfig([
  {
    ...shared,
    entry: {
      index: "./src/index.ts",
      "ui/button": "./src/ui/button.tsx",
      "ui/checkbox": "./src/ui/checkbox.tsx",
      "ui/collapsible": "./src/ui/collapsible.tsx",
      "ui/copy-button": "./src/ui/copy-button.tsx",
      "ui/dialog": "./src/ui/dialog.tsx",
      "ui/dialog-plain": "./src/ui/dialog-plain.tsx",
      "ui/hint": "./src/ui/hint.tsx",
      "ui/tooltip": "./src/ui/tooltip.tsx",
      "ui/tabs": "./src/ui/tabs.tsx",
      "ui/tabs-radix": "./src/ui/tabs-radix.tsx",
      "ui/hover-tooltip": "./src/ui/hover-tooltip.tsx",
      "ui/radio-group": "./src/ui/radio-group.tsx",
      "ui/select": "./src/ui/select.tsx",
      "ui/select-radix": "./src/ui/select-radix.tsx",
      "ui/skeleton": "./src/ui/skeleton.tsx",
      "ui/slider": "./src/ui/slider.tsx",
      // app-ppt 客户端直接引用的子路径（历史遗漏：源码引用了但发布清单没有）
      "layout/Root": "./src/layout/Root.tsx",
      "primitives/SlideThumbnails": "./src/primitives/SlideThumbnails.tsx",
      "primitives/slideThumbnailsProps": "./src/primitives/slideThumbnailsProps.ts",
      "primitives/slideThumbnailsServer": "./src/primitives/slideThumbnailsServer.ts",
    },
    banner: { js: '"use client";' },
  },
  {
    // 看板 isomorphic 域：零 node/零 React（dashboard）与依赖 react-lang 解析器
    // 的 capture 独立子出口——server 链安全引用，不加 "use client" banner
    ...shared,
    entry: {
      "dashboard": "./src/dashboard/index.ts",
      "dashboard-capture": "./src/dashboard/dashboardCapture.ts",
      "dashboard-library": "./src/dashboard/useDashboardLibrary.ts",
    },
  },
  {
    ...shared,
    entry: {"server": "./src/server.ts"},
  },
]);

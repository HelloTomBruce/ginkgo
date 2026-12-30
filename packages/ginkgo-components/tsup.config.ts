import { defineConfig } from "tsup";

/**
 * 发布构建：external 保留全部依赖（路线 B：依赖链已发布，不再内联），
 * 仅编译本包源码。开发期仍由消费方直接吃 `src`（见 package.json exports）。
 */
const external = [
    "@openuidev/lang-core",
    "@openuidev/react-lang",
    "class-variance-authority",
    "cn",
    "lucide-react",
    "radix-ui",
    "react",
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
      "ui/avatar": "./src/ui/avatar.tsx",
      "ui/badge": "./src/ui/badge.tsx",
      "ui/card": "./src/ui/card.tsx",
      "ui/button": "./src/ui/button.tsx",
      "ui/alert-dialog": "./src/ui/alert-dialog.tsx",
      "ui/accordion": "./src/ui/accordion.tsx",
      "ui/breadcrumb": "./src/ui/breadcrumb.tsx",
      "ui/drawer": "./src/ui/drawer.tsx",
      "ui/kbd": "./src/ui/kbd.tsx",
      "ui/pagination": "./src/ui/pagination.tsx",
      "ui/table": "./src/ui/table.tsx",
      "ui/alert": "./src/ui/alert.tsx",
      "ui/checkbox": "./src/ui/checkbox.tsx",
      "ui/collapsible": "./src/ui/collapsible.tsx",
      "ui/copy-button": "./src/ui/copy-button.tsx",
      "ui/dialog": "./src/ui/dialog.tsx",
      "ui/dropdown-menu": "./src/ui/dropdown-menu.tsx",
      "ui/empty-state": "./src/ui/empty-state.tsx",
      "ui/dialog-plain": "./src/ui/dialog-plain.tsx",
      "ui/form-field": "./src/ui/form-field.tsx",
      "ui/hint": "./src/ui/hint.tsx",
      "ui/choice-group": "./src/ui/choice-group.tsx",
      "ui/date-picker": "./src/ui/date-picker.tsx",
      "ui/field-input": "./src/ui/field-input.tsx",
      "ui/input": "./src/ui/input.tsx",
      "ui/progress": "./src/ui/progress.tsx",
      "ui/popover": "./src/ui/popover.tsx",
      "ui/spinner": "./src/ui/spinner.tsx",
      "ui/tooltip": "./src/ui/tooltip.tsx",
      "ui/tabs": "./src/ui/tabs.tsx",
      "ui/textarea": "./src/ui/textarea.tsx",
      "ui/toast": "./src/ui/toast.tsx",
      "ui/tabs-radix": "./src/ui/tabs-radix.tsx",
      "ui/hover-tooltip": "./src/ui/hover-tooltip.tsx",
      "ui/radio-group": "./src/ui/radio-group.tsx",
      "ui/scroll-area": "./src/ui/scroll-area.tsx",
      "ui/select": "./src/ui/select.tsx",
      "ui/select-radix": "./src/ui/select-radix.tsx",
      "ui/skeleton": "./src/ui/skeleton.tsx",
      "ui/separator": "./src/ui/separator.tsx",
      "ui/slider": "./src/ui/slider.tsx",
      "ui/switch": "./src/ui/switch.tsx",
      "layout/Root": "./src/layout/Root.tsx",
      "primitives/SlideThumbnails": "./src/primitives/SlideThumbnails.tsx",
      "primitives/slideThumbnailsProps": "./src/primitives/slideThumbnailsProps.ts",
      "primitives/slideThumbnailsServer": "./src/primitives/slideThumbnailsServer.ts",
    },
    banner: { js: '"use client";' },
  },
  {
    ...shared,
    entry: {"server": "./src/server.ts"},
  },
]);

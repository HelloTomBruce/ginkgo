import { defineConfig } from "tsup";

const external = [
  "@ginkgolab/app-sdk",
  "@ginkgolab/harness-core",
  "ai",
  "lucide-react",
  "react",
  "react-dom",
  "sharp",
  "zod",
  /^@ginkgolab\//,
];

const shared = {
  format: ["esm" as const],
  dts: true,
  splitting: false,
  target: "node22",
  external,
};

export default defineConfig([
  {
    ...shared,
    platform: "node",
    entry: {
      index: "./src/index.ts",
      tools: "./src/tools.ts",
      prompts: "./src/prompts.ts",
      types: "./src/types.ts",
      presets: "./src/presets.ts",
    },
  },
  {
    ...shared,
    platform: "browser",
    entry: {
      client: "./src/client/index.tsx",
    },
    banner: {
      js: '"use client";',
    },
  },
]);

import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// app-build 单测：插件与预设的纯函数行为（不涉及真实 tsup 构建）
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    environment: "node",
    include: ["**/*.test.mjs"],
  },
});

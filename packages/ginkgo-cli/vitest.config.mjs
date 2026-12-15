import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// CLI 侧单测：只覆盖 bin/lib 的纯 Node 助手（不涉及 Next runtime）。
// root 锚定本包目录，使从仓库根执行 `npx vitest run --config <本文件>` 也成立。
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    environment: "node",
    include: ["lib/**/*.test.mjs"],
  },
});

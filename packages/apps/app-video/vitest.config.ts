import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
    // 组件测试文件（.test.tsx）用文件内 docblock `@vitest-environment jsdom`
    // 逐文件声明 DOM 环境：默认环境保持 node（服务端工具测试零开销）。
  },
});

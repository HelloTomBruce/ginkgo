import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    // jsdom 每 worker 复用（此前每测试文件重建一次，app-ppt 达 23 次/14.5s）；
    // vmThreads 保持文件级隔离，仅共享同一 jsdom 实例与 worker 进程
    pool: "vmThreads",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["src/test/setup.ts"],
  },
});

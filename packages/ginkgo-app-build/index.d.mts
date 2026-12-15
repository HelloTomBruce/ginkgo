export interface RuntimeShimPlugin {
  name: string;
  setup(build: {
    onResolve(
      options: { filter: RegExp },
      callback: (args: { path: string }) => { path: string }
    ): void;
  }): void;
}

/**
 * 构造插件 IIFE 运行时 shim 插件（react / react/jsx-runtime /
 * @openuidev/react-lang → window.__GINKGO_RUNTIME__）。
 *
 * @param deprecatedFromDir 兼容旧签名，已忽略。
 */
export function createRuntimeShimPlugin(deprecatedFromDir?: string): RuntimeShimPlugin;

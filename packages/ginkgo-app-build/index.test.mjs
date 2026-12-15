import { describe, it, expect, vi } from "vitest";
import { createRuntimeShimPlugin } from "./index.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** runtime shim 插件：alias 面与 shim 目录解析 */
describe("createRuntimeShimPlugin", () => {
  it("注册 react / react/jsx-runtime / @openuidev/react-lang 三个 alias", () => {
    const plugin = createRuntimeShimPlugin();
    expect(plugin.name).toBe("ginkgo-runtime-shims");
    const resolutions = [];
    const build = {
      onResolve(options, callback) {
        resolutions.push({ filter: options.filter, callback });
      },
    };
    plugin.setup(build);
    expect(resolutions.map((r) => String(r.filter))).toEqual([
      "/^react$/",
      "/^react\\/jsx-runtime$/",
      "/^@openuidev\\/react-lang$/",
    ]);

    const shimsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "shims");
    const specifiers = ["react", "react/jsx-runtime", "@openuidev/react-lang"];
    resolutions.forEach(({ filter, callback }, i) => {
      expect(filter.test(specifiers[i]), specifiers[i]).toBe(true);
      const resolved = callback({ path: specifiers[i] });
      expect(resolved.path.startsWith(shimsDir)).toBe(true);
      expect(resolved.path.endsWith(SHIM_FILES[i])).toBe(true);
    });
  });

  it("旧签名（传 dir）仅提示，不改变行为", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = createRuntimeShimPlugin("/some/app/dir");
    expect(plugin.name).toBe("ginkgo-runtime-shims");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("已废弃");
    warn.mockRestore();
  });

  it("shim 源文件随包存在（发布清单契约）", async () => {
    const shimsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "shims");
    for (const file of ["react.ts", "jsxRuntime.ts", "reactLang.ts"]) {
      await expect(fsAccess(path.join(shimsDir, file))).resolves.toBe(true);
    }
  });
});

import fs from "node:fs/promises";
function fsAccess(file) {
  return fs.access(file).then(() => true);
}
const SHIM_FILES = ["react.ts", "jsxRuntime.ts", "reactLang.ts"];

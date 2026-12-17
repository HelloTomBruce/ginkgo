import { describe, it, expect } from "vitest";
import {
  serverInstallBuild,
  clientRuntimeBuild,
  REQUIRE_BANNER,
  DEFAULT_EXTERNAL,
} from "./presets.mjs";

/** tsup 双入口预设：官方五应用同款契约的默认值与覆盖 */
describe("serverInstallBuild", () => {
  it("默认值：官方五应用同款（esm/dts/splitting:false/target/banner/noExternal）", () => {
    const config = serverInstallBuild();
    expect(config.format).toEqual(["esm"]);
    expect(config.dts).toBe(true);
    expect(config.splitting).toBe(false);
    expect(config.target).toBe("es2022");
    expect(config.external).toEqual(DEFAULT_EXTERNAL);
    expect(config.noExternal).toEqual([/^@ginkgolab\//, "zod"]);
    expect(config.banner.js).toBe(REQUIRE_BANNER);
    expect(config.banner.js).toContain("createRequire");
    expect(config.entry).toEqual({
      definition: "src/index.ts",
      server: "src/server/index.ts",
      manifestMeta: "src/manifestMeta.ts",
      install: "src/install.ts",
    });
  });

  it("覆盖项生效（entry/noExternal/dts/tsup overrides）", () => {
    const config = serverInstallBuild({
      entry: { install: "src/install.ts" },
      dts: false,
      noExternal: [/^@ginkgolab\//],
      tsup: { outDir: "custom-dist" },
    });
    expect(config.entry).toEqual({ install: "src/install.ts" });
    expect(config.dts).toBe(false);
    expect(config.noExternal).toEqual([/^@ginkgolab\//]);
    expect(config.outDir).toBe("custom-dist");
  });

  it("默认注入 onSuccess（bundledDeps 构建期断言）；tsup overrides 可覆盖", () => {
    expect(typeof serverInstallBuild().onSuccess).toBe("function");
    expect(serverInstallBuild({ tsup: { onSuccess: "echo skipped" } }).onSuccess).toBe("echo skipped");
  });
});

describe("clientRuntimeBuild", () => {
  it("默认值：IIFE + __GINKGO_PLUGIN__ + runtime shim 插件", () => {
    const config = clientRuntimeBuild();
    expect(config.format).toEqual(["iife"]);
    expect(config.globalName).toBe("__GINKGO_PLUGIN__");
    expect(config.platform).toBe("browser");
    expect(config.minify).toBe(true);
    expect(config.dts).toBe(false);
    expect(config.entry).toEqual({ "client-runtime": "src/clientRuntime.ts" });
    expect(config.esbuildPlugins).toHaveLength(1);
    expect(config.esbuildPlugins[0].name).toBe("ginkgo-runtime-shims");
  });

  it("覆盖项生效（entry/minify）", () => {
    const config = clientRuntimeBuild({
      entry: { "client-runtime": "src/other.ts" },
      minify: false,
    });
    expect(config.entry).toEqual({ "client-runtime": "src/other.ts" });
    expect(config.minify).toBe(false);
  });
});

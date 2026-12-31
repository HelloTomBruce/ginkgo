import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    loader: "src/loader.ts",
    assembler: "src/assembler.ts",
    resolver: "src/resolver.ts",
  },
  format: ["esm"],
  dts: true,
  splitting: false,
  target: "es2022",
  sourcemap: true,
  clean: true,
});

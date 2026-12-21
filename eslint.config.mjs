import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// ── 架构边界机械化（K1/K2，docs/architecture-debt-remediation-plan.md §4）────────
// warn 档过渡：落地时存量已清零（实测零违例），转 error 前观察一个 minor
// （iteration-plan-v0.5.md §2 D3）。覆盖完整性由 src/lib/kernel-boundary.test.ts
// （K4 元守卫）断言——新增 ginkgo-* 包必须显式归入本节或 K4 豁免表，否则测试红。
// 契约/元数据包（人人可用）：@ginkgolab/app-sdk、@ginkgolab/models、@ginkgolab/chart-spec；
// 能力包合法消费 @ginkgolab/harness-core（zodTool 等跨包基建，判据见其 README）。
const BOUNDARY_CAPABILITY_PKGS = ["sandbox", "browser", "web", "datasources", "components", "diagram"];
const pkgImportPatterns = (names) =>
  names.flatMap((n) => [`@ginkgolab/${n}`, `@ginkgolab/${n}/*`]);
const K1_K2_MESSAGE =
  "架构边界（K1/K2，remediation-plan §4）：内核/能力包依赖方向受限——契约包 {app-sdk, models, chart-spec} 与 harness-core 基建白名单可用";

// K1a 内核方向：harness-core 禁 import llm / 应用包 / 能力包 / 宿主
const harnessCoreBoundary = {
  files: ["packages/ginkgo-harness-core/**/*.{ts,tsx,mts}"],
  rules: {
    "no-restricted-imports": [
      "warn",
      {
        patterns: [
          {
            group: [
              "@ginkgolab/llm",
              "@ginkgolab/llm/*",
              "@ginkgolab/app-*",
              "!@ginkgolab/app-sdk",
              "!@ginkgolab/app-sdk/*",
              ...pkgImportPatterns(BOUNDARY_CAPABILITY_PKGS),
              "@/**",
            ],
            message: K1_K2_MESSAGE,
          },
        ],
      },
    ],
  },
};

// K1b 内核方向：llm 仅允许 {harness-core, app-sdk, models, ai}（四接缝编排层）
const llmBoundary = {
  files: ["packages/ginkgo-llm/**/*.{ts,tsx,mts}"],
  rules: {
    "no-restricted-imports": [
      "warn",
      {
        patterns: [
          {
            group: [
              "@ginkgolab/app-*",
              "!@ginkgolab/app-sdk",
              "!@ginkgolab/app-sdk/*",
              ...pkgImportPatterns(BOUNDARY_CAPABILITY_PKGS),
              "@ginkgolab/cli",
              "@ginkgolab/cli/*",
              "@/**",
            ],
            message: K1_K2_MESSAGE,
          },
        ],
      },
    ],
  },
};

// K2 能力互斥：能力包互不 import（self 除外）；llm/cli/应用包/宿主一律禁
const capabilityBoundaries = BOUNDARY_CAPABILITY_PKGS.map((pkg) => ({
  files: [`packages/ginkgo-${pkg}/**/*.{ts,tsx,mts}`],
  rules: {
    "no-restricted-imports": [
      "warn",
      {
        patterns: [
          {
            group: [
              ...pkgImportPatterns(BOUNDARY_CAPABILITY_PKGS.filter((c) => c !== pkg)),
              "@ginkgolab/llm",
              "@ginkgolab/llm/*",
              "@ginkgolab/cli",
              "@ginkgolab/cli/*",
              "@ginkgolab/app-*",
              "!@ginkgolab/app-sdk",
              "!@ginkgolab/app-sdk/*",
              "@/**",
            ],
            message: K1_K2_MESSAGE,
          },
        ],
      },
    ],
  },
}));

// K2 例外位：app-kit 是唯一聚合包（可 import 能力包），但仍禁 llm/cli/应用包/宿主
const appKitBoundary = {
  files: ["packages/ginkgo-app-kit/**/*.{ts,tsx,mts}"],
  rules: {
    "no-restricted-imports": [
      "warn",
      {
        patterns: [
          {
            group: [
              "@ginkgolab/llm",
              "@ginkgolab/llm/*",
              "@ginkgolab/cli",
              "@ginkgolab/cli/*",
              "@ginkgolab/app-*",
              "!@ginkgolab/app-sdk",
              "!@ginkgolab/app-sdk/*",
              "@/**",
            ],
            message:
              "app-kit 聚合位边界（S1/remediation §4 K2 白名单单向）：可聚合能力包，禁 llm/cli/应用包/宿主",
          },
        ],
      },
    ],
  },
};

// eslint-plugin-boundaries 级别的方向约束由以上 overrides + K4 元守卫承载。

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "**/dist/**",
    "next-env.d.ts",
    "data/**",
    // VitePress 文档站构建产物与缓存（源码 config/theme 仍参与检查）
    "docs/.vitepress/dist/**",
    "docs/.vitepress/cache/**",
    // CLI 预打包独立运行时产物
    "packages/ginkgo-cli/runtime/**",
  ]),
  // 主题护栏：业务代码禁止硬编码 Tailwind 色板类（如 bg-slate-50、
  // dark:text-blue-400）。颜色一律使用 globals.css 中的语义 token，
  // 见 docs/theme-tokens.md。豁免：icon.tsx（favicon 静态 artwork）。
  {
    files: ["src/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
    ignores: [
      "src/app/icon.tsx",
      // 独立工程模板：自带 tsconfig/依赖（外仓使用），不进仓库 lint/typecheck
      "packages/ginkgo-app-build/template/**",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Literal[value=/(?:^|\\s)(?:[a-z-]+:)*(?:bg|text|border|ring|divide|outline|placeholder|accent|caret|decoration|shadow|from|via|to|stroke|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}/]",
          message:
            "禁止硬编码色板类，请使用 globals.css 的语义 token（见 docs/theme-tokens.md）",
        },
        {
          selector:
            "TemplateElement[value.raw=/(?:^|\\s)(?:[a-z-]+:)*(?:bg|text|border|ring|divide|outline|placeholder|accent|caret|decoration|shadow|from|via|to|stroke|fill)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}/]",
          message:
            "禁止硬编码色板类，请使用 globals.css 的语义 token（见 docs/theme-tokens.md）",
        },
      ],
    },
  },
  // 架构边界机械化（K1/K2，warn 档；remediation-plan §4）
  harnessCoreBoundary,
  llmBoundary,
  ...capabilityBoundaries,
  appKitBoundary,
]);

export default eslintConfig;

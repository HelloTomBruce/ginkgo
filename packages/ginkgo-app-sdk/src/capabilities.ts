/**
 * 平台底层能力词汇表（AppServerContract.requiredCapabilities 的合法取值）。
 * 组合根（src/lib/apps/registry.ts）注册应用时逐项校验；新增底层能力时在此扩充。
 */
export const KNOWN_APP_CAPABILITIES = [
  "workspace_sandbox",
  "filesystem",
  "bash",
  "browser",
  "diagram",
  "sql_query",
  "chart_spec",
  "methodology",
  "claude_design",
  "claude_design_system",
  "claude_data",
  "zentao_cli",
  "video_render",
  "duckdb",
] as const;

export type KnownAppCapability = (typeof KNOWN_APP_CAPABILITIES)[number];

/**
 * 平台**自身提供**的能力（随宿主发布，无需外部安装）。
 *
 * 宿主只对这些能力做内置判定；其余能力（如 CLI 工具类）一律委托应用自己的
 * `server.healthCheck` 探测——宿主不持有「能力 → 外部命令」的映射表，
 * 否则就把应用领域知识写进了平台层。
 *
 * `diagram` 刻意**不在**本清单：其核心校验/导出链路虽已随包零外部运行时（纯 TS），
 * 但可选的图源导入增强依赖宿主环境的 python3 —— 完整能力边界需运行时探测，
 * 由消费方应用经 `server.healthCheck` 调用 `checkDiagramHealth()` 上报就绪度。
 */
export const PLATFORM_PROVIDED_CAPABILITIES: readonly KnownAppCapability[] = [
  "workspace_sandbox",
  "filesystem",
  "bash",
  "browser",
  "sql_query",
  "chart_spec",
  "methodology",
  "duckdb",
];

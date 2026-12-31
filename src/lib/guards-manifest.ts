/**
 * 守卫清单（单一登记处，docs/architecture-debt-remediation-plan.md §5.1）。
 *
 * 目的：让「哪些规则在守」一屏可见——此前 10+ 个守卫测试散落在 src/lib 与各包内，
 * 新增代码不知道会撞哪条。消费方：
 *   - guards-manifest.test.ts 元守卫：清单内文件必须存在且含 describe(；
 *     文件名含 guard/boundary 的测试必须登记（豁免表显式列出功能性同名文件）；
 *   - docs/architecture-map.md §10 守卫表：与本清单同步维护（人工，文档守卫抽查提及）。
 *
 * 登记纪律：新增守卫测试 = 本清单加一条 + architecture-map §10 加一行。
 */

export interface GuardEntry {
  /** 相对仓库根的测试文件路径 */
  file: string;
  /** 守卫名称（一句话） */
  title: string;
  /** 保护对象（规则摘要） */
  protects: string;
  /** 作用层 */
  layer: "全局" | "L0" | "L1" | "L2" | "L3" | "L4" | "主题" | "i18n" | "docs" | "发布链路";
}

export const GUARDS: GuardEntry[] = [
  {
    file: "src/lib/architecture-guards.test.ts",
    title: "架构守卫主清单",
    protects:
      "分层依赖单向（应用/能力包禁 import 宿主）、组合根唯一（appId 字面量/静态 import 应用包）、存储根唯一出口、旧 REST 路由不回潮、安装门禁存在性、根文档外仓包引用",
    layer: "全局",
  },
  {
    file: "src/lib/kernel-boundary.test.ts",
    title: "内核边界机械化（K3/K4）",
    protects:
      "K3：llm 单请求层禁 globalThis（跨请求状态归 harness-core）；K4：eslint K1/K2 覆盖表完整性 + 新 ginkgo-* 包强制归类",
    layer: "L1",
  },
  {
    file: "src/lib/capability-matrix-guard.test.ts",
    title: "能力目录对齐守卫",
    protects: "capabilityCatalog 与契约 keyof 类型层相等（一源三投影不失真）",
    layer: "L0",
  },
  {
    file: "src/lib/packaging-guards.test.ts",
    title: "seeds 投影漂移守卫",
    protects: "config/*.json 与 CLI seeds 投影一致（运行时字段剥离同规则）",
    layer: "发布链路",
  },
  {
    file: "src/lib/cli-seeds-guard.test.ts",
    title: "CLI seeds 分发面守卫",
    protects: "seeds 内迁移模板禁止携带本机数据与凭据",
    layer: "发布链路",
  },
  {
    file: "src/lib/cli-template-guard.test.ts",
    title: "CLI 模板同步守卫",
    protects: "create 模板母版（app-build template）与 CLI templates 一致",
    layer: "发布链路",
  },
  {
    file: "src/lib/release-guards.test.ts",
    title: "独立版本发布链路守卫",
    protects:
      "内部运行时依赖统一 workspace:^；包级 tag/待发布计划/0.x major 守卫；嵌入容器闭包（browser→app-kit→app-general→cli）与发布 manifest 无 workspace: 泄漏、内部范围满足当前版本",
    layer: "发布链路",
  },
  {
    file: "src/lib/theme-contract.test.ts",
    title: "主题契约守卫",
    protects: "禁硬编码色板类与任意值颜色绕过（颜色一律语义 token）",
    layer: "主题",
  },
  {
    file: "src/lib/theme-contrast.test.ts",
    title: "对比度常驻回归",
    protects: "亮暗 34 组 token 组合 ≥4.5:1",
    layer: "主题",
  },
  {
    file: "src/lib/ui-contract.test.ts",
    title: "UI 契约守卫",
    protects: "动效只用 duration 分级（禁裸 ms）、微字号只用 text-2xs/text-11（禁定值 px）",
    layer: "L4",
  },
  {
    file: "src/lib/i18n-guard.test.ts",
    title: "i18n 硬编码守卫",
    protects: "宿主 UI 文案不得绕过词条层",
    layer: "i18n",
  },
  {
    file: "src/lib/i18n-contract.test.ts",
    title: "i18n 词条完整性",
    protects: "zh-CN/en-US 词条键集对齐",
    layer: "i18n",
  },
  {
    file: "src/lib/docs-contract.test.ts",
    title: "文档站暗色桥接同步",
    protects: "contract-dark-bridge.css 与 theme.css 暗色块逐声明一致（投影不漂移）",
    layer: "docs",
  },
  {
    file: "src/lib/docs-path-guard.test.ts",
    title: "文档路径存在性守卫",
    protects:
      "README/AGENTS/核心 docs 中出现的具体 packages/ src/ 路径必须真实存在（外仓迁移残留如 packages/apps/app-ppt 直接红）",
    layer: "docs",
  },
  {
    file: "src/lib/apps/mcp-env-drift-guard.test.ts",
    title: "MCP/Sandbox 环境白名单漂移守卫",
    protects:
      "harness-core MCP_STDIO_ENV_BASE_KEYS 与 sandbox SAFE_ENV_KEYS 语义同源两份清单的键集差（一侧增删而另一侧未同步直接红，强制显式裁决同步或记录分叉理由）",
    layer: "L2",
  },
  {
    file: "src/lib/guards-manifest.test.ts",
    title: "守卫清单元守卫",
    protects: "本清单的完整性与真实性（登记文件存在、guard/boundary 同名测试不逃逸）",
    layer: "全局",
  },
  {
    file: "packages/ginkgo-components/src/layering-guard.test.ts",
    title: "components 出口分层守卫",
    protects: '"use client" 渲染面禁 import ./server isomorphic 面（RSC 双面安全）',
    layer: "L2",
  },
  {
    // TASK-115（trust class 显式化）守卫文件补登记（RFC-2 F4.4/F6.8/DEC-1798179612172）；
    // 115 结单时漏登记，TASK-117/118 全量回归时由元守卫反向网暴露，代为补齐
    file: "src/lib/apps/trustClass.guard.test.ts",
    title: "trust class 防伪造守卫",
    protects:
      "豁免判定只读装载通道标注绝不读 manifest（自称 trusted 无效）；四通道词汇完备互异；G10 种子 id 保护区（dev-link 不得覆盖种子 id）",
    layer: "L4",
  },
];

/**
 * 反向网豁免表：文件名匹配 guard/boundary 但**不是**架构守卫的功能性测试。
 * 登记在此 = 显式声明「同名非守卫」，评审可见；新增同名文件落这里或进 GUARDS。
 */
export const GUARD_NAME_EXCEPTIONS: ReadonlySet<string> = new Set([
  "packages/ginkgo-llm/src/ai-guard.test.ts",
  "packages/ginkgo-harness-core/src/ai-guard.test.ts",
  // 功能性单测（deadlockGuard 死锁防护模块），非架构守卫——文件名含 Guard 系同名巧合
  "packages/ginkgo-llm/src/deadlockGuard.test.ts",
]);

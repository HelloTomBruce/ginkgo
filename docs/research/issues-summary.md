# Ginkgo 平台调研问题汇总清单

> 来源：2026-12-28 五路子包深度调研（`docs/research/` 下五份报告），本文将全部发现的问题/风险汇总为单一清单，按优先级分级，不遗漏、不重复。
> 口径：【已核实】= 特使实读源码确认；【归纳】= 基于核实事实的推断性风险。

## 总览

| 优先级 | 数量 | 说明 |
|--------|------|------|
| P0 安全 | 2 | 路径守卫逃逸缝隙、SSRF 防护缺口 |
| P1 韧性/正确性 | 10 | 断言盲区、双轨期敏感路径、守卫可绕过/可弱化 |
| P2 流程/发布 | 5 | 发布核验、组装白名单、模板分发等流程性风险 |
| P3 卫生/文档/债务 | 12 | README 漂移、遗留依赖、兼容路径、测试覆盖 |
| 待补 | 1 组 | 能力包报告 8 项风险中 5 项细节未留存（见文末） |

---

## P0 安全（2 项）

| # | 问题 | 来源 | 口径 |
|---|------|------|------|
| S1 | ~~sandbox `assertSafePath` 不解析 symlink~~ **已修复（2026-12-28）**：realpath 守卫下沉 app-sdk/fs-guard，sandbox/diagram/宿主统一消费（docs/security-p0-plan.md） | capability-packages | 已修复 |
| S2 | ~~web fetch 重定向不复检私网~~ **已修复（2026-12-28）**：redirect 改 manual 逐跳复检 + isPrivateHost 补 IPv4-mapped IPv6/保留段（packages/ginkgo-web fetchRedirect.test 七例锁定） | capability-packages | 已修复 |

**建议**：统一两处路径守卫实现（以 realpath 语义为准）；web fetch 重定向逐跳复检 SSRF 策略。

## P1 韧性/正确性（10 项）

| # | 问题 | 来源 | 口径 |
|---|------|------|------|
| C1 | **Redis 真实拓扑无 CI 覆盖**——CI 全程 ioredis-mock，mock 与真实 ioredis 已踩过 reply transformer 差异一例；发布多副本能力前需真实 Redis 冒烟 | kernel-chain | 已核实（代码注释自认） |
| C2 | **双 adapter 类型体系并存**——`Llm*`/`Hc*` 是同一 SDK 类型的两份改名导出，跨包传值需转换；两份 v4→v5 映射注释需人工同步，存在漂移可能 | kernel-chain | 已核实 |
| C3 | **`ai`/`zod` 精确锁版的双包同步负担**——升级必须 llm/harness-core 同版本提交，漏改一包即在 pnpm 下产生双实例 | kernel-chain | 已核实 |
| C4 | **ai-guard 为字符串扫描而非 AST**——只匹配字面 `from "ai"`，动态拼接 import 等价形态可绕过；当前风险低但守卫语义非依赖图分析 | kernel-chain | 已核实 |
| C5 | **应用自写 tsup 配置即绕过全部构建断言**——bundledDeps/版本一致性断言全挂在 `serverInstallBuild` 预设上，不经预设则断言链整体旁路 | app-layer | 已核实；**已修复（2026-12-28）**：verify 新增 bundledDeps ↔ 产物外部 import 一致性扫描（build+tarball 双模式第二道闸）+ 仓内回归 5 例 |
| C6 | **shim 同源靠人工纪律**——shims/ 符号面 ↔ 宿主 clientRuntimeBridge 靠注释约束，无机械断言，单侧修改即线上 hooks 报错 | app-layer | 已核实；**已修复（2026-12-28）**：shims.test.mjs 机械同源断言（react/jsxRuntime/reactLang 三面，单侧修改即 CI 红） |
| C7 | **bundledDeps 断言存在反向盲区**——拦得住「内联了但清单没写」，拦不住「依赖外置而清单没写」（漏内联导致运行时裸依赖的语义错误） | app-layer | 已核实 |
| C8 | **seededVersion 字段迁移双轨期**——`registry.ts` 已 `@deprecated`（迁往 `data/apps-state.json`），`config/apps.json` 与状态文件双轨读写顺序（`migrateRuntimeFieldsToState`）是升级路径最敏感段 | host-cli-toolchain | 已核实；**已验证（2026-12-28）**：bootstrap 端到端测试锁定升级路径（旧 config 迁入 / 声明面清洗 / 幂等 / 注册不受影响） |
| C9 | **守卫清单三处人工同步 + 元守卫拦不住断言弱化**——`guards-manifest.ts` ↔ `architecture-map.md §10` 靠人工同步；元守卫只验「文件存在 + 含 describe(」，守卫内部断言被缩减不会被拦截 | host-cli-toolchain | 已核实；**已修复（2026-12-28）**：元守卫升级（禁 skip/todo / 零断言检测 / guards-manifest ↔ architecture-map §10 松同步三断言） |
| C10 | **`RUNTIME_KEEP` 白名单手工维护**——新增能力包带运行期磁盘资产时，Turbopack tracing 是否拷入、白名单是否登记均需人工保证；仅 diagram 有专项断言，其他资产类型无兜底，漏登表现为线上 404 而非组装失败 | host-cli-toolchain | 已核实 |

## P2 流程/发布（5 项）

| # | 问题 | 来源 | 口径 |
|---|------|------|------|
| F1 | **发布无自动化公网核验**——上线成功与否依赖人工查 tarball 直链；CI 绿但 npm 侧异常（账号/限流）时无自动告警回路 | host-cli-toolchain | 已核实；**已修复（2026-12-28）**：publish.yml 增加公网 tarball 直链轮询（10 分钟，失败仅 ::warning:: 不诱导误重跑） |
| F2 | **CLI tarball 尺寸逼近上限**——有 300MB 显式断言防线，但 runtime 闭包随能力包膨胀（sharp 全平台二进制等），每次膨胀都要人工优化裁剪 | host-cli-toolchain | 已核实 |
| F3 | **应用模板不随 npm 分发**——`template/` 只进 CLI seeds（cli:assemble 白名单裁剪链路），改模板必须重跑 assemble 否则 CLI 侧模板漂移 | app-layer | 已核实 |
| F4 | **`pnpm dev` 隐式依赖顺序**——`dev-install-apps.mjs` 失败会经 `&&` 链静默中断 dev 启动，排查需先看该脚本输出而非 Next 报错 | host-cli-toolchain | 已核实；**已修复（2026-12-28）**：dev-install-apps.mjs 顶层失败指引（uncaughtException/unhandledRejection 显式指路） |
| F5 | **少量非薄壳路由**——`/api/workspace`（node:fs/child_process 流式下载）、`/api/mcp*`、`/api/models/probe` 仍为宿主内联实现，与「API 薄壳化」原则形态不一致 | host-cli-toolchain | 已核实 |

## P3 卫生/文档/债务（12 项）

| # | 问题 | 来源 | 口径 |
|---|------|------|------|
| H1 | **components README 漂移**——仍描述「analyticsLibrary / 图表注册表」旧定位，第三方接入方会建立错误心智模型 | data-ui-packages | 已核实；**已修复（2026-12-28）**：README 头部重写为三职责面（UiSpec 渲染 / UI 原语 / 主题 token） |
| H2 | **sandbox README 漂移**——仍描述 preset 维度，代码中已不存在 | capability-packages | 已核实；**已修复（2026-12-28）**：README 移除已不存在的 preset 维度，对齐 permission 单维度 + realpath 守卫说明 |
| H3 | **recharts ^3.10.1 遗留依赖**——仍在 components dependencies 但已零消费，空转拖累安装体积与安全面 | data-ui-packages | 已核实；**已修复（2026-12-28）**：recharts 移除（dependencies + tsup external），56 组件测试全绿 |
| H4 | **crossSource 遗留字段/旧结构**——`zentaoProjectId`/`gitlabProject` 旧字段回落兼容、旧版顶层 `pair` 结构 | data-ui-packages | 已核实；**已登记退役（2026-12-28）**：legacy pair 与旧字段名 @deprecated 标注，计划 0.7 移除（0.6 仅标记弃用） |
| H5 | **遗留兼容路径无显式退役计划**——H4 的旧字段/旧结构未见下线时间点，兼容代码有从「过渡」变「永久」的典型路径 | data-ui-packages | 归纳 |
| H6 | **ui/ 原语包内测试覆盖 4/17**——仅 select/tabs/hint/dialog-plain 有专属测试；radix 系、dialog 及多数原语无包内专属测试，双形态行为分叉易静默漂移 | data-ui-packages | 归纳 |
| H7 | **docs-path-guard 覆盖面固定**——只扫固定核心文档清单，新增文档目录（如 docs/research/）游离于守卫之外，文档回潮依赖人工纪律 | data-ui-packages | 已核实；**已修复（2026-12-28）**：docs-path-guard 扩展遍历 docs/**.md（跳过 .vitepress / en 镜像 / release-notes 历史快照），12 处失效引用一并修正 |
| H8 | **跨仓协同窗口**——`cross_source_link` 工具本体在外仓 analytics（0.5.1），L2 判定/映射字段演进时外仓装配侧存在版本滞后窗口 | data-ui-packages | 归纳 |
| H9 | **能力宣称 fail-closed 的可用性面**——客户端零本地推断，`/api/datasources` 路由异常时应用能力面整体收敛不可用（语义正确），该路由应纳入关键路径监控 | data-ui-packages | 归纳 |
| H10 | **engines.platform 收紧成本**——general 锁 `>=0.3.0 <0.4.0` 而平台已到 0.5，平台演进时存量应用兼容声明需批量跟进，模板盖章只缓解新应用 | app-layer | 已核实 |
| H11 | **双轨权限并存**——第三方 default deny 严格轨与 platform-seed trust 豁免轨并存，种子豁免长期存在会弱化最小权限声明的实际约束力 | app-layer | 已核实 |
| H12 | **exports 与目录不完全对齐**——harness-core `src/ai/`、`src/reasoning/` 有目录入口但无独立 exports 出口；`./registry` 出口直指单文件，消费者需留意取用路径 | kernel-chain | 已核实 |

## 附：app-layer 另两条低优先级观察

- **安装形态工作台降级**：npm 形态无组件工作台（纯数据 client），依赖宿主 FilesWorkbenchPanel 兜底，分发形态功能面收窄；
- **占位符误替换面**：`__GINKGO_PLUGIN__`/`__GINKGO_RUNTIME__` 与模板占位符同形，盖章器需精确词表，不能全文正则替换。

## 待补：能力包报告细节缺口（如实声明）

capability-packages.md 原调研共发现 **8 项风险**，因特使会话记录丢失仅留存 3 项细节（即上文 S1/S2/H2），**其余 5 项较低优先级风险的具体内容未留存**。如需补全，可针对 sandbox/browser/web/diagram 四包做一轮定向复查（重点：错误信封一致性、取消透传、条件装配边界）。

---

## 修复优先级建议

1. **立即**：S1（统一 realpath 守卫）、S2（SSRF 逐跳复检）——安全问题；
2. **近期**：C5/C6（构建断言旁路 + shim 机械断言）、C8（seededVersion 双轨期升级验证）、C9（元守卫升级为断言内容抽查）；
3. **随发版窗口**：H1/H2（README 重写）、H3（移除 recharts + 三件套同步）、H4/H5（登记弃用标记与退役版本）、F1（发布自动核验回路）；
4. **常态化**：C1（真实 Redis 冒烟纳入多副本发布前清单）、H6（补齐原语测试）、H9（关键路由监控）。

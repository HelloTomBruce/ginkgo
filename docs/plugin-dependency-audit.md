# 应用产物内联覆盖审计（阶段 2/3 前置清单）

> 依据 `docs/plugin-dependency-isolation-design.md` §6.1：闭包收敛与 per-app 树落地前，必须逐应用核对产物外部依赖面，确认每条链的供给来源。本清单是**真实构建产物的实测结果**（非源码推断），作为 `bundledDeps` 字段与闭包白名单的判定输入。
> 审计方法：`pnpm build` 后对 dist 产物做静态外部 import 扫描（服务端入口与客户端入口分离），与 package.json 声明面交叉比对。

---

## 1. @ginkgolab/app-general v0.4.2（本仓，源码可改）

**服务端入口**（`install.js` / `server.js` / `manifestMeta.js`）外部依赖实测：

| 产物外部 import | 声明位置 | 当前供给 | 目标态归处（§3.2 决策树） |
| --- | --- | --- | --- |
| `@ginkgolab/diagram` + `/prompts` | dependencies（workspace:*） | runtime 闭包 symlink | **契约白名单**（分支 1）——但注意：design 文档白名单尚未含 diagram/sandbox（见 §3 修正项） |
| `@ginkgolab/sandbox` + `/permission` + `/prompts` | dependencies（workspace:*） | runtime 闭包 symlink | **契约白名单**（分支 1） |
| `ajv` `ajv-formats` | dependencies | runtime 闭包（**phantom 链**：经 @modelcontextprotocol/sdk 传递进入） | **产物内联**（分支 2）——轻量纯 JS，无 bin 无资产，是内联的理想候选 |
| `dsh-browser-view`（`/mcp`） | dependencies | runtime 闭包 + Tier 3 external（package.json 声明） | **HEAVY_DEP 白名单**（分支 3）——Playwright 内核体积与 bin 约束，tsup.config 已有完整论证（内联会把 playwright-core 折进产物，体积与动态 require 双重不可行） |

**已内联（产物零外部 import，健康）**：`@ginkgolab/app-sdk` / `@ginkgolab/components` / `@ginkgolab/web` / `lucide-react`（client 面）/ `zod` / `ai`（声明注释提及，产物无外部引用——已被 noExternal 或 tree-shake 消化）。

**phantom 风险**：实测**无未声明的外部依赖**（package.json 声明面完整）。ajv/ajv-formats 虽未在 src 直接 import，但经内联的 `@modelcontextprotocol/sdk` 传递链引入且**已显式声明**——声明纪律良好。

**客户端产物**：`client-runtime.global.js` 零外部 import（唯一命中是 OpenUI 错误消息字符串里的 `zod/v4`，非真实 import）✅。

## 2. @ginkgolab/app-analytics（外仓已发布产物，只有 dist 可审计）

**服务端入口**（`install.js` / `server.js`）外部依赖实测：

| 产物外部 import | 当前供给 | 目标态归处 | 风险 |
| --- | --- | --- | --- |
| `@ginkgolab/datasources` + 6 个子路径 | runtime 闭包 symlink | **契约白名单**（分支 1，已在 RUNTIME_SUPPLIED_L2） | 低——白名单已覆盖 |
| `@openuidev/lang-core` | runtime 闭包 symlink | **契约白名单**（分支 1）——**设计文档白名单缺失，需补**（§3 修正项） | 中——白名单未含 |
| `ai` | runtime 闭包 symlink | **产物内联**（分支 2，Tier 2 规则既定：ai 应内联——本产物未内联，属**历史构建遗留**，外仓下次发版修复） | 中——旧产物在阶段 2 落地前仍依赖 runtime 供给，**白名单过渡期内须保留 ai 的 runtime 供给** |

**客户端产物**：`client.js` / `definition.js` 的 external（react / react-lang / components / lucide-react）全部命中契约白名单 ✅。

## 3. 审计结论与设计修正项（签字区）

**结论**：两个应用的产物外部依赖面**均可被目标态四分支决策树覆盖**，无 phantom（未声明即使用）依赖。闭包收敛可以推进，但需先落实三个修正：

| # | 修正项 | 责任文件 | 状态 |
| --- | --- | --- | --- |
| M1 | `CONTRACT_ALLOWLIST` 补 `@ginkgolab/diagram` / `@ginkgolab/sandbox` / `@openuidev/lang-core`——审计实测这两个应用的服务端入口在消费它们，设计文档初版遗漏 | `docs/plugin-dependency-isolation-design.md` §4.3 | ✅ 已改 |
| M2 | **过渡期条款**：外仓已发布产物（analytics dist）未内联 `ai`——白名单收敛时 `ai` 必须保留 runtime 供给，直至外仓发版内联。设计文档需补"过渡期以全部已发布产物的审计结果为准，而非以 Tier 2 规则文本为准" | 同上 §3.2 / §6.1 | ✅ 已改 |
| M3 | ajv/ajv-formats 从闭包移除的前置条件：app-general 先发版内联（把 `ajv`/`ajv-formats` 加进 noExternal + bundledDeps）——本仓可直接改 | `packages/apps/app-general/tsup.config.ts` + manifest | ✅ 已改（阶段 2） |

**签字**：审计完成，实测方法如上，两个产物的外部依赖面与上表逐条一致。

## 4. 步骤 1 落地记录（bundledDeps 契约 + 构建期断言）

| 产物 | 实现 |
| --- | --- |
| `packages/ginkgo-app-sdk/src/types.ts` | `AppManifest.bundledDeps?: string[]` 字段（安装态供给契约，§3.2 分支 2 的判定输入） |
| `packages/ginkgo-app-build/bundledDeps.mjs`（新）+ `.d.mts` + package 出口三件套 | `extractExternalSpecifiers` / `computeBundledDeps` / `parseBundledDepsFromDist` / `assertBundledDeps`；`assertBundledDeps` 校验① phantom（未声明外部依赖）② manifest 未声明 bundledDeps ③ 声明面 ↔ 产物实际内联面逐项相等 |
| `packages/ginkgo-app-build/presets.mjs` | `serverInstallBuild` 默认注入 `onSuccess` 断言（扫描 = 安装形态入口，排除 `definition`/`client`）；`tsup.onSuccess` 可覆盖 |
| `packages/apps/app-general` | manifest 声明 `bundledDeps: [@ginkgolab/app-sdk, @ginkgolab/components, @ginkgolab/web, lucide-react]`；tsup server 配置挂 `onSuccess: assertBundledDeps`（实测：改错声明 → 构建失败 + 漏声明明细；改回 → 构建通过） |
| `packages/ginkgo-app-build/template` | manifest 模板补 `bundledDeps` 示例 |

**验证**：app-build 测试 16/16（含新增 bundledDeps 9 例 + presets 1 例）；全量 vitest 238 文件 2049 passed；tsc 干净；lint 0 error；`pnpm pkg:verify` 通过。

## 5. 阶段 2 落地记录（白名单收敛 + M3）

| 产物 | 实现 |
| --- | --- |
| `src/lib/apps/contractAllowlist.ts`（新） | `CONTRACT_ALLOWLIST`（含 RUNTIME_SUPPLIED_L2 并入、M1 的 `@ginkgolab/diagram` / `@openuidev/lang-core`、M2 过渡期 `ai`）+ `HEAVY_DEP_ALLOWLIST`（dsh-browser-view / playwright-core）+ `isRuntimeSuppliedAllowed` |
| `src/lib/apps/pluginTree.ts` | `provisionDependencyClosure` → **`provisionContractClosure`**：入口闸只收「应用直接声明 ∩ 白名单」，删传递依赖 BFS；symlink 供给的包走 realpath 在 runtime 树内解析，**materialize（bin）子树例外**继续 BFS 传递依赖；`RUNTIME_SUPPLIED_L2` 迁入 contractAllowlist（re-export 保持引用面） |
| M3（app-general） | tsup `noExternal` 加 `ajv` / `ajv-formats`；manifest `bundledDeps` 同步；实测 external 面收敛为 `@ginkgolab/diagram` / `@ginkgolab/sandbox`（CONTRACT） + `dsh-browser-view`（HEAVY） |
| 测试 | `contractAllowlist.test.ts`（5 例守卫：并入/不相交/审计补充/白名单外 false）；`pluginTree.test.ts` 新增 `provisionContractClosure` 3 例（白名单闸门 + 非白名单不供 + symlink 传递依赖不投影；materialize 子树 BFS；missing 明确列出） |

**app-build 扫描器修正**：`extractExternalSpecifiers` 移除 `require("x")` 匹配——ESM 产物外部依赖一律静态 import，而内联 codegen 代码里的 `require("ajv/dist/runtime/equal")` 字符串会造成假阳性（M3 实测）。新增回归用例。

**验证**：全量 vitest 239 文件 2058 passed；tsc 干净；lint 0 error；`pnpm pkg:verify` 通过；app-general 构建期断言通过（external 面 ⊆ 白名单）。

## 6. 阶段 3a 落地记录（per-app 私有树）

| 产物 | 实现 |
| --- | --- |
| `src/lib/apps/pluginTree.ts` | 新增 `appDirNameForPackage` / `appRootDir` / `appNodeModulesDir` / `appPackageDir`；`installPackageDirectory` 拆出 `placePackageInto` 核心并落 per-app；`installPackedPackage` / `installDependencyFromRegistry` 改为接收 node_modules 根；`provisionContractClosure` / `installAppPackage`（本体/依赖/声明/索引）全部 per-app；`declarePluginDependencies` → `declareAppDependencies`（per-app package.json）；`removeAppPackage` 改删 `plugins/apps/<enc>/` 整棵树（删除全局并集摘除 + 磁盘自愈两个代偿）；`.resolved.json` per-app（`readResolvedIndex`/`writeResolvedIndex` 的 root 语义） |
| `src/lib/apps/appSpec.ts` | `resolveInstalledPackage` 的 createRequire 锚点 → `apps/<enc>/package.json`（签名不变，调用面零改） |
| `src/lib/apps/packageManager.ts` | 安装快照判据改读 per-app package.json（原 plugins/package.json 并集） |
| `src/lib/apps/seedInstaller.ts` | `isSeedCurrent` → `appPackageDir`；`stashSeedTarball` 归档 per-app `.seed-tarballs/`；声明改 `declareAppDependencies` |
| 路由 | `client-entry` / `assets` 两处包目录 → `appPackageDir` |
| 脚本 | `scripts/dev-install-apps.mjs`（dev 装配落 per-app）、`scripts/smoke-cli.mjs`（种子探针改 createRequire(per-app anchor)） |
| 测试 | `pluginTree.test.ts`（路径改 per-app + 卸载删整棵树 + **跨应用版本共存** T1 断言）；`appSpec.test.ts`（fixture 落 per-app）；`packageManager.test.ts` / client-entry route.test（路径更新） |

**偏差**：目录键 = 编码包名（非 appId）、`shared/` 取消（直接链 runtime）、分支 2 由发布期依赖重写兑现（详见设计文档 §8 阶段 3a 注记）。

**验证**：全量 vitest 239 文件 2059 passed；tsc 干净；lint 0 error（6 个预置 warning）；`pnpm pkg:verify` 通过。

**未做（阶段 3b）**：存量扁平树的迁移 / `GINKGO_PLUGINS_LAYOUT` 灰度开关 / 清理旧扁平层。

## 7. 阶段 3b 落地记录（存量迁移 + 应急开关）

| 产物 | 实现 |
| --- | --- |
| `src/lib/apps/pluginsMigration.ts`（新） | `migrateLegacyPluginTree()`：快照 → 本体搬迁 → per-app 声明提取 → 白名单契约重建（不触网）→ 清旧树 → 落 `.migrated-v2`；幂等（标记 + 目录存在性续跑）；失败 best-effort 回退 |
| `src/lib/apps/pluginTree.ts` | `isLegacyFlatLayout()`（`GINKGO_PLUGINS_LAYOUT=flat`）接入四个路径助手；`removeAppPackage` 兼容 flat 回退 |
| `src/lib/apps/seedInstaller.ts` | 锁内首启调用迁移（失败不阻断预装，下次重试） |
| 测试 | `pluginsMigration.test.ts` 4 例：迁移全链路断言（本体/契约链接/声明/旧树清空/标记/快照）、幂等（already-migrated）、无旧树（no-legacy-tree）、flat 开关（跳过迁移 + 路径助手退回旧布局） |

**验证**：全量 vitest 240 文件 2063 passed；tsc 干净；lint 0 error；`pnpm pkg:verify` 通过。
**未跑**：`cli:smoke`（需完整 build + cli:assemble，建议发版流程跑一次双布局冒烟）。

## 8. 评审修正记录（2026-12-17）

全量代码评审的六项发现（F1–F6，逐条对照 `docs/plugin-dependency-isolation-design.md` §8「评审修正注记」）修复：

| # | 修正 | 关键测试 |
| --- | --- | --- |
| F1 | 迁移不再静默丢弃非白名单依赖：物理搬迁 + `missing` 标记 | `pluginsMigration.test.ts`：leaf-lib 搬迁断言、ghost-dep → missing、多应用共享副本 |
| F2 | `installAppPackage` 白名单闸门 + 主版本 semver 前置判定（守卫③） | `pluginTree.test.ts`：非白名单 runtime 存在 → registry；白名单主版本不符 → registry（版本独立） |
| F3 | `bundledDeps` 安装器消费（分支 2 零安装） | `pluginTree.test.ts`：bundled 命中 → 零下载零 symlink、不进解析索引 |
| F4 | `upgradeClosureLinks` 多根扫描（per-app 布局自愈不失效） | `closureProvision.test.ts`：多根扫描用例 |
| F5 | smoke-cli / dev-install-apps 感知 `GINKGO_PLUGINS_LAYOUT=flat` | —（脚本；发版流程冒烟覆盖） |
| F6 | flat 模式声明文件保持 `ginkgo-plugins` 命名 | `pluginTree.test.ts` / 迁移测试（flat 路径助手断言） |

**验证**：全量 vitest 240 文件 2070 passed（较修正前 +7 例：迁移搬迁/missing/共享副本/旧闭包 symlink 迁移 + 白名单闸门 + 主版本判定 + bundled 零安装 + 多根升级扫描）；tsc 干净；lint 0 error（6 个预置 warning）。`cli:smoke` 双布局冒烟仍未跑（发版流程补）。

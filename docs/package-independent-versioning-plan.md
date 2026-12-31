# 子包独立版本与发布改造计划

> 状态：**P0–P3 已完成（2026-12-31）**，待实施 P4（P0 结论见附录 A）
> 已定方向：**Changesets 管版本** + 内部依赖 `workspace:^`（发布后为统一 `^x.y.z` 范围）。
> 本文档是后续实施的执行依据；脚本名、命令名为拟定，以落地 PR 为准。
> 读者：本仓库开发者（不建英文镜像）。

## 0. 结论先行

1. **版本计划交给 Changesets，构建/发布/tag 仍由本仓库脚本控制**。不直接把 `changeset publish` 当唯一发布入口：CLI 需要 `next build` → `assemble-cli` → `cli:smoke` → 打包校验这一整套组装链路，且发布要按包裁剪。
2. **发布期的内部依赖从精确 pin 改为 semver 范围 `^x.y.z`**：源码写 `workspace:^`，`pnpm publish` 自动改写。下游不必因为上游发了一个补丁或兼容功能就被迫重新发版；破坏性变更超出范围时，Changesets 才会带动下游。
3. **每个可发布包独立 tag**：`@ginkgolab/<pkg>@<version>`。发布状态以包级 tag 为准（registry 只做幂等兜底），绕开 npm `validating` 期间“查不到就重复发布”的老坑。
4. **三类强制联动必须显式建模**，不能再靠“全仓同版本”兜底：
   - 内联：`@ginkgolab/browser` 被 `app-kit` 的 tsup `noExternal` 内联；
   - 种子：`app-sdk` / `app-kit` / `models` / `components` / `web` 被 `app-general` 内联，`app-general` 又被打进 CLI 的 seeds；
   - 运行时聚合：CLI 的 runtime、seeds、templates 是平台内容的全量聚合。
5. **CLI 是唯一无法“只升自己”的包**：它是平台运行时 + 种子应用 + 应用模板的聚合分发物，内容变了版本必须推进。独立版本的主要收益在其余 12 个可发布包之间。若要求 CLI 也不跟随，需要把 CLI 改成运行时从 registry 按版本取物，属于另一项工程，不在本计划内。

## 1. 目标与非目标

### 目标

- 任意一个可发布包可以只提升自己的版本并单独发布；未受影响包的版本号、manifest、tag 不变。
- 内部依赖范围可满足时，下游无需跟随发版；破坏性变更由 Changesets 按范围判定并带动下游。
- 版本、CHANGELOG、tag 按包独立可审计。
- 现有质量门禁、CLI 组装/冒烟、种子安全、架构守卫不退化。

### 非目标

- 不拆包/合包，不改 L0→L4 分层与依赖方向。
- 不改运行时的 ABI/契约语义（`clientAbi`、`engines.platform` 等照旧）。
- 不引入新 registry / 多仓库发布。
- 不把 CLI 改造成“运行时从 registry 拉取平台包”的形态。
- 不清理历史 `vX.Y.Z` tag；只是新版本不再使用它。

## 2. 现状核实（2026-12-31）

### 2.1 当前把所有包焊在同一版本上的位置

| 位置 | 现状 | 改造后 |
| --- | --- | --- |
| `scripts/published-packages.mjs` | 13 个可发布包按 5 层 DAG 排序；`SEED_PACKAGES` 1 个（`app-general`） | 保留为发布图事实来源，补充嵌入关系元数据 |
| `scripts/bump-version.mjs` | 13 个发布包 + `app-general` 共 14 个包单版本推进；`browser`（0.1.0）不在其中 | 退役，改由 Changesets 管版本 |
| `scripts/release-version.mjs` | 要求 `vX.Y.Z` 等于全部可发布包版本 | 改为按包 tag 校验 |
| `scripts/publish-packages.mjs` | 一个 tag 触发后按层全量发布 | 只发布待发布集合，按 DAG 拓扑排序 |
| `.github/workflows/publish.yml` | push `v*` → 版本校验 → 全量 build/assemble/verify/smoke/publish | push `main` 维护 Version PR；合并后执行全量构建与质量门禁（`pnpm verify`），只校验/发布待发布集合；仅 CLI 待发布时额外 assemble + `cli:smoke` |
| `src/lib/apps/fourChannelAbi.matrix.test.ts` M26 | 断言全部发布包 + 种子应用版本唯一 | 拆成：逐包版本合法 + 种子清单代际匹配 + 嵌入关系/范围守卫 |
| `scripts/verify-pack.mjs` | 校验出口/文件/private | 增加：发布 manifest 无 `workspace:`、内部范围合法 |
| `scripts/smoke-published.mjs` | 按 `PUBLISHED_PACKAGES` 全量冒烟 | 支持按待发布集合冒烟（保留 `--all`） |
| `AGENTS.md` / `docs/package-publishing.md` | 仍写“所有包统一版本”，且含已迁出应用的旧清单 | 更新为独立版本流程；逐包清单引用脚本，不在文档里手抄 |

### 2.2 包清单与嵌入关系

- **可发布包 13 个**（`PUBLISHED_PACKAGES`）：`app-sdk`、`app-build`、`models`、`datasources`、`components`、`harness-core`、`sandbox`、`skills`、`llm`、`diagram`、`web`、`app-kit`、`cli`。
- **私有包 2 个**：`ginkgolab/browser`（0.1.0）、`@ginkgolab/app-general`（种子应用，0.9.1）。
- **构建期内联**（tsup `noExternal`）：
  - `@ginkgolab/browser` → `@ginkgolab/app-kit`；
  - `@ginkgolab/app-sdk`、`@ginkgolab/app-kit`、`@ginkgolab/models`、`@ginkgolab/components`、`@ginkgolab/web` → `@ginkgolab/app-general`（browser 经 app-kit 传递）；
  - `@ginkgolab/app-general` → `@ginkgolab/cli`（`assemble-cli` 打进 seeds tarball）。
- **CLI 聚合闭包**：
  - runtime：宿主 standalone + contract allowlist 覆盖的平台包（`app-sdk`、`models`、`datasources`、`components`、`harness-core`、`sandbox`、`skills`、`llm`、`diagram`、`web`、`app-kit`，含其内联的 `browser`）；
  - seeds：`app-general`；
  - templates：`ginkgo-app-build/template` 会被拷入 CLI `templates/`。
  - 结论：**当前实现下，任一台包内容变化都要推进 CLI 版本**（CLI 随内容走）。
- 以上关系必须在实施时写进代码元数据，并用守卫测试锁定；新增内联/聚合项若未更新元数据，测试直接失败。

### 2.3 文档漂移（随本次一并修正）

- `AGENTS.md` 写“15 个包统一升版本”，实际 `bump` 覆盖 14 个（13 发布包 + `app-general`），`browser` 独立在 0.1.0、不在其中。
- `docs/package-publishing.md` §1/§5 仍把 `app-analytics` 等已迁出应用当作仓内发布包，并写“14 个包共享同一版本”。
- 之后文档不再手抄逐包清单，统一引用 `scripts/published-packages.mjs` 与发布的 release plan 输出，避免第二次漂移。

## 3. 目标规则

### 3.1 版本事实来源：Changesets

- 新增 devDependency `@changesets/cli` 与 `.changeset/config.json`，拟定配置：
  - `access: "public"`、`baseBranch: "main"`；
  - `updateInternalDependencies: "patch"`；
  - `privatePackages: { version: true, tag: false }`（私有包也要推进版本，但不打发布 tag）；
  - `fixed: []`、`linked: []`（不设版本组，见 §3.5）；
  - changelog 用默认实现，逐包生成 `CHANGELOG.md`。
- **私有包纳入版本计划**：`browser`、`app-general` 的版本仍按变更独立推进；`app-general` 的版本继续驱动种子 manifest（`seedVersion` 幂等判定）。
- **Version PR 由 `changesets/action@v2.2.0` 维护**（该 action 没有浮动的 `v1`/`v2` tag，workflow 必须 pin 具体版本或 SHA）；**发布由仓库脚本执行**（`release-plan` + `publish-packages`），不依赖 action 的 publish/tag 行为。原因：CLI 需要条件化 assemble 与冒烟，发布必须能按包裁剪。
  - 只传 `version-script: pnpm release:version`，**不传 `publish-script`**。实测该配置下 action 只维护 Version PR：没有 changeset 时直接 no-op，不会发布、不会打 tag。
  - action 2.x 的输入名已从 `version`/`publish` 改名为 `version-script`/`publish-script`，旧名会直接报错；它要求 `@changesets/cli` 为 v3（本方案用 3.2.0）。
  - 若传了 `publish-script`，action 会执行脚本并读取 `CHANGESETS_OUTPUT` 的 `git-tag` 事件来打 tag/建 release；自定义脚本不产出该事件时只会告警。因此本方案不使用该输入，tag 由自己的发布脚本创建。
  - **不使用 `changeset tag`（已更名 `git-tag`）**：实测它会为**所有**可发布包打上当前版本 tag（包含未变更的包），会与“只给实际发布包打 tag”的规则冲突；发布 tag 只能由发布脚本在成功发布后创建。
- 日常 PR 必须带 changeset（新功能/修复/破坏性变更）；纯内部改动可用空 changeset（`pnpm changeset --empty`）。
- 建议 CI 门禁：改动了可发布包目录却没有对应 changeset → 失败；允许 `skip-changeset` label 显式豁免。

### 3.2 内部依赖：`workspace:^` → 发布为 `^x.y.z`

- 只改 `dependencies`（以及未来若有 `peerDependencies`）；内部 `devDependencies` 保持 `workspace:*`。
- `pnpm publish` 会把 `workspace:^` 重写为 `^<当前版本>`；消费者可独立升级，不必整套同升。
- 语义化前提：破坏性变更必须正确声明（见 §3.3），否则范围拦不住真正的破坏。
- **P0 已实测（Changesets 3.2.0）**：`workspace:^` 的范围判定正常——上游 patch 不带动下游，上游 minor（对 0.x 是破坏性）与 major 都超出 `^0.9.x` 范围，会自动给下游补 patch 升版；`workspace:*` 按精确版本处理、必定带动下游。无需备选方案。实测记录见附录 A。

### 3.3 0.x 的语义化政策

- 当前版本为 `0.9.1`。建议约定：**0.x 阶段的破坏性变更用 minor，并在 changeset 文案里标注 `BREAKING:`**；`major` 保留给 1.0.0 的稳定声明。
- `release:check`（拟定）默认拒绝 0.x 包的 major changeset，除非显式传入逃生参数。
- 1.0.0 之后恢复标准 semver（major 表示破坏性变更）。
- 契约包（`app-sdk` 等）的破坏性变更仍须同步平台契约版本常量（`PLATFORM_APP_API_VERSION`/`clientAbi` 等），本次不新增机制。

### 3.4 每包 tag 与发布状态

- tag 格式：`@ginkgolab/<pkg>@<version>`（Changesets 默认习惯）；只给可发布包打；私有包不打。
- **发布状态判定以包级 tag 为准**：本地版本没有对应 tag → 待发布。registry 查询只用于幂等兜底（tag 在但 registry 查不到、或 tag 打错）。
  - 这样 npm `validating` 期间（最长数小时）不会因为 registry 查不到而再次 publish。
  - 若 publish 成功但 tag 推送失败：下次运行看到 registry 已有版本 → 视为已发布并补 tag，不重复 publish。
- tag 只是发布标记，**不作为新的发布触发器**；新发布由 `main` 分支流程执行。
- 停止使用根 `vX.Y.Z` 作为新版本 tag；历史 tag 保留。

### 3.5 强制联动：嵌入关系不是版本组

- 规则：若包 X 的版本进入待发布集合，则所有**嵌入 X 的容器包**必须同时进入待发布集合（容器完成了构建内容变化，版本必须变）。
- 落地方式（P1 实现）：
  - **version 阶段自动补齐**：`scripts/version-packages.mjs` 在 `changeset version` 前读取 `changeset status`，按 `EMBEDS` 计算传递闭包，为缺失的容器自动写一个 patch changeset（`@ginkgolab/cli`、`app-general` 等），因此日常 authors 只需要为内容包写 changeset。
  - **publish 阶段校验**：`scripts/release-plan.mjs` 按包级 tag 计算待发布集合并校验**已发布容器**（CLI）是否也在集合中；缺失则失败。
  - **0.x 守卫**：同一脚本在 version 前拒绝 0.x 包的 major changeset（实测 major 会直接到 1.0.0）。
- 传递闭包按 §2.2：`browser → app-kit → app-general → cli`；`app-sdk/models/components/web → app-general → cli`；其余 runtime 包与 `app-build` 模板 → `cli`。私有包（browser、app-general）不发布、不打 tag，由 version 阶段随容器推进。
- **不使用 Changesets 的 `fixed`/`linked`**：它们强制版本号相同或同 bump 级别，而这里只需要“同一批发版”，各包版本仍独立。
- 元数据落在 `scripts/published-packages.mjs` 的 `EMBEDS` 表；`scripts/lib/release-graph.mjs` 负责闭包/发布计划纯函数，单测见 `src/lib/release-guards.test.ts`。

### 3.6 变更日志

- Changesets 为每个被 bump 的包生成 `CHANGELOG.md`；changeset 文案语言沿用各包 README 现有语言。
- CHANGELOG 默认不进 npm tarball（如需随包分发再改 `files`）。

## 4. 目标流程

### 4.1 开发 PR

- 修改包 → `pnpm changeset` 选包、选 bump 类型、写说明。
- 改了被内联/聚合的底层包时不需要手写容器 changeset：version 阶段会按 `EMBEDS` 自动补齐（见 §3.5）。
- CI 跑 `verify`；可选 changeset 门禁。

### 4.2 合并到 main → Version PR

- release workflow 先算有没有未消费 changeset。
- 有：`changesets/action` 创建/更新 “Version Packages” PR，只改版本、CHANGELOG、内部依赖范围，**不发布**。
- Version PR 照常走 CI 门禁。

### 4.3 合并 Version PR → 发布

1. 重新计算待发布集合：本地版本缺包级 tag 的包；为空则 no-op 结束。
2. 按 DAG 拓扑排序；校验嵌入闭包里的容器都已在集合中。
3. 构建全部 workspace 包并执行 `pnpm verify`（lint / typecheck / test / next build，与 CI 同一套）；**只有 CLI 在集合中时**才额外 `assemble-cli` + `cli:smoke`；校验/发布只覆盖待发布集合。
4. `verify-pack`（带待发布集合）→ `smoke-published --from-pack`（本地 tarball）→ `publish-packages`（按拓扑发布，registry 已存在的版本跳过）→ 为成功发布的包创建并推送包级 tag。
5. 公网核验保持“只告警”：轮询待发布包的 tarball 直链 200；404 不判失败、不诱导重跑发布。

### 4.4 手工应急发布

- 只允许对 `release:plan` 列出的待发布包执行；先跑与 CI 相同的构建、`verify-pack`、本地 tarball 冒烟。
- 必须经 pnpm 改写协议（`pnpm publish` 或脚本内调用 pnpm）；**禁止 `npm publish`**（不会重写 `workspace:`，也不应用 `publishConfig`）。
- 禁止绕过 Changesets 手改版本；禁止删 tag 重发同版本（npm 版本不可回收）。

### 4.5 失败恢复

| 场景 | 处理 |
| --- | --- |
| 发布中断 | 重跑 workflow；已发布的包按 registry/tag 跳过，只补剩余 |
| 版本已存在但 tag 缺失 | 视为已发布，补 tag，不重复 publish |
| 已 publish 但仍 validating | tag 已打 → 后续不再尝试；公网核验只告警 |
| 误打 tag 但未发布 | 人工删除错误 tag 后重跑；tag 只是标记，最终以 registry 为准 |
| 旧 `v*` tag 工作流仍在 | 切换 PR 中删除 tag 触发，避免双发 |

## 5. 文件改造清单

| 文件 | 动作 | 要点 |
| --- | --- | --- |
| `package.json` | 改 | 加 `@changesets/cli`；加 `changeset` / `release:version` / `release:plan` / `release:publish` 脚本；删 `pkg:bump` |
| `.changeset/config.json` | 新增 | 见 §3.1 |
| `packages/*/package.json`、`packages/apps/*/package.json` | 改 | 内部 `dependencies` 由 `workspace:*` 改为 `workspace:^`（逐包清单实施时 grep 确认） |
| `scripts/published-packages.mjs` | 改 | 保留分层/清单；新增嵌入与 CLI 聚合元数据 |
| `scripts/bump-version.mjs` | 删 | 不再保留第二个版本事实来源；同时删 `pkg:bump` |
| `scripts/release-version.mjs` | 重写 | 包级 tag ↔ 包版本校验（旧 `vX.Y.Z` 明确报错） |
| `scripts/version-packages.mjs` | 新增 | version 阶段：0.x 守卫 + 按 `EMBEDS` 自动补容器 patch changeset + `changeset version` |
| `scripts/release-plan.mjs` | 新增 | 待发布集合（tag 对比）、DAG 拓扑、已发布容器闭包校验、`--json` 输出 |
| `scripts/lib/release-graph.mjs` | 新增 | tag/版本/闭包/发布计划纯函数；`scripts/lib/published-manifest.mjs` 为 manifest 守卫纯函数 |
| `scripts/publish-packages.mjs` | 重写 | 只发待发布集合；按拓扑；registry 幂等跳过；`--dry-run`；成功后创建包级 tag（`--push-tags` 时推送） |
| `scripts/verify-pack.mjs` | 改 | 发布 manifest 无 `workspace:`；内部范围满足工作区版本；支持 `--only <names>` |
| `scripts/smoke-published.mjs` | 改 | 按包各自版本安装/验证；支持 `--only <names>`；`--from-pack` 默认含种子，可用 `--include-seeds` 显式加 |
| `.github/workflows/publish.yml` | 重写 | `push main` + `workflow_dispatch`；plan / version / publish 三段；`fetch-depth: 0`；`contents: write`、`pull-requests: write`；CLI 条件构建 |
| `.github/workflows/ci.yml` | 改（可选） | PR changeset 门禁 |
| `src/lib/apps/fourChannelAbi.matrix.test.ts` | 改 | M26 拆成逐包版本合法、种子 manifest 匹配、嵌入/范围守卫（或移入新测试文件） |
| `src/lib/release-guards.test.ts`（或并入架构守卫） | 新增 | 禁止内部依赖回退 `workspace:*`；清单/元数据一致性；禁止回退单版本校验脚本 |
| `docs/package-publishing.md` + `docs/en/package-publishing.md` | 改 | 独立版本流程、命令、tag、故障处理；删旧清单与“统一版本” |
| `docs/package-independent-versioning-plan.md` | 新增 | 本文档 |
| `AGENTS.md` | 改 | 命令清单与版本规则；修正“15 个包统一升版本” |
| `docs/platform-ecosystem-roadmap.md` | 改 | 移除/勾掉 changesets 待办 |

## 6. 分阶段任务

> 估算仅用于排期，不含评审等待。

### P0 前置验证与基线（约 0.5 天，✅ 2026-12-31 已完成）

1. 在临时工作区验证：`workspace:^` 经 `pnpm 12.10.1 pack` 后为 `^x.y.z`；当前 `verify-pack` 尚无该检查（P1 补）。
2. 验证 Changesets 3.2.0 对 `workspace:^` / `workspace:*` 的范围判定与 `privatePackages` 行为（结论见附录 A）。
3. 验证 `changesets/action@v2.2.0` 仅配置 `version-script` 时只维护 Version PR，不发布、不打 tag；tag 名含 `/`、`@` 在 git 本地可创建。
4. 预检 npm：13 个可发布包的 `0.9.1` tarball 直链全部 200；已在 `v0.9.1` 对应提交 `fbc2477` 上创建 13 个包级基线 tag，并随后经用户授权 push 到 `origin`。

**验收**：验证记录已写入附录 A；基线 tag 清单确认；`verify-pack` 的协议检查列为 P1 必做项。

### P1 版本与发布脚本改造（约 1 天，✅ 2026-12-31 已完成）

- 接入 `@changesets/cli@3.2.0`、`.changeset/config.json`、`workspace:^` 切换（25 处内部运行时依赖）。
- 实现 `release-plan`、`version-packages`（自动补齐容器 changeset + 0.x 守卫）、包级 tag 校验；重写 publish / smoke / verify-pack；删除 `bump-version.mjs` 与 `pkg:bump`。
- 替换 M26 并新增 `src/lib/release-guards.test.ts` 守卫测试。

**验收**：发布相关单测通过；本地模拟：只升 `llm` → 容器为 `cli`；只升 `browser` → 容器为 `app-kit + app-general + cli`；0.x major 被拦；`workspace:^` 在 `changeset version` 后保留。完整 `pnpm verify` 与打包校验见 P3/收尾记录。

### P2 CI 切换（约 0.5 天，✅ 2026-12-31 已完成）

- 重写 `.github/workflows/publish.yml`：`push main` + `workflow_dispatch`；拆成 `version`（changesets/action 维护 Version PR，固定 `changesets/action@v2.2.0`，只传 `version-script`、不传 `publish-script`；避免 action 执行后 worktree 停在 `changeset-release/main` 上误触发发布）与 `publish`（`needs: version`，干净 checkout main）两个 job。
- `fetch-depth: 0`、`contents: write` + `pull-requests: write`、并发组；`publish` job 用 `release-plan --json` 生成待发布集，待发布时执行全量 workspace 构建 + `pnpm verify`（避免与 ci.yml 竞态），仅 CLI 待发布时额外 assemble/`cli:smoke`，再按待发布集合执行 `verify-pack --only`/`smoke-published --only`；最后 `publish-packages --push-tags` 并只告警的公网直链核验。
- PR changeset 门禁为可选项，本轮未加（以免与现有 PR 流程/豁免标签耦合；容器 changeset 已在 P1 version 阶段自动补齐）。

**验收（本地核实）**：`release-plan` 在 0.9.1 基线 tag 下无待发布（no-op）；模拟 `llm`+`cli` 待发布时输出 `has_pending=true/has_cli=true` 且 `verify_names` 自动加 `app-general`；workflow YAML 解析通过。实际 GitHub Actions 运行需在推送/合并后验证（P4 首次演练）。

### P3 文档与收尾（约 0.5 天，✅ 2026-12-31 已完成）

- 重写 `docs/package-publishing.md` 与英文镜像：独立版本流程、命令、包级 tag、故障处理；移除旧统一版本/旧应用清单。
- 更新 `AGENTS.md`、`docs/platform-ecosystem-roadmap.md`（及 en 镜像）、`docs/architecture-map.md` 的版本与发布命令。
- 补齐 `ginkgo-skills` / `ginkgo-web` / `ginkgo-app-kit` 缺失的 LICENSE（使打包校验通过）；同步 models/app-build 中“pkg:bump 锁步”的过时注释。
- 全量本地校验：`pnpm verify`（lint / typecheck / test / next build）、workspace build、`assemble-cli`、`node scripts/verify-pack.mjs`、`pnpm pkg:smoke`、`pnpm cli:smoke` 全部通过；`docs-path-guard`/`docs-contract`/`guards-manifest`/`release-guards` 测试通过。
- 收尾修复：工作区既有无关 UI 改动曾使 `ui-contract` 失败；已将 `dialog-plain` 关闭钮的裸 `z-10` 改为 `z-[var(--z-panel)]` 后全量 `pnpm verify` 通过（该 UI 改动仍与版本化迁移分开提交）。

**验收**：全量 `pnpm verify`、打包校验与冒烟校验全部通过；当前运维文档已无“全部包统一版本”的有效说明（历史计划/发布记录中保留原文不改写）。

### P4 首次独立发布演练（约 0.5 天）

- 迁移节奏：已发布的 0.9.1 产物仍保留旧的精确内部依赖；`workspace:^` 随各包下一次 changeset 发布生效，不安排一次性全量迁移 release（否则 P4 无法验证“无关包版本不变”）。首次演练用单个包的真实 changeset。
- 选一个真实改动的包，走完整 PR → Version PR → publish；观察只发布目标集合、包级 tag、CHANGELOG、公网直链。
- 记录耗时与问题；保留手工发布作为回退。

**验收**：npm 出现新版本、包级 tag 存在、无关包版本未变；CLI 按规则跟随与否已核对。

## 7. 总验收标准

- [ ] 只改单个包的 changeset，Version PR 只提升该包及被规则要求跟随的包/容器；其余包版本不变。
- [ ] 发布后 tarball 的 `dependencies` 不含 `workspace:`，内部依赖为 `^x.y.z`。
- [ ] 下游在声明范围内可只升级一个包，不被迫升级其他包。
- [ ] 破坏性变更按约定被声明并在超范围时带动下游（或按 P0 结论的替代机制）。
- [ ] `browser` 变化强制 `app-kit`；`app-general` 或任一内联包变化强制 CLI；CLI 聚合闭包变化强制 CLI。
- [ ] 私有包不被发布，`app-general` 的种子 manifest 版本与其 package.json 一致。
- [ ] 分步/重复发布幂等，不重复 publish；tag 只在成功后创建。
- [x] `pnpm verify`、`pnpm pkg:verify`、`pnpm pkg:smoke`、`pnpm cli:smoke` 全通过。
- [ ] 文档与守卫一致，旧“统一版本”流程无残留。

## 8. 风险与待验证点

1. ~~**Changesets 对 `workspace:^` 依赖范围的判定**未实测~~ **P0 已核实**：判定正常（patch 不带动、minor/major 超范围带动），见附录 A。
2. ~~**`changesets/action` 与自定义发布/打 tag 的边界**~~ **P0 已核实**：仅传 `version-script` 时 action 只维护 Version PR，不发布不打 tag；本流程不传 `publish-script`。注意须 pin `v2.2.0`、输入名用 `version-script`。
3. **CLI 聚合耦合**：独立版本后 CLI 仍会在几乎每次平台变更时升版；若不可接受，需另立项改造 CLI 的分发形态。
4. **npm validating**：靠包级 tag 规避重复发布；公网核验只告警，不因 404 重跑。
5. **0.x 破坏性变更语义**：需团队确认“0.x 用 minor 表示破坏性变更”的约定；守卫默认拦截 major。
6. ~~**私有包纳入 Changesets**~~ **P0 已核实**：`privatePackages.version: true` 可推进私有包版本；`privatePackages.tag: false` 时不打 tag。注意 `changeset tag` 会给所有已发布包打当前版本 tag（含未变更包），不能拿来做发布标记。
7. **一次性改动面大**：建议 P0/P1 先落（workflow 仍不自动发布），验证通过后 P2 再切 workflow；切换窗口内暂停正式发布。
8. **旧 `v*` tag 触发**：切换 PR 必须移除 `on.push.tags: ["v*"]`，否则手动打旧式 tag 会与新流程双发。
9. **0.x major 实测会直接升到 1.0.0**（如 0.9.1 → 1.0.0）；P1 的 0.x 守卫必须在 version 前生效，否则一次误标 major 就会把 0.x 包推上 1.0.0。

## 9. 一次性迁移顺序

1. 冻结正式发布（不再打 `v*` tag）。
2. 按 P0 生成基线包级 tag（只覆盖已在 npm 的版本）。
3. 合并 P1（Changesets、`workspace:^`、脚本、测试、守卫），此时不自动发布；跑全量验证。
4. 合并 P2（workflow 切换），用 `workflow_dispatch` 验证 no-op。
5. 合并 P3（文档、收尾）。
6. 执行 P4 首次独立发布演练。

**回退**：恢复旧 workflow 与脚本文件；已发布版本不可回收；已创建的基线 tag 保留（只是标记）。切换期间任何一次正式发布都应等新旧流程只保留一套后再进行。

---

## 附录 A：P0 实测记录（2026-12-31，已完成）

环境：Node `24.14.0`、pnpm `12.10.1`（临时工作区显式写入 `packageManager` 切换）、`@changesets/cli` `3.2.0`、`changesets/action` `v2.2.0`。实验均在 `/tmp` 临时工作区完成，未改动本仓库源码。

### A.1 `workspace:` 协议改写（pnpm 12.10.1 `pack`）

- 包 B 声明 `@exp/a: "workspace:^"`、`@exp/c: "workspace:*"`；`pnpm pack` 产出的 `package/package.json` 中分别变为 `"^1.2.3"` 与 `"3.4.5"`（精确版本）。
- 结论：`workspace:^` 能实现“发布后为范围”，`workspace:*` 仍然是精确 pin。
- `scripts/verify-pack.mjs` 当前**没有**任何 `workspace:` 泄漏检查（manifest 校验只查 private/license/engines/出口/app 运行期依赖）；P1 必须新增。

### A.2 Changesets 3.2.0 依赖范围判定与私有包

夹具：`a@0.9.1`；`b` 依赖 `a`（`workspace:^`）；`c` 依赖 `b`（`workspace:^`）；`d` 依赖 `a`（`workspace:*`）；`e@0.9.1` 为私有包。配置同 §3.1。

| 上游 a 的 changeset | 结果 |
| --- | --- |
| `patch`（0.9.1 → 0.9.2） | `b` 不升版（`^0.9.1` 覆盖 0.9.2）；`d` 升 patch（精确 pin 不再满足） |
| `minor`（0.9.1 → 0.10.0） | `b`、`d` 均自动补 patch 升到 0.9.2（0.x 的 minor 已超出 `^0.9.1`） |
| `major`（0.9.1 → 1.0.0） | `b`、`d` 均自动补 patch；`e` 的独立 changeset 把私有包升到 0.9.2（`privatePackages.version: true` 生效） |

- `changeset version` 后 **`workspace:^` / `workspace:*` 原样保留**，不会改写成版本号；只有 `pnpm pack`/`publish` 才改写。
- 依赖方被带动时也不会改源码里的 `workspace:^`；pack 之后才看到新范围：`b` 打包后依赖为 `^1.0.0`（`d` 为 `1.0.0`）。
- `changeset tag`（3.2.0 已提示 deprecated，新命令 `git-tag`）只为非私有包打 tag，但会给**所有**已发布包打当前版本（含未变更的 `b`、`c`）；因此不能用于本流程的发布标记。
- 0.x 包标 `major` 会直接到 `1.0.0`（实测 0.9.1 → 1.0.0），所以 0.x 守卫必须做。

### A.3 `changesets/action@v2.2.0` 行为（源码核实）

- 该仓库**没有浮动的 `v1`/`v2` tag**，可用 tag 为具体版本（`v2.2.0`、`v1.9.0` 等）；workflow 必须 pin 具体 tag/SHA。`v2.2.0` 要求 `@changesets/cli` 为 v3（2.x 会被拒绝）。
- 输入已改名：`version` / `publish` → `version-script` / `publish-script`，旧名触发报错；另新增 `push-git-tags`、`create-github-releases`、`push-with-git-cli` 等。
- 不传 `publish-script` 时：`hasChangesets` 为真 → 只运行 version 并创建/更新 Version PR（分支 `changeset-release/<base>`）；为假 → logs “Not publishing because publish-script is not set” 直接返回。**不会发布、不会打 tag**。
- 传 `publish-script` 时：action 执行脚本并读取 `CHANGESETS_OUTPUT` 中的 `git-tag` 事件，据此向远端打 tag（默认开启 `push-git-tags` 与 `create-github-releases`）；自定义脚本不产出该事件时只会告警、不建 tag/release。
- 结论：采用 “`version-script` only + 自己的 publish/tag 脚本”，tag 所有权明确归仓库脚本。

### A.4 npm 预检与基线 tag

- 13 个可发布包的 `0.9.1` tarball 直链（`registry.npmjs.org/@ginkgolab/<pkg>/-/<pkg>-0.9.1.tgz`）全部返 `200`（2026-12-31 实测）。
- `v0.9.1` = `fbc247767224a38f5979ae3bb4551697bfb2de34`（当时 HEAD）；该提交上 13 个可发布包均为 `0.9.1`，私有包 `browser@0.1.0`、`app-general@0.9.1`。
- 已在该提交创建 13 个 annotated 基线 tag：`@ginkgolab/<pkg>@0.9.1`，并已于 2026-12-31 经用户授权 push 到 `origin`。
- 私有包不建 tag。

### A.5 P1 收尾状态（2026-12-31）

- 已实现：`verify-pack` 的 `workspace:` 泄漏检查与内部范围校验；0.x major 守卫；publish 脚本只对实际发布的包打 tag（不用 `changeset tag`）；`release-plan` 的已发布容器闭包校验。
- 基线 tag 已推送，release-plan 当前识别 0.9.1 全部为已发布（无待发布包）。
- 剩余：P2 CI workflow 切换；P3 发布手册/AGENTS/roadmap 更新；P4 首次独立发布演练。

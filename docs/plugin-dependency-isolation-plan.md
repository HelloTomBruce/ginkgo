# 插件依赖扁平层架构判定与分期迁移计划

> 背景：CLI 安装态安装 app-analytics 时连续发生三次事故（ENOTDIR 安装失败、误删闭包链接导致 app-general 挂掉、跨应用版本阴影），根因指向同一结构性决策。本文是该判定的核实结论与迁移路线，供后续会话直接执行。
> 结论先行：**"单扁平层承载双生命周期"判定为不合理，按本文四个阶段分期重构**；阶段 2+3 完成后本轮事故的整类问题不再发生。

---

## 1. 判定：哪些是合理的，哪个决策不合理

### 1.1 合理的部分（保留）

| 决策 | 代码证据 | 判定 |
| --- | --- | --- |
| 平台闭包单实例共享（@ginkgolab/*、React runtime、ai-sdk） | `packages/ginkgo-app-build/index.mjs` shim 注释——hooks 要求宿主与插件同一 React 实例 | ✅ 技术必然 |
| 应用声明 dependencies + installer 从 registry 落位 | `pluginTree.ts` `installAppPackage`（npm pack 取物 + 原子换入） | ✅ 标准做法 |
| app-build 把 `@ginkgolab/*` + zod/ai 内联进 server/install 产物 | `app-general/tsup.config.ts` Tier 2 规则（noExternal + createRequire banner 成对） | ✅ 方向正确，且是阶段 2 的现成改造点 |

### 1.2 不合理的核心：`plugins/node_modules` 同时充当两种生命周期

- **闭包投影**：`provisionDependencyClosure`（pluginTree.ts）BFS 跟随传递依赖，从 `runtime/node_modules` 以符号链接供给——版本轴 = 平台版本，随 CLI 升级换代；
- **应用安装层**：`installPackageDirectory` 以真实目录落位应用本体及其下载依赖——版本轴 = 各应用声明，随每次安装/升级变化。

两者共享同一路径、**无所有权标注**、无版本协商。本轮三次事故全部是该决策的衍生：

1. **ENOTDIR**：旧闭包链接占据安装器要 rename 落位的路径（两生命周期物理打架）；
2. **误删链接**：`removeAppPackage` 按"应用依赖名"删留，但闭包链接同时服务已装包解析——`plugins/package.json` 是多应用合并的扁平并集，注释自认"多应用共享无法按包精确归属"；解析索引按"盘上是否存在"自愈，是所有权缺失的直接代偿；
3. **版本阴影**：任意应用安装 leaf dep（如 ajv@6）以真实目录落进扁平层，会劫持其他应用经提升层对同名包的解析——跨应用版本耦合纯属结构强加。

### 1.3 phantom dependency（隐性病灶）

闭包 BFS 无条件跟随传递依赖（`readDeps`）：`@modelcontextprotocol/sdk`（harness-core 声明）的 ajv 经链接进扁平层，链上无任何一环声明"我依赖扁平层的 ajv"。事实上的 API 是"扁平层里恰好躺着什么"——无版本契约、随闭包升级静默漂移。

---

## 2. 事实修正（对原始反馈的两处校准）

1. **"完全没有版本协商机制"过重**：`installAppPackage` 已有 `.resolved` 索引（精确版本+integrity+来源）、`versionDrift` 检测、`GINKGO_APP_INSTALL_FROZEN` 冻结安装。准确表述是**有检测、无归属、无协商**——drift 只对直接声明告警（代码自注"间接依赖噪音大于信号"），跨应用劫持在机制上确实无防护。
2. **pnpm-workspace.yaml override 引证不成立**：当前树无 overrides 段；`ai@5.0.299` 是根 package.json 精确依赖，`ginkgo-diagram` 已直接对齐同版本——跨层冲突已用**版本对齐**消解，不构成"扁平层缺陷的仓内实证"。

### 2.1 一个降低阶段 2 成本的发现：symlink realpath 解析

Node 对符号链接包默认走 realpath 解析：`plugins/node_modules/<链接包>` 的传递依赖在 **runtime 树内**向上解析（链接目标 `runtime/node_modules/...` 的父级就是 runtime/node_modules）。因此闭包 BFS 对 symlink 供给的包跟随传递依赖**大部分冗余**——真正需要扁平层承载的只有：

- 应用本体（真实目录）的直接+传递依赖（registry 下载物）；
- materialize（带 bin，如 path-to-regexp）的少数包。

**阶段 2 的白名单收敛面比预估小**：BFS 只对"真实目录供给"的子树跟随传递依赖，即可砍掉大部分 phantom 面。

---

## 3. 分期迁移路线（按代价排序）

### 阶段 1：零成本止血（已完成）

`installPackageDirectory` 的 rename-to-bak 序列物理移走旧条目（含 symlink），消除安装/闭包的 ENOTDIR 冲突。**注意**：这只是消除物理冲突，所有权缺失与版本阴影仍在。

### 阶段 2：闭包收敛到契约白名单（低成本高收益，下一步执行）

- 闭包链接只保留**真正需要单实例的契约面**：`@ginkgolab/app-sdk`、`@ginkgolab/components`、react 系、`RUNTIME_SUPPLIED_L2` 四包（datasources/harness-core/sandbox/llm）；
- `ajv`/`zod` 等_leaf deps_ 从闭包投影移除：应用侧由 app-build 内联（Tier 2 noExternal 已支持，审计各应用 noExternal 面）；
- 结合 §2.1：BFS 只对 materialize/真实目录子树跟随传递依赖；
- 验收：`plugins/node_modules` 中非白名单条目全部来自 registry 下载（真实目录），phantom 解析链清零。

### 阶段 3：per-app 私有依赖树（中成本，根治）

- 应用依赖落位 `plugins/<app>/node_modules`（pnpm isolated 式，可经 store 硬链接控体积）；
- 解析改造：`resolveInstalledPackage`（appSpec.ts，`createRequire(pluginsDir/package.json)`）是**唯一解析入口**，改为 `createRequire(<appDir>/package.json)` 即切换到应用私有树——改动面集中在单点 + `installAppPackage` 落位路径；
- `plugins/package.json` 的扁平 dependencies 并集与"盘上存在即保留"的自愈逻辑随之废除，所有权天然清晰（每棵树属于一个应用）；
- 验收：video 装 ajv@6 不再影响 app-general（不同树，版本天然共存）。

### 阶段 4：随包分发（远期终态，VS Code 模式）

依赖打进应用产物（app-build 是现成改造点），宿主层归零安装。最干净，要求打包工具链（tsup noExternal 面 + 产物体积预算）成熟后启动。

### 边界规则（全程不变）

```
应用 → 平台：仅契约白名单（app-sdk / components / react shim / RUNTIME_SUPPLIED_L2）
平台 → 应用：零依赖
应用 → 应用：零依赖
```

---

## 4. 遗留风险登记

- **阶段 2 执行前必须审计**：各已发布应用的 server/install 产物 noExternal 面——凡当前**依赖扁平层 phantom 解析**的传递链（典型：dsh-browser-view → @modelcontextprotocol/sdk → ajv），内联覆盖前移除闭包条目会静默断裂；逐应用核对产物后列清单再动闭包；
- **阶段 3 的迁移窗口**：存量已装应用需一次性搬迁（旧扁平树 → per-app 树），installer 需带迁移逻辑并保留回退；
- `.resolved` 索引在阶段 3 后按应用分文件存放（`plugins/<app>/.resolved.json`）。

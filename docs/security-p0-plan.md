# 安全加固实施方案：沙箱路径守卫 symlink 逃逸（S1）与 web fetch 重定向 SSRF（S2）

> 来源：`docs/research/issues-summary.md` P0 两项（均已代码级核实，本文所有断言附行级证据）。
> 状态：**待批准实施**。批准后按 §5 两个独立提交落地，互不阻塞。

---

## 1. 现状与证据

### S1 · sandbox `assertSafePath` symlink 逃逸

**现状实现**（`packages/ginkgo-sandbox/src/tools.ts:69`）：

```ts
export function assertSafePath(workspaceDir: string, relativePath: string): string {
  const root = path.resolve(workspaceDir);
  const clean = relativePath.startsWith("/") ? relativePath.slice(1) : relativePath;
  const resolved = path.resolve(root, clean);            // ① 纯字面解析
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`越权访问被拒绝：...`);               // ② 字面前缀比较
  }
  return resolved;
}
```

- **同步、零 fs 调用**：`path.resolve` 只做词法归一（`..` 清洗），**symlink 完全不解析**
- 工作区内一旦存在指向外部的软链（上传压缩包解出 / build 模式模型自己写入），后续
  `read_file` / `write_file` / `edit_file` / checkpoint 恢复全部穿透
- 对照实现（`packages/ginkgo-diagram/src/pythonRunner.ts:56` `assertWithinWorkspace`）
  已是正确语义：realpath(root) → realpath(目标) 或**向上最近存在祖先 realpath + 拼回
  未解析片段** → 真实路径前缀比较——同一仓库两套守卫强度不一致

**调用点清单**（改造影响面）：`tools.ts` read_file(:137) / write_file(:181) / edit_file(:217)、
`checkpoints.ts:154`（恢复写盘，同步调用）、`list_dir`(:357 根 + 遍历)
——所有 handler 均为 async，守卫升级为 async **零签名阻力**。

**威胁模型**：
1. **Plan/readonly 读逃逸**（最重）：plan 档模型被诱导 `read_file` 工作区内软链 →
   读任意宿主文件（密钥/配置）；软链来源 = 上传压缩包解出的恶意条目、build 阶段
   模型自埋
2. **Build 写逃逸**：软链父目录 → `write_file` 经 `fs.mkdir`/`writeFile` 穿透写外部
3. **checkpoint 恢复写**：恢复记录中的 path 经守卫重验——同一缺口

### S2 · web fetch 重定向 SSRF

**现状实现**（`packages/ginkgo-web/src/fetchPage.ts`）：

- :133 `isPrivateHost(url.hostname)` 拒绝私网——**仅对初始 URL 一跳**
- :142 `redirect: "follow"`——undici 内部跟随重定向，**后续每一跳不再过守卫**
- :71 `isPrivateHost` 覆盖不全（详下）

**缺口**：公网 URL 30x → `169.254.169.254`（云元数据）/ `127.0.0.1` / 内网任意端点，
守卫全程失效。**叠加子缺口（清单未记录，本次评审新发现）**：`isPrivateHost` 的
IPv6 分支不匹配 **IPv4-mapped IPv6**（`::ffff:127.0.0.1` / `::ffff:7f00:1` 直接绕过），
IPv4 保留段（192.0.0.0/24、198.18.0.0/15、224/4、240/4、广播）亦未覆盖。

**范围界定（不变项）**：DNS rebinding / 解析级防护维持 README 已声明限制；
`search.ts` 端点为开发者配置（非模型可控 URL），不在本次范围。

---

## 2. 架构评审

**现状缺陷的架构成因**：同一安全职责（「路径必须在沙箱内」）存在两份独立实现且强度
不一致——违反「同类约束单一事实源」；且 sandbox 侧实现是同步字面校验（历史形态），
未跟进 diagram 已验证的 realpath 语义。

**目标设计原则**：

1. **守卫单一事实源**：canonical 实现放 app-sdk L0 服务端子出口（纯函数，`./storage`/`./secrets` 同款先例；依赖方向最干净）
2. **依赖边零新增**：diagram 与 sandbox 的 dependencies **均已包含
   `@ginkgolab/harness-core: workspace:*`**（已核实两包 package.json）——共享守卫
   放 harness-core 不新增任何跨能力包依赖边（「能力包互不依赖」规则完整保留）
3. **检查即使用**：守卫调用点在各 handler 的 fs 操作前（async 语义一致），
   返回 realpath 供 fs 直接使用
4. **S2 验证与跳转解耦**：`redirect: "manual"` + 显式逐跳循环，每一跳过完整守卫

---

## 3. S1 实施设计

### 3.1 守卫归属决策（三候选评估，2026-12-28 修订）

**候选归属与评估**（依赖边现状已核实：diagram 与 sandbox 的 dependencies 均含
`@ginkgolab/harness-core: workspace:*`，且两边 import 的是 `zodTool` **运行时函数**
——边已存在且非纯类型；sandbox 当前**无** app-sdk 依赖边）：

| 候选 | 优点 | 长期维护风险 |
|---|---|---|
| **H-1 harness-core**（原方案） | 零新增边（两消费方已依赖） | **主题错位**：harness-core 是「LLM 执行底座」（流/成本/MCP/任务存储），文件路径沙箱守卫是 sandbox 域概念——放执行底座会造成概念归属错误（后来者在错误的层找/改守卫），harness-core 已 53 个出口，继续杂项化 |
| **H-2 sandbox 自持 + diagram 依赖 sandbox** | 概念归属最正：「工作区路径沙箱」本就是 sandbox 域概念 | **新增跨能力包耦合边**（diagram → sandbox）——需进 K2 白名单、登记发布 DAG；能力包互不依赖原则打开第一个口子 |
| **H-3 app-sdk L0 服务端子出口**（`./fs-guard`，**选定**） | L0 纯函数（仅 node:fs/path，零第三方依赖）完全符合「app-sdk 纯类型/纯函数」章程；**依赖方向最干净**（L0 是所有层合法下依赖）；`./storage`/`./secrets` 已有服务端 fs 工具子出口先例；宿主 `/api/workspace`（619 行自有路径处理）将来可复用同一守卫 | sandbox 需新增 → app-sdk 边（L0 向，层级最合法）；app-sdk 是客户端 bundle 消费最广的包——fs 子出口必须明确 server-only（./storage 先例同款标注）；H12 类出口登记纪律需遵守 |

**维护风险排序**：H-3 < H-1 ≈ H-2。

- 版本偏斜风险：三案均低——本仓单一版本模型（pkg:bump 14 包同版，M26 断言），
  消费方与被消费方恒同版本
- **H-1 的长期风险是概念归属**：守卫语义演进（如未来 O_NOFOLLOW 加固）在执行
  底座里单点演进，但「沙箱路径包含」的域知识寄宿在错误层；harness-core 未来
  若拆分重构（它是 runtime 供给面最重的包之一），守卫需随迁
- **H-2 的长期风险是耦合边管理**：K2 白名单一旦为 diagram→sandbox 开口，后续
  能力包间单向依赖的申请边界模糊化；且 diagram 发布被 sandbox 破坏性变更耦合
- **H-3 几乎无新增维护面**：纯函数无状态、零传递依赖、最不可能变动；守卫语义
  演进单点进行；server-only 标注沿用 ./storage 的既有纪律

**决策：H-3**。契约在 L0、执法在 L2 本就是平台分层模式（contract-first，
「契约先行：一切扩展点在 app-sdk 声明」）——路径包含契约的实现作为纯函数
放 L0 与该模式一致。

### 3.2 三处消费方迁移

| 位置 | 改造 |
|---|---|
| `sandbox/tools.ts` read_file / write_file / edit_file | 本地 `assertSafePath` → `await assertPathWithinWorkspace(workspaceDir, targetPath)`（返回 realpath 直接供 fs）；sandbox **新增 → app-sdk 依赖边**（L0 向，替代既有 harness-core 类型边仍保留） |
| `sandbox/tools.ts` write_file 的 `fs.mkdir(dirname, recursive)` | dirname 取自 realpath（父目录已在守卫内解析） |
| `sandbox/checkpoints.ts:154`（恢复写盘） | 同上；record.path 指向外部时 fail-closed 拒绝恢复（单条失败不阻断其余恢复，错误如实上报） |
| `diagram/pythonRunner.ts` `assertWithinWorkspace` | **函数体替换为委托共享守卫**（保留导出名与签名，调用方零改动；本函数语义与共享实现一致，属去重非行为变更） |

本地 `assertSafePath` 删除或标记 `@deprecated` 委托（推荐删除，调用点全迁）。

### 3.3 `list_dir` symlink 语义（顺带修复静默遗漏）

现状：软链条目 `isDirectory()`/`isFile()` 均为 false → **静默消失**（且 `fs.stat(full)`
跟随链接会泄漏外部文件 size）。改为：

- `entry.isSymbolicLink()` → 输出 `type: "symlink"`（不跟随、不递归、不报 size）
- 目录遍历天然不进入软链（维持现状，无递归逃逸）

### 3.4 TOCTOU 残余（文档化，不在本期）

realpath 校验与 fs 使用之间存在理论竞态（并发改链接）。单用户本地威胁模型下
接受为已知限制（fetchPage README 已有同款声明先例）；后续可选 O_NOFOLLOW 加固。

---

## 4. S2 实施设计

### 4.1 逐跳重定向循环（fetchPage.ts）

```ts
const MAX_REDIRECTS = 5;
let current = new URL(rawUrl);            // 每跳新建 URL
for (let hop = 0; ; hop++) {
  if (current.protocol !== "http:" && current.protocol !== "https:") throw INVALID_URL;
  if (!options.allowPrivateHosts && isPrivateHost(hardenedHostname(current))) throw PRIVATE_HOST;
  if (hop > MAX_REDIRECTS) throw new FetchPageError("TOO_MANY_REDIRECTS", ...);
  const res = await doFetch(current.toString(), { ...opts, redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) break;                                  // 3xx 无 Location：按终态处理
    await res.body?.cancel();                              // 释放中间响应流
    current = new URL(location, current);                  // 相对 Location 合成
    continue;
  }
  break;                                                   // 非 3xx → 进入内容管线
}
```

要点：每跳**完整复用**协议白名单 + 私网校验；`allowPrivateHosts` 语义保持（true
时每跳均放行，含私网重定向）；`new URL(location, current)` 处理相对路径；中间响应
流显式 cancel 防泄漏。

### 4.2 `isPrivateHost` 覆盖加固（新缺口一并修）

1. **IPv4-mapped IPv6**：`bare` 形如 `::ffff:a.b.c.d`（或十六进制 `::ffff:aabb:ccdd`）
   → 折叠为 IPv4 后重走 IPv4 判定
2. 补充 IPv4 段：`192.0.0.0/24`、`198.18.0.0/15`（基准测试）、`224.0.0.0/4`（组播）、
   `240.0.0.0/4`（保留）、`255.255.255.255`
3. 保持不覆盖（既有文档限制）：域名解析到私网 IP（DNS rebinding / 解析级防护）

### 4.3 错误码

`FetchPageErrorCode` 增加 `"TOO_MANY_REDIRECTS"`；PRIVATE_HOST 的 message 携带
触发跳的 URL（审计可读）。

---

## 5. 实施步骤与验证

### Step 1（S1-a）harness-core 共享守卫

- 新模块 + 单测：root 为软链（/tmp 类）、目标软链指外、多级软链祖先、新建文件的
  父目录软链、合法相对/绝对路径、exports 注册断言
- **验收**：harness-core 测试全绿

### Step 2（S1-b）sandbox + diagram 迁移 + 负例穿透测试

- sandbox read/write/edit/checkpoints 迁移；list_dir symlink 语义
- diagram pythonRunner 委托迁移
- **负例测试**（核心验收）：工作区内预置 `link -> /etc/passwd`（及软链父目录）→
  read_file/write_file/edit_file/checkpoint-restore 全部拒绝且错误含「越权访问」；
  正例：普通读写/编辑/列表不回归
- **验收**：sandbox + diagram 测试全绿；主仓 verify 全绿（ppt/video/design/analytics
  为 sandbox 消费方，readonly/build 两档行为回归）

### Step 3（S2）web fetch 逐跳循环 + isPrivateHost 加固 + 测试

- **验收**：public→private 重定向拒绝（169.254.169.254/127.0.0.1/::ffff:127.0.0.1/
  ::ffff:7f00:1 各一例）、重定向环报 TOO_MANY_REDIRECTS、公→公链路正常、
  直连私网拒绝、现有提取/截断/超时测试不回归

### Step 4 文档同步

- fetchPage README 局限说明移除重定向项（已修复），保留 DNS rebinding 项
- `docs/research/issues-summary.md` S1/S2 标注「已修复 + 提交号」

---

## 6. 提交切分

| 提交 | 内容 | 触达包 |
|---|---|---|
| 1 | feat(app-sdk): fs-guard 共享路径守卫（server-only 子出口）+ 单测 | app-sdk / sandbox / diagram（依赖登记） |
| 2 | fix(sandbox,diagram): 路径守卫迁移共享实现 + symlink 逃逸负例 + list_dir symlink 语义 | sandbox / diagram |
| 3 | fix(web): fetch 重定向逐跳 SSRF 复检 + isPrivateHost 加固 | web |

依赖顺序：1 → 2（消费共享守卫）；3 独立可并行。

---

## 7. 风险与兼容性

| 风险 | 评估 | 缓解 |
|---|---|---|
| 合法软链场景行为变化（原来「成功穿透」→ 现在「拒绝」） | 面窄：仅指向工作区外的链接受影响；工作区内软链不受影响 | 错误文案含「越权访问」与原路径，可诊断 |
| checkpoint 恢复遇外部指向记录 | 单条 fail-closed，其余照常恢复 | 恢复结果如实上报 |
| 性能 | 每路径操作 +1~2 次 realpath 系统调用（本地 µs 级） | 可忽略 |
| 兼容存量软链工作区（如用户把工作区放在软链路径） | root realpath 已处理 | 无 |
| S2 中间域临时不可达 | 按异常处理返回 FETCH_FAILED | 与现状一致 |

---

## 8. Non-Goals（显式不做）

- DNS rebinding / 解析级私网重定向（既有 README 限制，需 DNS 钉扎方案另立）
- 打开文件句柄级 TOCTOU 防护（O_NOFOLLOW，单用户本地模型下暂不需要）
- `search.ts` 通道加固（端点非模型可控）
- 原语级 fuzz / 模糊测试

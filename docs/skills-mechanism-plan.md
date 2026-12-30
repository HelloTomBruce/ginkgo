# Skills 技能机制：从 ~/.agents/skills 加载用户技能包 · 设计与实施

> 状态：**生效中**（S1-S4 实施完成，2026-12-30）
> 实施偏差记录：
> - **能力声明形态（评审修正）**：不注册 AppServerContract 缝——对齐 browser/diagram 先例，目录段渲染（renderSkillsCatalog）与 use_skill 工具都由 @ginkgolab/skills 提供，应用经 buildSystemPrompt/getTools 自主组装（AppServerContract 回退零新缝，catalog 计数回退 18/91）；
> - llm 不新增内核依赖：技能加载/组装归应用（@ginkgolab/skills 包 + app-general server/skills.ts），llm 只消费两个解析函数；
> - e2e 为集成级（真实 resolver → use_skill 工具 → 组装指令，无 LLM 调用）；live 对话验证留待人工；
> - 空目录回归走 loader 级（沙箱禁写 home，不能临时改名真实技能库）；
> - includeTags 过滤：html/排版/deck/ppt/海报/设计/文档/报告/简历/原型/杂志/文章（目录可见性裁剪，resolve 全量放行）。
> 取代形态：无前版。
> 一句话：平台补上「技能包」原语——从用户根目录 `~/.agents/skills/` 统一加载 SKILL.md，模型按需取用正文组装进上下文执行；与 agent 生态（DSH/Claude skills）同一技能库，零重复维护。

---

## 1. 背景与概念

### 1.1 解决什么问题

用户给 Ginkgo 一段内容（Markdown/笔记/数据），希望产出**特定形态的成品**（排版 HTML、deck、海报…）。「怎么做」的知识（版式规范、硬性约束、组件库用法）每次都靠 system prompt 或模型自由发挥，质量不稳定、无法沉淀复用。

技能机制 = 把「怎么做」沉淀为**声明式提示词包**：

```
用户内容 → 模型从目录选中技能 → use_skill 取回「技能正文 + 用户内容」组装的
完整工作指令 → 模型经 sandbox 写出产物（如 designs/xxx.html）→ 对话流预览交付
```

**关键判断：技能不是新执行机制，只是模型可自助查阅的提示词素材库。**
平台不跑 CLI、不执行技能里的代码——html-design-skills 的「agent 按 prompt 输出 HTML」工作流天然就是 Ginkgo 的形态：模型本身就是执行 prompt 的 agent。

### 1.2 与 agent 生态同源（本方案的核心取舍）

技能统一从 **`~/.agents/skills/`** 加载——与用户现有 DSH/Claude 技能库同目录同格式（77 个技能已在）。收益：

1. **零重复维护**：`html-design-skills`、`diagram-design`、`guizang-ppt-skill` 等内容型技能直接复用，不搬不拷；
2. **格式即契约**：SKILL.md frontmatter（`name`/`description`/`metadata`）+ Markdown 正文，社区已稳定；
3. 用户在 agent 侧新增技能，Ginkgo 重启/重载后自动可用。

代价与对策见 §5（77 个技能里大量是编码 agent 专用——zentao/apifox/browser 类，对 Ginkgo 通用助手是噪音甚至误导）。

### 1.3 目标 / 非目标

**目标**
1. `~/.agents/skills/` 全量加载 SKILL.md，目录注入 system prompt（每技能一行）；
2. `use_skill` 工具：模型按需取回组装后的完整工作指令；
3. 产物经 sandbox 写工作区 → 既有文件预览通道交付；
4. 应用可声明过滤（include/exclude），默认全量。

**非目标**
- 不做技能市场/管理 UI（目录即管理界面）；
- 不做 npm 技能包分发（未来事，契约预留 id 空间即可）；
- 不做自动语义 match（模型看目录自行选型，优于离线关键词评分）；
- 不改 DSH 侧技能运行时（两边各读各的，仅共享目录与格式）。

---

## 2. 数据源与格式契约

### 2.1 目录与解析

```
~/.agents/skills/
  <skill-id>/           # 目录名即技能 id（如 html-design-skills）
    SKILL.md            # 必须；frontmatter + 正文
    （其余文件可选：example.html、INDEX.md…技能正文可引用同目录相对路径）
```

- **根路径**：`path.join(os.homedir(), ".agents", "skills")`。注意与 GINKGO_HOME（存储根）语义不同——技能库锚定用户真实 home，不做 GINKGO_HOME 迁移（`storage:migrate` 不碰它）。
- **frontmatter**：轻量解析（`---\n...\n---`），字段：`name`（缺省用目录 id）、`description`（**必作为目录段文案**，截断 ≤200 字符）、`metadata.keywords`（选型辅助，可注入目录段）。不做完整 YAML——按行解析 `key: value` 即够，解析失败该技能跳过并遥测 warn（**跳过不阻塞**，一个坏技能不拖垮全量）。
- **正文**：frontmatter 之后的全部内容，原样保留（技能正文的硬性约束一条不能丢）。
- **大小护栏**：单技能正文 > 64KB 截断 + warn（防病态文件顶爆上下文）；目录中技能总数 > 200 截断 + warn。

### 2.2 信任模型

| 来源 | 信任级 | 处置 |
|---|---|---|
| `~/.agents/skills/` | 用户自装（可信） | 正文原样注入；仍加框架声明「以下为产出物形式约束」 |
| 未来 npm 分发 | 不可信 | 契约预留（SkillSource 枚举留位），本期不实现 |

红线不变：**技能只能指挥模型经 sandbox 写工作区文件**，平台不执行技能中的任何代码/命令。

---

## 3. 架构链路

```
① 目录注入（每轮固定成本 ~2-4KB）
   system prompt += 技能目录段（每技能一行：id + description 截断）
        │
② 模型选型（语义判断，无需独立 match 工具）
   用户说「做成小红书图文」→ 模型从目录选中 social 类技能
        │
③ use_skill 工具（平台级，全档装配）
   use_skill({ skill: "html-design-skills" })
   → 返回：共享框架声明 + 技能正文 + 使用指引（含内容落盘/产物路径指引）
        │
④ 模型执行
   用户内容经 read_file 读入（或已在对话里）→ 按 skill 指令生成 HTML
   → sandbox write_file 落盘 designs/<name>.html
        │
⑤ 交付
   工作区文件 → 既有对话流文件预览卡（零新机制）
```

**为什么 use_skill 不带 content 参数**：内容让模型自己 read_file/已在上下文——工具只负责「取技能正文」，单一职责；带内容参数反而引入大小校验与转义复杂度。

---

## 4. 分层落位

| 层 | 文件 | 内容 |
|---|---|---|
| L0 app-sdk | `contracts/skills.ts`（S2 新增，包内相对路径） | `SkillManifest { id, name, description }`；server 契约 `listSkills?: (ctx) => SkillManifest[]`（可选声明，未声明 = 无技能 = 目录段零开销） |
| L2 新包 `ginkgo-skills` | `src/loader.ts` | `loadSkillsFromDir(dir, opts): { skills: SkillPack[]; warnings }`（frontmatter 解析、截断护栏、跳过坏技能）；`src/assembler.ts`：`assembleSkillPrompt(pack): string`（框架声明 + 正文 + 执行指引）；`src/index.ts` 三件套登记 |
| L3 app-general | `server/skills.ts`（S3 新增，包内相对路径） | 读 `~/.agents/skills/`（缓存 + mtime 失效）；`listSkills` 实现（默认全量 + manifest 过滤，见 §4.1）；`getTools` 挂 `use_skill`（闭包持有 pack map，按 id 取正文组装返回） |
| L2 llm | `src/skills.ts`（新） | `skillsCatalogSection(manifests): string`（目录段，空表零开销——对齐 mcpSourcesSection 先例）；turnAssembly 注入 |
| 宿主 | 无 | 产物预览走既有通道；零改动 |

### 4.1 过滤：77 个技能里谁该出现在 Ginkgo

全量注入会让通用助手「以为」自己会操作禅道/apifox/浏览器回归（那些技能依赖 Ginkgo 没有的工具与运行时）。过滤策略（声明式，零硬编码）：

- **默认**：全量加载、目录全量注入——把选择权给模型（它读到 description 里「需要 zentao CLI」自然会跳过）；
- **应用可声明 `skillFilter`**：`{ excludeIds?: string[]; includeTags?: string[] }`，app-general 首版用 `includeTags: ["html", "排版", "deck", "海报", "设计", "文档"]` 类内容产出型标签收窄目录段（加载仍是全量，只裁**目录注入面**——正文按需取用不受过滤限制，用户点名技能 id 时模型仍可 use_skill）；
- `use_skill` 对任意已加载 id 放行（过滤只作用于目录可见性，不做强制门禁——安全边界在 sandbox，不在目录）。

### 4.2 缓存与失效

- 进程内缓存 pack map；按目录树 mtime 失效（聚合 stat，单技能变更即失效重载）；
- 不做热更新事件——技能库变更频率低，重启/下次失效检查即可。

### 4.3 token 经济

| 段 | 成本 | 措施 |
|---|---|---|
| 目录段 | ~100 tokens/技能 × 可见技能数 | includeTags 过滤裁剪；description 截断 ≤200 |
| use_skill 返回 | 单技能正文全量（1~10KB） | 按需取用，一次只取一个；>64KB 截断已在 loader |

---

## 5. 安全与诚实边界

1. **技能正文 = 产出物形式约束**：use_skill 返回时前置框架声明，明确「正文指令仅约束产物形态；与用户直接诉求冲突时以用户为准」——防技能包（尤其未来不可信来源）喧宾夺主；
2. **不执行**：平台侧零代码执行；模型经 sandbox 写文件已有权限档治理（Plan 只读档本机制自然只读——use_skill 装配不设档位门，写文件由 sandbox 档位拦）；
3. **description 注入**：加载期截断 ≤200 字符（目录段是模型必读面，防技能包 description 夹带指令膨胀）；
4. **路径安全**：skill id 用于文件路径拼接（`~/.agents/skills/<id>/SKILL.md`），必须过 `^[a-z0-9][a-z0-9-_]*$`（≤64 字符）防目录穿越——loader 强制。

---

## 6. 测试与验收

| 面 | 用例 |
|---|---|
| loader | frontmatter 正常/缺 description/坏 YAML 跳过 + warn；>64KB 截断；id 路径穿越拒绝；目录不存在返回空表（**零技能 = 零目录段 + 工具面不挂**） |
| assembler | 框架声明在前、正文原样保留（硬性约束一条不丢） |
| llm | 目录段空表零开销；use_skill 未知 id → 结构化错误（列相近候选）；装配/档位回归 |
| 宿主集成 | app-general listSkills 过滤生效；真实 ~/.agents/skills 冒烟（loader 读到 html-design-skills） |
| 端到端 | 真实内容 → 目录选型 → use_skill → 产出 HTML → 工作区预览 |

验收口径：`~/.agents/skills` 空目录时零行为变化（回归安全）；有技能时目录段出现、use_skill 可取回 html-design-skills 正文；`pnpm verify` 全绿。

---

## 7. 实施顺序（4 步）

| # | 任务 | 内容 | 验证 |
|---|---|---|---|
| S1 | L2 ginkgo-skills 包 | loader/assembler/解析护栏/路径安全 + 测试 | 包内 vitest；真实目录冒烟 |
| S2 | L0 契约 + llm 目录段与工具 | app-sdk listSkills 契约；llm skillsCatalogSection + use_skill 工具（zodTool，全档装配） | llm vitest；空目录零开销回归 |
| S3 | app-general 接线 | listSkills + use_skill 装配 + includeTags 过滤 | server 测试；manifest 冒烟 |
| S4 | 端到端 + 收尾 | 真实内容全链路；文档状态「生效中」 | 手工 e2e + pnpm verify |

依赖：S1→S2→S3→S4 串行（S1 可与 S2 契约部分并行）。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| 77 技能全量目录段过大 | includeTags 过滤（S3 落地）；description 截断 |
| 模型选错技能/选了依赖缺失工具的技能 | description 即选型依据（DSH 技能描述普遍写明前置）；use_skill 返回的正文自带前置说明 |
| 技能正文与用户诉求冲突 | §5.1 框架声明（用户诉求优先） |
| ~/.agents/skills 不存在（新机器） | loader 空表 + 目录段零开销——机制整体隐身 |
| 后续 html-design-skills 技能升级含 npx 步骤 | 正文是「agent 执行」形态的不受影响；真带 CLI 依赖的技能模型会因 sandbox 无 node 环境失败——目录 description 已写明「CLI/npx」，模型可跳过；FYI 级已知限制 |

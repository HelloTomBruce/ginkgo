# RFC：ginkgo-memory 跨会话记忆能力（C5 · 只设计不实施）

> **状态**：设计稿（评审通过后进 v0.8 排期）。本文是 ginkgo-memory 的唯一设计事实来源；
> 实施时以本文为契约基准，偏差须回写本文。
> 来源：平台生态路线图 §1①（★★★ 首位）+ 轨道 C 详设 [track-c-plan.md](track-c-plan.md) §5。

## 0. 为什么是平台基建而不是应用自持

评测对标（Claude memory 工具 / LangGraph store / DSH 记忆图谱）的共识：**记忆的语义必须应用自持**（客服记偏好、研究记结论、助理记习惯——语义完全不同），但**存取、隔离、预算、审计是共性基建**——每个应用各自发明存储与召回会导致：① 路径纪律破坏（写进 plugins 树/宿主 data 区）；② 预算失控；③ 无法统一治理。这与 `ctx.storage` 的立项逻辑完全同构（S2 先例）。

**边界（五原则「语义声明化」）**：平台供「存取 + 隔离 + 预算 + 审计」基建；**记什么、何时记、召回后如何使用 = 应用 prompt 自持**（平台 prompt 不含任何记忆话术）。

## 1. 契约位

### 1.1 权限词汇（AppPermission 增量）

| 词汇 | 语义 | 写能力 |
| --- | --- | --- |
| `memory.read` | 召回本应用记忆条目（进模型上下文） | — |
| `memory.write` | 写入/删除本应用记忆条目 | ✅ |

通道注入闸口模式（与 `mcp.access`/`app.storage` 同构）：未声明 → `ctx.memory` 缺席。三投影同步（manifest/labels/catalog）+ `EXECUTION_WRITE_CAPABLE_PERMISSIONS` 计入 write。

### 1.2 句柄签名（`ctx.memory`，注入方式同 `ctx.storage`）

```ts
interface AppMemoryChannel {
  /** 写入/更新一条记忆（appId 隔离；entryId 应用自管或平台生成） */
  remember(entry: {
    id?: string;                 // 缺省平台生成 UUID
    kind: "fact" | "preference" | "conclusion" | "note";  // 应用语义分类（平台不解释）
    content: string;             // 记忆正文（应用自持语义）
    importance?: number;         // 0–1，召回排序权重输入（缺省 0.5）
    ttlDays?: number;            // 过期天数（缺省永不过期）
    metadata?: Record<string, unknown>;
  }): Promise<{ id: string }>;

  /** 召回：关键词/语义检索（v1 关键词 + importance 加权；向量留开放问题） */
  recall(query: string, opts?: { limit?: number; kinds?: string[] }): Promise<
    Array<{ id: string; kind: string; content: string; importance: number; updatedAt: string }>
  >;

  /** 删除（用户「忘掉这个」场景与应用自清理） */
  forget(id: string): Promise<void>;
}
```

设计取向：**工具化召回（模型主动 recall）优于自动注入**（候选 B）——理由：① 自动注入（候选 A：turnAssembly 系统段）每 run 强制消耗 token，与「投影治理」哲学冲突；② 工具化让模型按需检索，与 src1_query 的既有心智一致；③ 注入通道的模板拼装是话术正则高危区（历史教训）。系统段只注入一段**记忆能力声明**（「你有长期记忆，recall 可查」——静态、幂等 marker 体系）。

## 2. 存储布局

```text
<GINKGO_HOME>/data/memory/<appId>/entries.json   # 单文档 JSON collection（原子写，复用 jsonCollectionStore）
```

- 路径监狱同 storage（`data/memory/<appId>/`，appId 经 package-resolution 校验拒路径符）；
- 单条目上限（如 4KB）与 collection 总量上限（如 2MB）——超限 remember 报错（Actionable Error）；
- 卸载语义：同 storage（保留用户数据，手动清理路径写进指南）；
- **向量占位**：entry 结构预留 `embedding?: number[]` 字段但不实现——v1 召回 = 关键词匹配 + importance 加权 + updatedAt 时近加权（Roadmap §5.1 蓝图的「固定权重」起步档）；向量库选型是开放问题（§6）。

## 3. 预算与治理

- **召回条目预算**：recall 结果经 harness tokenizer 计量，`AppMemoryChannel.recall` 的 limit 缺省按 token 预算截断（roadmap 锚点「harness tokenizer 做记忆预算」）；
- **审计**：remember/forget 落 `[memory]` 结构化遥测（appId/kind/size——内容不进遥测）；
- **多租户**：tenantId 维度随 WS-10 收口同步（当前匿名单租户，与 sessions 同口径）。

## 4. 与既有机制的关系

| 机制 | 关系 |
| --- | --- |
| `ctx.storage` | 互斥分工：storage = 应用**确定性状态**（收藏/模板）；memory = **模型可召回的软知识**（自然语言条目）。不共享存储区 |
| sessions 摘要 | 摘要是会话内投影压缩（自动、单槽）；memory 是跨会话显式记忆（应用驱动、多条目） |
| HITL 审批门 | memory.write 不进审批（低危自有数据）；若应用需要可自声明 approvalRules |

## 5. 实施切分（进 v0.8 后）

1. 词汇 + 目录 + 句柄（~1d）2. 召回加权 + 预算（~1d）3. 三投影 + 指南 + 模板示例（~0.5d）——依赖：无（纯增量契约）。

## 6. 开放问题（评审会裁决）

1. **向量库选型时机**：关键词加权的召回质量在多少条目规模后不够用？（触发条件建议：单应用条目 >500 或召回不准的真实投诉）
2. **跨应用共享记忆**（用户级而非应用级）：与「应用自持语义」的边界冲突面；建议默认否决，出现真实场景再立项。
3. **记忆的工具化 vs 注入化混合模式**：v1 工具化，是否需要「重要记忆自动注入」档？
4. **TTL 过期的执行时机**：惰性（recall 时过滤）vs 主动（定时清理——平台无调度器，倾向惰性）。
5. **多租户记忆隔离**的存储形状（与 WS-10 收口联动）。

## 7. 评审结论

（评审会记录处——通过/修改意见/排期裁决，回填本节。）

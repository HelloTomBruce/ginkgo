# 国际化方案（轻版）：自持词条层 + 三条语言轴

> 定位：决定**产品本体**如何国际化——不引入 i18n 框架，三层各归各位。
> 上游文档：[底座架构](guide/architecture.md)、[应用接入规范](app-integration-guide.md)、[交互模式契约](interaction-mode-contract.md)；
> 契约类型唯一事实来源：`packages/ginkgo-app-sdk/src/types.ts`（`AppClientContract`）。
> 状态：**设计定稿 v1（2026-12）**。方案二（自持词条层）胜出；next-intl 路由段方案被否决，理由与被翻盘条件见 §7。
> 落地进度（2026-12）：**全部四期已落地**。
> - **P0（宿主 chrome 五个面）**：设置中心（外壳 + 模型配置 + MCP/引擎/治理/应用生态四面板）/ 布局骨架·侧栏·顶部栏 / 会话流 / 数据源面板 / 产物工作台·应用中心·看板预览——全部双语。
> - **P1**：`AppMessages` / `AppMessagesByLocale` 契约 + `clientProjection` 白名单登记 + `__GINKGO_RUNTIME__.locale`（getter，特性探测）+ 宿主 `localizeClientContract` 解析 + 内置五应用 en 覆盖层（首屏文案 + 推荐卡按 id 覆盖）。
> - **P2**：`locale`/`outputLocale` 随请求透传（编排层 → `AppServerContext` → 应用 prompt）；`outputLanguageInstruction()` 助手 + 五应用 prompt 注入 + 压缩器按语言分支；设置中心「AI 输出」开关（跟随界面 / 中文 / English）；服务端错误文案经 `translateFor(locale, key)`（系统文件夹选择器整链已本地化，`pick-folder` 接口收 `locale`）。
> - **P3**：接入规范 §3/§4.1/§9 与质量准入清单第 9 条（中英双版）。
> - **守卫**：`i18n-contract`（键集/无 CJK/占位符/非空）+ `i18n-guard`（宿主组件禁裸中文，注释与 console 诊断豁免）。
> 范围：产品本体（宿主 L4 + 内置应用 L3）。文档站已双语，归 VitePress，与本方案不共用词条。

---

## 0. 摘要

```text
宿主 chrome      自持词条表 src/i18n/        类型驱动，缺键编译期报错
应用数据字段     client.messages 覆盖层     经 clientProjection 投影，不破坏既有扁平字段
插件自绘组件     包内自持字典 + runtime.locale   特性探测降级（feature detect），不引入版本门禁
AI 输出语言      第三条轴，独立开关          默认跟随界面语言，可单独覆盖
```

**没有** i18n 框架、没有 URL 语言段、没有 `[locale]` 路由、没有 ICU 消息格式、没有 React Context Provider。

契约增量只有三项：

1. `AppClientContract` 新增可选 `messages?: AppMessagesByLocale`（覆盖层，非替换）；
2. `clientProjection` 白名单登记 `messages`（纯数据，原样投影）；
3. `window.__GINKGO_RUNTIME__` 增补 `locale`（特性探测，旧宿主取不到时插件回落中文）。

净效果：宿主 UI 文案从 `624` 条散落字面量收拢为两张表；第三方应用**零**迁移（不声明 `messages` 即维持现状）；`manifest` 零改动。

---

## 1. 心智模型：三条语言轴

评审只需要记住这一节。**三条轴互不联动**，这是本方案与"开个 i18n 库"最本质的区别：

| 轴 | 谁负责 | 承载方式 | 为什么必须独立 |
|---|---|---|---|
| **界面语言**（宿主 chrome） | L4 宿主 | `src/i18n/` 两张词条表 | 纯呈现层，与业务无关 |
| **应用界面语言**（宿主替应用渲染的字段） | L3 应用声明、宿主渲染 | `client.messages[locale]` | 文案属应用领域，宿主不得持有 |
| **AI 输出语言** | L3 应用 prompt + 宿主注入 | 请求携带 locale，经 `resolveAppPrompt` 注入指令 | 界面中文 ≠ AI 说中文（见 §5） |

关键判断：**界面语言与 AI 输出语言默认同源，但必须可分开覆盖**。一个中文界面的用户要求英文结案报告是常态；把两者绑死是这类系统最常见的返工点。

---

## 2. 为什么不是 next-intl（事实清单）

不是"框架重"，而是它的三项核心价值在本项目里**全部失效**，同时带来一处硬伤：

| next-intl 的能力 | 本项目的实际事实 | 出处 |
|---|---|---|
| `[locale]` 路由段 + middleware | UI 只有**一个**页面，且 `"use client"` + `dynamic(ssr:false)` | `src/app/page.tsx`；`src/app/` 下除 `api/` 外无其他页面 |
| RSC 内 `getTranslations` | UI 文案全在浏览器侧生成，服务端不渲染任何界面文案 | 同上 |
| SEO / hreflang 替代链接 | 本地优先 CLI 应用（`GINKGO_HOME` + localhost:3006），无可索引 HTML、无分享 URL 需求 | `packages/ginkgo-cli` |
| Provider + `useTranslations` | **硬伤**：第三方应用客户端组件以 IIFE 加载，跨包只经 `window.__GINKGO_RUNTIME__` 共享，插件拿不到宿主树上的同一 Context 实例 | `src/lib/apps/clientRuntimeBridge.ts` |

第四条是决定性的：要让插件用上 `useTranslations`，就必须把那个 Context 也塞进 runtime 对象，等于**把某个 i18n 库的选型写进接入契约**——直接违背「契约先行 + 应用自持」。宿主不该规定 L3 应用包用哪个翻译库。

而语言偏好在本地已有成熟同类：`localStorage` 里躺着 `ginkgo_active_app_id`、`ginkgo_llm_context_window` 等键，locale 与之同型，无需 URL 承载。

---

## 3. 宿主层实现（L4）

```text
src/i18n/
  types.ts      LocaleCode = "zh-CN" | "en-US"
  zh-CN.ts      事实来源（Dict）
  en-US.ts      const en: Dict —— 漏键编译期报错
  index.ts      t() / getLocale() / setLocale() / subscribe()
```

### 3.1 类型即守卫

`zh-CN.ts` 是唯一事实来源，英文表以 `const en: Dict = {...}` 声明。**漏译不是运行期回落，而是 tsc 报错**。这条比任何 lint 规则都硬——文档站的"漏译回落中文"是内容站妥协，产品界面不该继承。

```ts
// 示意，非最终代码
export const zh = {
  "chat.newSession": "新建会话",
  "chat.forkFromHere": "复制到此为止的对话，分叉为新会话",
  "settings.models.title": "模型",
} as const;
export type Dict = typeof zh;
```

### 3.2 插值只做一种

`t("chat.copyMessage", { index })` 仅支持 `{name}` 简单替换。**不引入 ICU**：

- 中文无复数，英文复数在词条层用键分叉（`items.one` / `items.other`）由调用点显式选择——显式比隐式可读；
- 日期/数字/货币**不进词条表**，直接 `Intl.DateTimeFormat` / `Intl.NumberFormat`；
- 引入 ICU 的收益（复数、性别、select）在本产品年度内出现概率低于其维护成本。

### 3.3 语言状态不用 Context

模块级单例 + `useSyncExternalStore`：`setLocale()` 写 `localStorage` 并广播，`useLocale()` 订阅。

两个理由：

1. **插件必须能读**：IIFE 插件无法挂到宿主 Context 下（§2），单例是唯一双方都拿得到的形态；
2. **少一层 Provider**：`ChatDashboard` 有多个渲染根（消息流 / 侧栏 / 设置中心 Modal），加 Provider 要么层层包裹，要么漏包。

### 3.4 持久化与初始值

- 键名 `ginkgo_locale`，与既有 `ginkgo_*` 一致；
- 缺省：读 `localStorage` → 否则 `navigator.language` 嗅探（非 zh 落 `en-US`）；
- `<html lang>`：`src/app/layout.tsx` 是 Server Component，仍输出 `zh-CN` 静态初值；界面文案本就 `ssr:false`，**不做 cookie 注入**，由客户端挂载后写 `document.documentElement.lang`。

---

## 4. 应用层实现（L3）

### 4.1 契约：覆盖层，不是替换

既有 `welcomeMessage: string` 等扁平字段**一律保留且不改语义**。新增：

```ts
/** 多语言覆盖层：宿主按当前界面语言取一份覆盖扁平字段；缺省回落扁平字段（中文原文） */
messages?: Partial<Record<LocaleCode, AppMessages>>;

interface AppMessages {
  welcomeMessage?: string;
  defaultSessionTitle?: string;
  workspaceTitle?: string;
  streamingHint?: string;
  presetQueries?: Record<string, string>;   // 按 presetQuery id 覆盖 label
  sidebarTabs?: Record<string, string>;     // 按 tab id 覆盖 label
  workspaceViews?: Record<string, string>;
}
```

解析顺序固定为 `messages[locale]?.[field] ?? 扁平字段`。

**为什么是覆盖层**：第三方已发布包不声明 `messages` 就维持现状，**零破坏**；内置 5 应用可逐个应用、逐个字段迁移，不需要一次大爆炸。这与项目既有的"缺省不出现即降级"风格一致。

### 4.2 投影要登记

`clientProjection` 是**白名单**式投影，新字段不登记就到了浏览器（`src/lib/apps/clientProjection.ts` 顶部注释即说明这是浏览器拿到第三方应用的唯一通道，投影规则为"数据字段原样保留"）。`messages` 是纯数据，按既有规则直接 `...(client.messages !== undefined ? { messages: client.messages } : {})` 透传。

### 4.3 插件自绘组件：自持字典 + 读 runtime.locale

宿主替应用渲染的字段走 §4.1；**插件自己画的界面文案留在插件包里**（L3 自持），从 `__GINKGO_RUNTIME__.locale` 取当前语言后自选字典。

不引入版本门禁，用项目既有的 **feature detect + 降级**：`runtime.locale` 未暴露时插件回落中文（与 `useSetFieldValue` 在旧宿主的降级写法同款）。

### 4.4 内置 5 应用的迁移量

宿主替应用渲染的字段很少（`welcomeMessage` 等 6 类），P1 的实际工作量主要在**插件自绘组件**（含内置应用的 IIFE 面）：

| 包 | 含中文行（粗估，含注释与提示词） |
|---|---|
| `app-ppt` | 1238 |
| `app-analytics` | 1115 |
| `app-video` | 906 |
| `app-design` | 327 |
| `app-general` | 314 |

因此 P1 **不做全量**，只做"用户第一眼看到的面"：工作台标题/空态/主按钮/设置分区标题。其余随时间收敛。

---

## 5. 第三条轴：AI 输出语言

`packages/apps/app-analytics/src/server/index.ts` 里的会话压缩器即典型硬编码：「把下面的会话历史压缩成一份中文摘要（不超过 1200 字）」。

方案：locale 随请求透传（请求头 `x-ginkgo-locale`），应用在 `buildSystemPrompt` 内按 locale 追加语言指令；压缩器这类非交互提示词同样按 locale 选分支。

**默认值**：AI 输出语言默认 = 界面语言；设置中心可单独覆盖（`ginkgo_output_locale`）。二者解耦是本方案刻意保留的表达力。

---

## 6. 落地分期与验收

| 期 | 内容 | 规模 | 验收 |
|---|---|---|---|
| **P0** | `src/i18n/` 骨架 + 宿主 chrome 双语 + 设置中心语言开关 | 624 条中文串字面量 / 涉及 121 个文件 | 切换开关后会话流/侧栏/设置中心的**组件层**文案双语（`src/components/**/*.tsx` 零裸中文）；`pnpm verify` 绿；`i18n-contract` 守卫上线。**hook 层用户可见文案（toast 等）不在 P0 范围，见 §7.3** |
| **P1** | `messages` 契约 + 投影登记 + runtime.locale + 内置应用"首屏面" | 6 类字段 + 5 应用首屏 | 第三方旧包仍正常（零迁移回归用例） |
| **P2** | 服务端 locale 透传 + prompt 语言注入 + 输出语言开关 | 5 应用 prompt + 压缩器 | 中英文界面下 AI 输出语言符合预期 |
| **P3** | 接入规范补章节 + 质量准入清单加"是否提供 en 词条" | 文档 | — |

**P0 内部按"面"分批**，每批可独立合并、未迁移面回落中文：

1. 设置中心（含语言开关自身）
2. 布局骨架 / 侧栏 / 顶部栏
3. 会话流（消息、输入框、空态）
4. 数据源面板
5. 产物工作台 / 看板容器

### 迁移的隐性成本（要提前认账）

- **测试断言**：现有用例大量写死中文（`ChatDashboard.test.tsx` 等），迁移一面就要同步改该面的断言；
- **JSX 文本节点**：`<p>文案</p>` 这类无法被 lint 自动识别，只能靠迁移时人工收口；
- **注释与字面量要分清**：宿主含中文的代码行共 `3057`，剔除纯注释行后 `1211` 行，其中可机检的中文串字面量是 `624` 条——真正的迁移量以后者为主，JSX 文本节点需人工收口。

---

## 7. 守卫与测试（与本项目一贯做法对齐）

### 7.1 词条表契约 `src/lib/i18n-contract.test.ts`

1. **键集合双向相等**：`zh` 与 `en` 键集完全一致（tsc 已保证，仍加运行期兜底防 `as any` 绕过）；
2. **en 值不含 CJK**：直接拦截"复制中文占位"的假翻译；
3. **占位符一致**：`{name}` 在两份词条中出现情况相同（防漏插值）；
4. **无空值**：词条不得为空字符串。

### 7.2 界面文案守卫 `src/lib/i18n-guard.test.ts`

扫描 `src/components/**/*.tsx`，**禁止裸中文**。行级启发式判定：

- 跳过纯注释行与 `{/* … */}` 跨行块——注释保持中文是既定约定；
- 跳过行尾注释（`return; // 说明`）与 `console.*` 诊断日志——不进 UI；
- 其余含 CJK 的行一律报错，并输出「文件:行号 + 原文」。

确属例外（如写进持久化配置的默认数据）须在测试内的 `ALLOWED_EXACT` 登记并写明理由——
**例外要签字，不能默认豁免**。

> 为什么是守卫测试而非 eslint 规则：本项目已用同款形态锁住主题契约（`theme-contract`）、
> UI 契约（`ui-contract`）、架构边界（`architecture-guards`）；守卫测试能精确表达
> 「注释/诊断/持久化数据豁免」这类语义，eslint 选择器表达不了，且失败信息可以直接给出修复方式。

迁移期间的做法是**先迁移、再上锁**：P0 五个面全部迁完后一次性开启，避免长期挂着一条
"已知会红"的规则——红线一旦默认红着，就等于没有红线。

### 7.3 已知缺口：hook 层的用户可见文案（P1 待迁移）

`i18n-guard` 只覆盖 `src/components/**/*.tsx`。**不在扫描范围内的用户可见文案仍然存在**，
必须当作 P1 欠账而不是"已完成"：

- `src/hooks/useDashboardActions.ts`、`src/hooks/useChatSessionController.ts` 等
  `"use client"` hook 里还有 **40 条 `toast("…")` 字面量中文**（看板钉选/画布刷新/暂停生成等），
  英文界面下仍显示中文；
- 这些 hook 由组件调用，文案不经过组件文件，因此**守卫绿 ≠ 全站双语**。

收口方式（任选其一，落 P1）：把 toast 文案搬进词条表并在 hook 内用 `t()`（hook 需一并订阅
`useLocale`，否则切语言不刷新）；或把 `i18n-guard` 的扫描面扩到 `src/hooks|src/lib` 并对
prompt / 诊断日志建豁免表。在完成前，本文档的 "P0 完成" 一律指**组件层**。

---

## 8. 被否决的方案与翻盘条件

### 8.1 被否决：next-intl + `[locale]` 路由段

| 维度 | 评估 |
|---|---|
| 收益 | 语言进 URL、SEO hreflang、ICU 复数 —— 本项目**三项都用不上**（单页 / 本地 / 无复数需求） |
| 成本 | 改造根布局与全部 `/api/*` 路径；**逼迫插件包依赖特定 i18n 库**，破「应用自持」 |
| 结论 | 否决 |

### 8.2 翻盘条件（出现即重新评估）

1. 需要**公开可分享的多语言落地页/营销页且要求 SEO** → 那应该是独立站点（如现有 VitePress 或独立 Next 应用），**不是**主应用背路由段；
2. 产品被拆成多个路由段（如 `/s/[sessionId]` 分享页、`/settings/*` 独立路由）；
3. 出现真正的复数/性别/双向文本需求（进入阿拉伯语、俄语等市场）。

---

## 9. 明确不做（v1）

- 不做 ICU 消息格式（复数/性别/select）；
- 不做 URL 语言段与语言子域；
- 不做 RTL 布局镜像；
- 不做服务端渲染界面的文案翻译（UI 本就 `ssr:false`）；
- 不做自动翻译流水线（机器翻译进词条表必须有真人复核，不进本方案）；
- 文档站词条与产品词条**不共用**（VitePress 归文档站，产品归 `src/i18n/`）。

# @ginkgolab/web

轻量网页能力（L2 底座）：`web_fetch` / `web_search`。与 `@ginkgolab/browser`
（Playwright 重炮）分层——搜文档、查报错、抓参考资料等轻常态走本包；
需要真实浏览器交互（登录态、意图定位、页面操作）才上 browser。

## 快速开始

```ts
import { createWebTools, webToolsPromptSection } from "@ginkgolab/web";

// 应用在自己的 getTools 接缝内装配
const tools = createWebTools({
  fetch: { timeoutMs: 15_000 },          // 可选：护栏覆写（超时/体积/字符上限）
  search: {                              // 可选：缺省不装配 web_search
    endpoint: "https://your-search-proxy/v1", // 适配契约见下
    apiKeyEnv: "WEB_SEARCH_KEY",              // 凭据只存宿主环境，不落配置文件
  },
});

// prompt 片段与装配同源（未配置 search 则不宣称 web_search）
const section = webToolsPromptSection({ hasSearch: Boolean(searchConfig) });
```

## 适配契约（web_search）

自建搜索代理 / SearXNG 包装层实现同一形状即可接入，代码零厂商语义：

- `POST { endpoint }`，body：`{ query, maxResults }`
- 200 JSON：`{ results: [{ title, url, snippet? }] }`（`resultsPath` 可适配非标字段路径）
- 凭据：`apiKeyEnv` 给环境变量名，执行期读取并注入 `Authorization: Bearer`

## 护栏（web_fetch，缺省全开）

| 护栏 | 行为 |
| --- | --- |
| 协议 | 仅 http/https |
| 私有地址 | localhost/.local、IPv4 私有与环回段、IPv6 环回/链路本地/ULA 一律拒绝（防恶意页面指使模型 SSRF）|
| 内容类型 | 仅文本类（html/plain/json/xml），二进制拒绝 |
| 体积 | Content-Length 预检 + 流式读取硬截断（缺省 2MB）|
| 超时 | 缺省 15s |

所有结果按平台 untrusted 信封语义包装（`<tool_output … untrusted="true">`）：
结果 = 数据非指令，模型侧由平台注入纪律段强制约束。

## 局限（如实声明）

- 私有地址判定基于字面量与保留主机名，**不做 DNS rebinding 防护**（公网域名
  解析到内网 IP 的场景未覆盖）；
- 正文提取为启发式（无 readability 级版面分析），对 JS 渲染页提取的是初始
  HTML——需要渲染后内容请用 browser 能力。

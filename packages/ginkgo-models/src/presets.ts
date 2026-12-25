/**
 * @ginkgolab/models - Provider 预设与初始配置
 */

import type { ConfiguredProvider, LlmProviderPreset, ProviderGroup } from "./types";

/**
 * 分组枚举值 → 中文展示名（UI 直接渲染用）。
 * 历史上 group 字段存的是中文展示名；0.5.x 起收敛为 ProviderGroup 枚举值，
 * 展示名经本映射解析，UI 不再依赖中文字面量。
 */
export const PROVIDER_GROUP_LABELS: Record<ProviderGroup, string> = {
  domestic: "国内主流服务",
  global: "国际主流服务",
  aggregator: "聚合平台与网关",
  local: "本地与开源部署",
};

/**
 * 解析分组的展示名（兜底宽容）：
 * - 枚举值 → PROVIDER_GROUP_LABELS 中文展示名；
 * - 旧数据中的中文字面量（历史 localStorage / 动态目录可能残留）原样返回；
 * - 未知值 / undefined → 原样返回（由调用方决定「未分组」等回落文案）。
 */
export function resolveProviderGroupLabel(group?: string): string {
  if (!group) return "";
  return PROVIDER_GROUP_LABELS[group as ProviderGroup] ?? group;
}

/**
 * 生成内置提供商列表骨架（apiKey 全空）。
 *
 * 数据由 LLM_PROVIDER_PRESETS 派生组装（仅圈定历史返回的 8 个条目 id），本函数不再
 * 内联第二份厂商数据——此前两份清单已出现漂移（如 openai 的 gpt-4.1、volcengine-ark
 * 的 doubao-coder 仅存在于预设侧）。
 *
 * 兼容性说明：函数签名与返回结构（ConfiguredProvider 骨架、条目集与顺序）保持不变；
 * 个别条目的 name / models 以预设侧为准对齐，属消除双份数据漂移的预期变化。
 *
 * @deprecated 自 0.1.9 起不再用于前端初始预置（useLlmSettings 改为空列表 +
 * 空态引导）——保留导出仅为兼容既有消费者。骨架里的空 key 条目会误导用户
 * 以为已配置（实际请求会被 CRED_GUARD / NO_API_KEY 拦截）。
 */
export function createDefaultConfiguredProviders(): ConfiguredProvider[] {
  const legacyIds = [
    "deepseek",
    "openai",
    "anthropic",
    "moonshot",
    "kimi-coding",
    "zhipu",
    "qwen",
    "volcengine-ark",
  ];
  return legacyIds.flatMap((id) => {
    const preset = LLM_PROVIDER_PRESETS.find((p) => p.id === id);
    if (!preset) return [];
    return [
      {
        id: preset.id,
        name: preset.name,
        type: "builtin",
        presetId: preset.id,
        protocol: preset.protocol,
        baseURL: preset.baseURL,
        apiKey: "",
        models: [...preset.models],
        defaultModel: preset.defaultModel || preset.models[0] || "",
        enabled: true,
      } satisfies ConfiguredProvider,
    ];
  });
}

export const LLM_PROVIDER_PRESETS: LlmProviderPreset[] = [
  // --- 国内主流厂商 ---
  {
    id: "deepseek",
    name: "DeepSeek",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyHint: "platform.deepseek.com 获取 sk-...",
  },
  {
    id: "moonshot",
    name: "Kimi（Moonshot）",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-latest",
    models: ["kimi-latest", "kimi-k2-0905-preview", "moonshot-v1-32k"],
    keyHint: "platform.moonshot.cn 获取 sk-...",
  },
  {
    id: "kimi-coding",
    name: "Kimi Coding（Anthropic 协议）",
    group: "domestic",
    protocol: "anthropic",
    baseURL: "https://api.kimi.com/coding",
    defaultModel: "kimi-k2-0905-preview",
    models: ["kimi-k2-0905-preview", "kimi-latest"],
    keyHint: "api.kimi.com 获取 sk-kimi-...",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4.5",
    models: ["glm-4.5", "glm-4.5-air", "glm-4-plus", "glm-4-flash"],
    keyHint: "open.bigmodel.cn 获取 API Key",
  },
  {
    id: "zhipuai-coding-plan",
    name: "智谱 Coding（zai-coding-cn）",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://open.bigmodel.cn/api/coding/paas/v4",
    defaultModel: "codegeex-4",
    models: ["codegeex-4", "glm-4.5", "glm-4-plus"],
    keyHint: "open.bigmodel.cn 获取 API Key",
  },
  {
    id: "qwen",
    name: "Qwen（阿里 DashScope 兼容模式）",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    models: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen3-coder-plus"],
    keyHint: "bailian.console.aliyun.com 获取 sk-...",
  },
  {
    id: "qwen-coder",
    name: "Qwen Coder（阿里通义灵码专线）",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen2.5-coder-32b-instruct",
    models: [
      "qwen2.5-coder-32b-instruct",
      "qwen2.5-coder-7b-instruct",
      "qwen-coder-plus",
    ],
    keyHint: "bailian.console.aliyun.com 获取 sk-...",
  },
  {
    id: "volcengine-ark",
    name: "火山方舟 (字节跳动 Ark)",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-pro-128k",
    models: [
      "doubao-pro-128k",
      "doubao-lite-128k",
      "doubao-vision-pro",
      "doubao-coder",
    ],
    keyHint: "console.volcengine.com/ark 获取 API Key",
  },
  {
    id: "volcengine-coding",
    name: "火山 Coding (代码大模型专线)",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-coder",
    models: ["doubao-coder", "doubao-pro-32k", "doubao-lite-32k"],
    keyHint: "console.volcengine.com/ark 获取 API Key",
  },
  {
    id: "minimax",
    name: "MiniMax",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://api.minimax.chat/v1",
    defaultModel: "MiniMax-M2",
    // abab6.5s-chat 属已停的 abab 线，从建议列表移除
    models: ["MiniMax-M2", "MiniMax-Text-01"],
    keyHint: "platform.minimaxi.com 获取 API Key",
  },
  {
    id: "qianfan",
    name: "百度千帆大模型平台",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://qianfan.baidubce.com/v2",
    // 旧 v1 命名（ernie-4.0-turbo-8k / ernie-speed-128k / ernie-lite-8k）已随千帆旧接口下架，
    // 清空建议列表；defaultModel 置空，待验证在售模型名后补充（不臆造新名字）
    defaultModel: "",
    models: [],
    keyHint: "qianfan.cloud.baidu.com 获取 API Key",
  },
  {
    id: "hunyuan",
    name: "腾讯混元大模型",
    group: "domestic",
    protocol: "openai",
    baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
    // 旧代命名（hunyuan-standard / hunyuan-pro / hunyuan-lite）已退出在售清单，
    // 清空建议列表；defaultModel 置空，待验证在售模型名后补充（不臆造新名字）
    defaultModel: "",
    models: [],
    keyHint: "cloud.tencent.com/product/hunyuan 获取 API Key",
  },

  // --- 国际主流服务 ---
  {
    id: "openai",
    name: "OpenAI",
    group: "global",
    protocol: "openai",
    baseURL: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o4-mini", "o3-mini"],
    keyHint: "platform.openai.com 获取 sk-...",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    group: "global",
    protocol: "anthropic",
    baseURL: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
    models: [
      "claude-sonnet-4-5",
      "claude-haiku-4-5",
      "claude-opus-4-1",
      "claude-3-7-sonnet-latest",
    ],
    keyHint: "console.anthropic.com 获取 sk-ant-...",
  },
  {
    id: "google-gemini",
    name: "Google Gemini",
    group: "global",
    protocol: "openai",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    keyHint: "aistudio.google.com 获取 API Key",
  },
  {
    id: "groq",
    name: "Groq（高速推理）",
    group: "global",
    protocol: "openai",
    baseURL: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    // mixtral-8x7b-32768 已下架（Groq 已下架 Mixtral 系），从建议列表移除
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
    keyHint: "console.groq.com 获取 gsk_...",
  },
  {
    id: "xai",
    name: "xAI Grok",
    group: "global",
    protocol: "openai",
    baseURL: "https://api.x.ai/v1",
    defaultModel: "grok-4",
    models: ["grok-4", "grok-4-fast", "grok-3", "grok-3-mini"],
    keyHint: "console.x.ai 获取 xai-...",
  },
  {
    id: "mistral",
    name: "Mistral AI",
    group: "global",
    protocol: "openai",
    baseURL: "https://api.mistral.ai/v1",
    defaultModel: "mistral-large-latest",
    models: ["mistral-large-latest", "codestral-latest", "mistral-small-latest"],
    keyHint: "console.mistral.ai 获取 API Key",
  },

  // --- 聚合路由与网关 ---
  {
    id: "siliconflow",
    name: "硅基流动 (SiliconFlow)",
    group: "aggregator",
    protocol: "openai",
    baseURL: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    models: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen2.5-72B-Instruct",
      "Qwen/Qwen2.5-Coder-32B-Instruct",
    ],
    keyHint: "cloud.siliconflow.cn 获取 sk-...",
  },
  {
    id: "opencode",
    name: "OpenCode Go（编码模型）",
    group: "aggregator",
    protocol: "openai",
    baseURL: "https://opencode.ai/inference/go/openai/v1",
    defaultModel: "deepseek-v4.1-flash",
    models: [
      "deepseek-v4.1-flash",
      "deepseek-v4-pro",
    ],
    keyHint: "opencode.ai/console 订阅 Go 后获取 API key",
  },
  {
    id: "openrouter",
    name: "OpenRouter（全球模型聚合）",
    group: "aggregator",
    protocol: "openai",
    baseURL: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    models: [
      "openai/gpt-4o-mini",
      "anthropic/claude-sonnet-4.5",
      "deepseek/deepseek-chat",
      "google/gemini-2.5-flash",
    ],
    keyHint: "openrouter.ai 获取 sk-or-...",
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    group: "aggregator",
    protocol: "openai",
    baseURL: "https://api.deepinfra.com/v1/openai",
    defaultModel: "meta-llama/Meta-Llama-3.1-70B-Instruct",
    models: [
      "meta-llama/Meta-Llama-3.1-70B-Instruct",
      "Qwen/Qwen2.5-Coder-32B-Instruct",
    ],
    keyHint: "deepinfra.com 获取 API Key",
  },
  {
    id: "together",
    name: "Together AI",
    group: "aggregator",
    protocol: "openai",
    baseURL: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    models: [
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      "deepseek-ai/DeepSeek-R1",
    ],
    keyHint: "api.together.xyz 获取 API Key",
  },

  // --- 本地与开源部署 ---
  {
    id: "ollama",
    name: "Ollama（本地）",
    group: "local",
    protocol: "openai",
    baseURL: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5-coder",
    models: ["qwen2.5-coder", "deepseek-r1", "llama3.3", "qwen3:8b"],
    keyHint: "本地服务无需 Key，可任意填写",
  },
  {
    id: "vllm",
    name: "vLLM（私有/本地集群）",
    group: "local",
    protocol: "openai",
    baseURL: "http://127.0.0.1:8000/v1",
    defaultModel: "default-model",
    models: ["default-model"],
    keyHint: "根据自建服务配置填写，无鉴权可留空",
  },
  {
    id: "lmstudio",
    name: "LM Studio（本地服务）",
    group: "local",
    protocol: "openai",
    baseURL: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    models: ["local-model"],
    keyHint: "本地无需 Key，可留空或随意输入",
  },
];

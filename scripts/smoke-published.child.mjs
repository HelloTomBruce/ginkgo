/**
 * 发布后冒烟的"子进程脚本"：安装目录内的真实消费者视角检查。
 * 由 scripts/smoke-published.mjs 复制到临时工程后执行（ESM 解析以脚本位置为准）。
 */
const out = [];
let failed = false;

async function check(label, fn) {
  try {
    out.push(`${label}: ✅ ${await fn()}`);
  } catch (err) {
    failed = true;
    out.push(`${label}: ❌ ${err.code || ""} ${String(err.message).split("\n")[0]}`);
  }
}

const ENTRIES = [
  "@ginkgolab/app-sdk",
  "@ginkgolab/models",
  "@ginkgolab/chart-spec",
  "@ginkgolab/datasources",
  "@ginkgolab/datasources/sqlGuard",
  "@ginkgolab/components/server",
  "@ginkgolab/harness-core",
  "@ginkgolab/harness-core/mcp",
  "@ginkgolab/sandbox",
  "@ginkgolab/llm",
  // diagram/web：曾因 smoke 主脚本清单漏项而从未被覆盖——补上（单一事实来源修复）
  "@ginkgolab/diagram",
  "@ginkgolab/web",
];

for (const specifier of ENTRIES) {
  await check(specifier, async () => `${Object.keys(await import(specifier)).length} 个导出`);
}

// 出口面检查对象（/manifest /server /definition）
const EXPORT_APPS = ["@ginkgolab/app-analytics", "@ginkgolab/app-design"];
// 根入口封禁对象（ROOTLESS：根出口内联客户端组件，发布形态刻意不暴露 "."）。
// 全部安装形态应用已切换 install 根出口（ppt/video Phase 0、design/general
// Phase 1、analytics Phase 2）——本清单当前为空，机制保留给未来形态。
const ROOTLESS_APPS = [];

for (const app of EXPORT_APPS) {
  await check(`${app}/manifest`, async () => {
    const mod = await import(`${app}/manifest`);
    const manifest =
      mod.analyticsManifest ??
      mod.designManifest ??
      Object.values(mod).find((v) => v && typeof v === "object" && typeof v.id === "string");
    if (!manifest?.id) throw new Error("manifest 未导出可识别的 id");
    return `id=${manifest.id}`;
  });

  await check(`${app}/server`, async () => `${Object.keys(await import(`${app}/server`)).length} 个导出`);

  await check(`${app}/definition`, async () => {
    const mod = await import(`${app}/definition`);
    const def = mod.default ?? Object.values(mod).find((v) => v?.manifest && v?.client);
    if (!def?.client?.welcomeMessage) throw new Error("应用定义缺少 client 契约");
    return `id=${def.manifest.id}，client.welcomeMessage 可读`;
  });

  if (ROOTLESS_APPS.includes(app)) {
    await check(`${app} 根入口封禁`, async () => {
      try {
        await import(app);
        throw new Error("根入口仍可 import（应被封禁）");
      } catch (err) {
        if (err.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw err;
        return err.code;
      }
    });
  }
}

// app-ppt：npm 安装形态（第一个走通「resolve 裸包名 → 根出口 install 定义」闭环的应用）。
// 与上面 ROOTLESS 应用相反——根入口**必须**可加载，且工具装配随定义自带
// （第三方应用没有宿主 runtimeServers 分支）。
await check("@ginkgolab/app-ppt 根入口（npm 安装定义）", async () => {
  const mod = await import("@ginkgolab/app-ppt");
  const def = mod.default ?? mod.pptInstallPackage;
  if (def?.manifest?.id !== "ppt") throw new Error("install 定义 manifest.id != ppt");
  if (typeof def.server?.getTools !== "function")
    throw new Error("安装定义缺 server.getTools（第三方应用工具必须自带）");
  if (typeof def.server?.dispatchAction !== "function")
    throw new Error("安装定义缺 server.dispatchAction");
  if (typeof def.server?.buildSystemPrompt !== "function")
    throw new Error("安装定义缺 server.buildSystemPrompt");
  if (!def.server?.deliverable?.evidenceMarkers?.length)
    throw new Error("安装定义缺 server.deliverable 证据标记");
  if (!def.client?.welcomeMessage) throw new Error("缺 client.welcomeMessage");
  return "id=ppt，getTools/dispatchAction/deliverable 随定义自带";
});

await check("@ginkgolab/app-ppt/server", async () => `${Object.keys(await import("@ginkgolab/app-ppt/server")).length} 个导出`);

// app-video：npm 安装形态第二样本（环境校验契约 checkEnvironment 的首个消费者）
await check("@ginkgolab/app-video 根入口（npm 安装定义）", async () => {
  const mod = await import("@ginkgolab/app-video");
  const def = mod.default ?? mod.videoInstallPackage;
  if (def?.manifest?.id !== "video") throw new Error("install 定义 manifest.id != video");
  if (typeof def.server?.getTools !== "function")
    throw new Error("安装定义缺 server.getTools（第三方应用工具必须自带）");
  if (typeof def.server?.dispatchAction !== "function")
    throw new Error("安装定义缺 server.dispatchAction");
  if (typeof def.server?.healthCheck !== "function")
    throw new Error("安装定义缺 server.healthCheck");
  if (typeof def.server?.checkEnvironment !== "function")
    throw new Error("安装定义缺 server.checkEnvironment（安装期环境校验契约）");
  if (!def.server?.deliverable?.evidenceMarkers?.length)
    throw new Error("安装定义缺 server.deliverable 证据标记");
  if (!def.client?.welcomeMessage) throw new Error("缺 client.welcomeMessage");
  return "id=video，工具装配与环境校验随定义自带";
});

await check("@ginkgolab/app-video/server", async () => `${Object.keys(await import("@ginkgolab/app-video/server")).length} 个导出`);

// app-analytics：单一应用模型迁移 Phase 2（install 根出口 + datasources 管理器
// 内移 + client-runtime IIFE 双通道）。
await check("@ginkgolab/app-analytics 根入口（npm 安装定义）", async () => {
  const mod = await import("@ginkgolab/app-analytics");
  const def = mod.default ?? mod.analyticsInstallPackage;
  if (def?.manifest?.id !== "analytics") throw new Error("install 定义 manifest.id != analytics");
  if (def.manifest.package !== "@ginkgolab/app-analytics")
    throw new Error("安装定义缺 manifest.package（宿主 plugins 定位依赖它）");
  if (def.manifest.clientEntry !== "dist/client-runtime.global.js")
    throw new Error("安装定义缺 manifest.clientEntry（客户端插槽 IIFE 双通道）");
  if (typeof def.server?.getTools !== "function")
    throw new Error("安装定义缺 server.getTools（datasources 管理器内移后工具必须随定义自带）");
  if (typeof def.server?.dispatchAction !== "function")
    throw new Error("安装定义缺 server.dispatchAction（动作网关通道）");
  if (typeof def.server?.buildSystemPrompt !== "function")
    throw new Error("安装定义缺 server.buildSystemPrompt");
  if (!def.server?.deliverable?.evidenceMarkers?.length)
    throw new Error("安装定义缺 server.deliverable 证据标记");
  if (!def.client?.welcomeMessage) throw new Error("缺 client.welcomeMessage");
  if (def.client?.WorkspaceComponent)
    throw new Error("安装定义 client 应为纯数据（组件经 client-runtime IIFE 交付）");
  return "id=analytics，datasources 内移 + clientEntry IIFE 双通道就绪";
});

// app-design：单一应用模型迁移 Phase 1（install 根出口，ppt 同款）。
// 与 ppt 的差异：listArtifacts 随定义自带（DesignService 内移，宿主补丁收回包内）。
await check("@ginkgolab/app-design 根入口（npm 安装定义）", async () => {
  const mod = await import("@ginkgolab/app-design");
  const def = mod.default ?? mod.designInstallPackage;
  if (def?.manifest?.id !== "design") throw new Error("install 定义 manifest.id != design");
  if (typeof def.server?.getTools !== "function")
    throw new Error("安装定义缺 server.getTools（工具必须随定义自带）");
  if (typeof def.server?.dispatchAction !== "function")
    throw new Error("安装定义缺 server.dispatchAction");
  if (typeof def.server?.healthCheck !== "function")
    throw new Error("安装定义缺 server.healthCheck");
  if (typeof def.server?.listArtifacts !== "function")
    throw new Error("安装定义缺 server.listArtifacts（DesignService 内移后必须随定义自带）");
  if (!def.client?.welcomeMessage) throw new Error("缺 client.welcomeMessage");
  // HITL 回归防线：安装形态的 client 是纯数据，函数式 condition 会被剥离——
  // 规则必须以可序列化的 argsMatch 形态随定义交付，否则高危写入无审批。
  if (!def.client?.approvalRules?.some((rule) => rule.argsMatch))
    throw new Error("安装定义缺可序列化的 client.approvalRules（HITL 审批在安装形态静默失效）");
  return "id=design，getTools/dispatchAction/healthCheck/listArtifacts + HITL 审批随定义自带";
});

// app-general：单一应用模型迁移 Phase 1（种子形态，private 不发布但 tarball
// 质量同标准——CLI 种子预装 Phase 4 将物理分发本 tarball）。
// 仅 --from-pack 模式覆盖：种子包不上 registry，--version 模式的安装集里没有它。
if (process.env.SMOKE_INCLUDE_SEEDS === "1") {
  await check("@ginkgolab/app-general 根入口（npm 安装定义）", async () => {
    const mod = await import("@ginkgolab/app-general");
    const def = mod.default ?? mod.generalInstallPackage;
    if (def?.manifest?.id !== "general") throw new Error("install 定义 manifest.id != general");
    if (typeof def.server?.getTools !== "function")
      throw new Error("安装定义缺 server.getTools（工具必须随定义自带）");
    if (typeof def.server?.dispatchAction !== "function")
      throw new Error("安装定义缺 server.dispatchAction");
    if (typeof def.server?.onSessionEnd !== "function")
      throw new Error("安装定义缺 server.onSessionEnd（浏览器实例缓存释放钩子）");
    if (typeof def.server?.healthCheck !== "function")
      throw new Error("安装定义缺 server.healthCheck");
    if (!def.client?.welcomeMessage) throw new Error("缺 client.welcomeMessage");
    // HITL 回归防线：高危终端命令审批必须随安装定义交付（见 design 处注释）
    if (!def.client?.approvalRules?.some((rule) => rule.argsMatch))
      throw new Error("安装定义缺可序列化的 client.approvalRules（HITL 审批在安装形态静默失效）");
    return "id=general，getTools/dispatchAction/onSessionEnd/healthCheck + HITL 审批随定义自带";
  });

  await check("@ginkgolab/app-general/server", async () => `${Object.keys(await import("@ginkgolab/app-general/server")).length} 个导出`);
}

console.log(out.join("\n"));
if (failed) process.exit(1);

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

const APPS = ["@ginkgolab/app-analytics", "@ginkgolab/app-design"];

for (const app of APPS) {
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

console.log(out.join("\n"));
if (failed) process.exit(1);

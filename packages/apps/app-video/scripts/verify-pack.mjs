#!/usr/bin/env node
// npm 安装形态打包校验（应用自治版）：
//   1. publishConfig 根出口 "." 必须含 "default" 条件（安装器 require.resolve 依赖）；
//   2. dist/install.js 可加载，且工具装配随定义自带
//      （getTools / dispatchAction / healthCheck / checkEnvironment / deliverable）——
//      第三方应用没有宿主 runtimeServers 分支，静态契约即运行时全量；
//   3. 客户端契约为纯数据（无 WorkspaceComponent）。
// 仓级 verify-pack（scripts/verify-pack.mjs）另做 ROOTLESS 封禁与发布出口一致性，
// 两者互补不重复。
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";
import { register } from "node:module";

// workspace 依赖（app-sdk/harness-core/sandbox）开发态 main 是 TS 源码，
// 裸 Node 加载不了：dist 产物存在时重定向到 dist/index.js（未构建则报错提示先 build）
await register("./verify-pack-loader.mjs", import.meta.url);

const pkgDir = path.resolve(new URL("..", import.meta.url).pathname);
const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));

const rootExport = pkg.publishConfig?.exports?.["."];
if (!rootExport?.default) {
  throw new Error(
    "publishConfig 根出口缺少 default 条件：安装器用 CJS require.resolve 解析，\"import\" 条件不命中会报 No \"exports\" main defined"
  );
}
if (!rootExport.default.endsWith("dist/install.js")) {
  throw new Error(`根出口 default 必须指向 dist/install.js，实际：${rootExport.default}`);
}

const mod = await import(pathToFileURL(path.join(pkgDir, "dist", "install.js")));
const app = mod.default;
const assert = (cond, message) => {
  if (!cond) throw new Error(`verify-pack 失败：${message}`);
};

assert(app && typeof app === "object", "dist/install.js 默认导出缺失");
assert(app.manifest?.id === "video", `manifest.id 应为 video，实际 ${app.manifest?.id}`);
assert(typeof app.server?.getTools === "function", "getTools 未随定义自带");
assert(typeof app.server?.dispatchAction === "function", "dispatchAction 未随定义自带");
assert(typeof app.server?.healthCheck === "function", "healthCheck 未随定义自带");
assert(typeof app.server?.checkEnvironment === "function", "checkEnvironment 未随定义自带（安装期环境校验契约）");
assert(
  Array.isArray(app.server?.deliverable?.evidenceMarkers) &&
    app.server.deliverable.evidenceMarkers.length > 0,
  "deliverable.evidenceMarkers 缺失"
);
assert(typeof app.client?.welcomeMessage === "string", "client.welcomeMessage 缺失");
assert(!("WorkspaceComponent" in app.client), "安装形态客户端契约必须为纯数据（无 WorkspaceComponent）");

console.log(
  `[app-video] verify-pack OK：根出口可加载，工具装配随定义自带（getTools/dispatchAction/healthCheck/checkEnvironment/deliverable）`
);

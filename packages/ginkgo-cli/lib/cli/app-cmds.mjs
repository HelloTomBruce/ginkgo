#!/usr/bin/env node
// ginkgo capabilities / ginkgo app：能力自省与应用校验（bin/ginkgo.mjs 拆分）。
import fssync from "node:fs";
import path from "node:path";
import {
  loadCapabilityCatalog,
  parseCapabilitiesArgs,
  renderCatalogList,
  renderCatalogEntry,
  suggestCatalogIds,
} from "../capabilities.mjs";
import { PKG_ROOT, positionalArgs } from "./shared.mjs";

export async function handleCapabilities(args) {
  const parsed = parseCapabilitiesArgs(args);
  if (parsed.error) {
    console.error(`\x1b[31m[错误] ${parsed.error}\x1b[0m`);
    process.exit(1);
  }
  const { catalog, warning } = await loadCapabilityCatalog(PKG_ROOT);
  if (!catalog) {
    console.error(`\x1b[31m[错误] ${warning}\x1b[0m`);
    process.exit(1);
  }
  if (parsed.json) {
    if (parsed.id !== undefined) {
      const entry = catalog.find((item) => item.id === parsed.id);
      if (!entry) {
        console.error(`\x1b[31m[错误] 未知条目：${parsed.id}\x1b[0m`);
        const suggestions = suggestCatalogIds(catalog, parsed.id);
        if (suggestions.length > 0) {
          console.error(`相近候选：${suggestions.join(", ")}`);
        }
        process.exit(1);
      }
      console.log(JSON.stringify(entry, null, 2));
    } else {
      console.log(JSON.stringify(catalog, null, 2));
    }
    return;
  }
  if (parsed.id !== undefined) {
    const entry = catalog.find((item) => item.id === parsed.id);
    if (!entry) {
      console.error(`\x1b[31m[错误] 未知条目：${parsed.id}\x1b[0m`);
      const suggestions = suggestCatalogIds(catalog, parsed.id);
      if (suggestions.length > 0) {
        console.error(`相近候选：${suggestions.join(", ")}`);
      }
      process.exit(1);
    }
    console.log(renderCatalogEntry(entry));
    return;
  }
  console.log(renderCatalogList(catalog));
}

/**
 * ginkgo app validate：应用静态预检（docs/cli-create-app-plan.md §4.4）。
 * 只读 package.json + src/manifestMeta.ts，不构建、不执行应用代码。
 */

export async function handleApp(args) {
  const [subcommand, ...rest] = args;
  if (subcommand !== "validate" && subcommand !== "verify") {
    console.error("用法: ginkgo app validate <应用目录> | ginkgo app verify <应用目录> [选项]");
    console.error("validate：静态预检（manifest 词汇/兼容声明/出口形态/产物存在性，不构建）");
    console.error("verify：双形态 conformance 校验（--mode source|build|tarball|all，默认 all）");
    process.exit(1);
  }
  if (subcommand === "verify") {
    await handleAppVerify(rest);
    return;
  }
  const positional = positionalArgs(rest);
  if (positional.length !== 1) {
    console.error("用法: ginkgo app validate <应用目录>");
    process.exit(1);
  }
  const { validateApp, formatViolations, loadPlatformContractForValidate } =
    // 相对 lib/cli/ 的兄弟目录（e9da481 拆分时误写成 ../lib/ 致 validate 命令直接崩溃）
    await import("../validate-app.mjs");
  const target = path.resolve(process.cwd(), positional[0]);
  if (!fssync.existsSync(path.join(target, "package.json"))) {
    console.error(`\x1b[31m[错误] ${target} 不是应用目录（缺 package.json）\x1b[0m`);
    process.exit(1);
  }
  // 平台契约读取（O8 硬化）：fallback = 硬失败退出。validate 的核心职责是
  // 「应用声明 ↔ 宿主」ABI 一致性判定——用静态回退值判定会产出「可能不准」
  // 的结论，与其给误导性结果，不如显式拒绝并指引重装/升级。
  const { contract, source } = await loadPlatformContractForValidate(PKG_ROOT);
  if (source === "fallback") {
    console.error(
      `\x1b[31m[错误] 未能从当前平台解析 app-sdk 契约常量，无法做可信的兼容判定（拒绝回退静态值）。\x1b[0m`
    );
    console.error(
      `请确认 @ginkgolab/cli 安装完整后重试：npm i -g @ginkgolab/cli@latest（或仓库内 pnpm cli:assemble 同步 runtime）`
    );
    process.exit(1);
  }
  const violations = await validateApp(target, contract);
  console.log(formatViolations(violations, target));
  process.exit(violations.length === 0 ? 0 : 1);
}

/**
 * ginkgo app verify：双形态 conformance 校验（O8 / TASK-130）。
 *
 * 三模式（--mode source|build|tarball|all，默认 all）：
 *   source   静态源码契约（permissions/policy 六字段词汇/toolPermissions/依赖单向/warn 词表）
 *   build    构建（--skip-build 跳过）+ jsdom+vm 真实求值 clientEntry IIFE → 导出形状/泄漏拦截
 *   tarball  npm pack → 隔离 GINKGO_HOME 安装布局 → 真实装载 install.js → 装配断言 + 动作冒烟
 *
 * 退出码：error > 0 → 1；仅 warn → 0（推广期口径，DEC-1798186520574③）。
 */
async function handleAppVerify(rest) {
  const modeArg = (() => {
    const idx = rest.indexOf("--mode");
    return idx >= 0 ? rest[idx + 1] : undefined;
  })();
  const skipBuild = rest.includes("--skip-build");
  const jsonOut = rest.includes("--json");
  const mode = modeArg ?? "all";
  if (!["source", "build", "tarball", "all"].includes(mode)) {
    console.error(`\x1b[31m[错误] 未知 --mode "${mode}"（可选：source / build / tarball / all）\x1b[0m`);
    process.exit(1);
  }
  const positional = positionalArgs(rest.filter((a) => !a.startsWith("--") && a !== mode));
  if (positional.length !== 1) {
    console.error("用法: ginkgo app verify <应用目录> [--mode source|build|tarball|all] [--skip-build] [--json]");
    process.exit(1);
  }
  const target = path.resolve(process.cwd(), positional[0]);
  if (!fssync.existsSync(path.join(target, "package.json"))) {
    console.error(`\x1b[31m[错误] ${target} 不是应用目录（缺 package.json）\x1b[0m`);
    process.exit(1);
  }

  const {
    verifySource,
    verifyBuildIife,
    verifyTarball,
    formatVerifyReport,
    summarizeIssues,
  } = await import("../app-verify.mjs");

  // 平台契约（validate 同源桥；fallback 不做兼容判定——改为 error issue 不硬退，
  // verify 其余维度（policy 词汇/IIFE 形状/装配断言）不依赖契约值）
  const { loadPlatformContractForValidate } = await import("../validate-app.mjs");
  const { contract, source } = await loadPlatformContractForVerify(PKG_ROOT, loadPlatformContractForValidate);

  /** @type {import("../app-verify.mjs").VerifyIssue[]} */
  const issues = [];
  const modes = mode === "all" ? ["source", "build", "tarball"] : [mode];
  const artifact = {};

  if (modes.includes("source")) {
    issues.push(...(await verifySource(target, source === "app-sdk" ? contract : undefined)));
  }
  if (modes.includes("build")) {
    issues.push(...(await verifyBuildIife(target, { skipBuild })));
  }
  if (modes.includes("tarball")) {
    const { issues: tarIssues, artifact: tarArtifact } = await verifyTarball(target, { cliPkgRoot: PKG_ROOT });
    issues.push(...tarIssues);
    Object.assign(artifact, tarArtifact);
  }

  if (jsonOut) {
    console.log(
      JSON.stringify(
        { appRoot: target, mode, issues, summary: summarizeIssues(issues), artifact },
        null,
        2
      )
    );
  } else {
    console.log(formatVerifyReport(target, mode, issues, artifact));
  }
  process.exit(summarizeIssues(issues).passed ? 0 : 1);
}

/** 平台契约读取薄包装（verify 对 fallback 降级继续跑，由 verifySource 报 contract.load error） */
async function loadPlatformContractForVerify(cliPkgRoot, loader) {
  try {
    return await loader(cliPkgRoot);
  } catch {
    return { contract: undefined, source: "fallback" };
  }
}


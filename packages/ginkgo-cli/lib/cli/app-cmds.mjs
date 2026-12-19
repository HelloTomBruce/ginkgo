#!/usr/bin/env node
// ginkgo capabilities / ginkgo app：能力自省与应用校验（bin/ginkgo.mjs 拆分）。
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
  if (subcommand !== "validate") {
    console.error("用法: ginkgo app validate <应用目录>");
    console.error("当前仅支持 validate 子命令（静态预检：manifest 词汇/兼容声明/出口形态/产物存在性）");
    process.exit(1);
  }
  const positional = positionalArgs(rest);
  if (positional.length !== 1) {
    console.error("用法: ginkgo app validate <应用目录>");
    process.exit(1);
  }
  const { validateApp, formatViolations, loadPlatformContractForValidate } =
    await import("../lib/validate-app.mjs");
  const target = path.resolve(process.cwd(), positional[0]);
  if (!fssync.existsSync(path.join(target, "package.json"))) {
    console.error(`\x1b[31m[错误] ${target} 不是应用目录（缺 package.json）\x1b[0m`);
    process.exit(1);
  }
  const { contract, source } = await loadPlatformContractForValidate(PKG_ROOT);
  if (source === "fallback") {
    console.warn(
      `\x1b[33m[validate] 未能从当前平台解析契约常量，已回退静态值判定兼容声明——结果可能不准，请确认 CLI 安装完整\x1b[0m`
    );
  }
  const violations = await validateApp(target, contract);
  console.log(formatViolations(violations, target));
  process.exit(violations.length === 0 ? 0 : 1);
}


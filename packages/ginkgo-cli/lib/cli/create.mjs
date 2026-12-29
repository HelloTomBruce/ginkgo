#!/usr/bin/env node
// ginkgo create：应用脚手架初始化（bin/ginkgo.mjs 拆分；纯逻辑在 lib/create-app.mjs）。
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import {
  parseCreateArgs,
  normalizeAppId,
  loadPlatformContract,
  resolveTemplateDir,
  validateCreateInput,
  assertTargetDirEmpty,
  buildTokens,
  createApp,
  detectPackageManager,
  nextStepsMessage,
  readReactVersion,
  readZodVersion,
} from "../create-app.mjs";
import { PKG_ROOT, pkgVersion } from "./shared.mjs";

export async function handleCreate(args) {
  const parsed = parseCreateArgs(args);
  if (parsed.error) {
    console.error(`\x1b[31m[错误] ${parsed.error}\x1b[0m`);
    process.exit(1);
  }
  const { options } = parsed;
  const targetDir = path.resolve(process.cwd(), parsed.dir);

  const templateDir = await resolveTemplateDir(PKG_ROOT, options.template);
  if (!templateDir) {
    console.error(`\x1b[31m[错误] 未找到应用模板（templates/app）\x1b[0m`);
    console.error(`请确认 @ginkgolab/cli 安装完整；仓库内开发请先执行 pnpm cli:assemble 同步模板`);
    process.exit(1);
  }

  // 平台契约盖章（O8 硬化）：解析失败 = 硬失败退出（回退值盖章会生成
  // 与宿主不一致的兼容声明，装载期被拒——把环境缺件拦在 create 门口）。
  let contract;
  try {
    contract = await loadPlatformContract(PKG_ROOT);
  } catch (err) {
    console.error(`\x1b[31m[错误] ${err?.message ?? err}\x1b[0m`);
    process.exit(1);
  }

  // 默认值（--yes 或全默认值回车即完成）
  const dirBase =
    parsed.dir === "." ? path.basename(process.cwd()) : path.basename(targetDir);
  const appIdDefault = normalizeAppId(dirBase);
  const answers = {
    appId: options.id ?? appIdDefault,
    appName: options.name ?? dirBase,
    packageName: options.packageName ?? `@local/${appIdDefault}`,
    description:
      options.description ?? `基于 ginkgo create 创建的 Ginkgo 应用`,
  };

  // 交互式收集（TTY 且未 --yes 时逐项询问；CI/脚本场景 --yes 全默认值）
  if (!options.yes && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const ask = async (label, current) => {
        const input = (await rl.question(`${label}（${current}）: `)).trim();
        return input || current;
      };
      answers.appId = await ask("应用 id", answers.appId);
      answers.appName = await ask("显示名", answers.appName);
      answers.packageName = await ask("npm 包名（@scope/name）", answers.packageName);
      answers.description = await ask("描述", answers.description);
    } finally {
      rl.close();
    }
  }

  const errors = validateCreateInput({
    appId: answers.appId,
    packageName: answers.packageName,
    template: options.template,
    name: answers.appName,
    description: answers.description,
  });
  if (errors.length > 0) {
    for (const error of errors) console.error(`\x1b[31m[错误] ${error}\x1b[0m`);
    process.exit(1);
  }

  try {
    await assertTargetDirEmpty(targetDir);
  } catch (err) {
    console.error(`\x1b[31m[错误] ${err?.message ?? err}\x1b[0m`);
    process.exit(1);
  }

  const tokens = buildTokens({
    appId: answers.appId,
    appName: answers.appName,
    packageName: answers.packageName,
    description: answers.description,
    cliVersion: pkgVersion,
    contract,
    reactVersion: await readReactVersion(PKG_ROOT),
    zodVersion: await readZodVersion(PKG_ROOT),
  });
  let result;
  try {
    result = await createApp({ targetDir, templateDir, tokens });
  } catch (err) {
    console.error(`\x1b[31m[错误] 应用创建失败：${err?.message ?? err}\x1b[0m`);
    process.exit(1);
  }

  console.log(`\x1b[32m✓ 应用已创建：${targetDir}\x1b[0m`);
  console.log(`\x1b[90m  模板: ${options.template} · ${result.written.length} 个文件 · 契约 ${contract.platformRange} / clientAbi ${contract.clientAbi}（${contract.source}）\x1b[0m`);
  if (result.leftovers.length > 0) {
    // 模板出现 token 表之外的占位符 = 模板漂移（守卫测试应早已拦截），大声告警
    console.warn(
      `\x1b[33m[create] 模板含未替换的占位符：${result.leftovers.join(", ")}——请升级 CLI 或上报模板漂移\x1b[0m`
    );
  }

  const packageManager = detectPackageManager();
  if (options.install) {
    console.log(`[create] 安装依赖（${packageManager} install，cwd=${targetDir}）…`);
    const installChild = spawn(packageManager, ["install"], {
      cwd: targetDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    const code = await new Promise((resolve) => {
      installChild.on("exit", (c) => resolve(c ?? 1));
      installChild.on("error", () => resolve(1));
    });
    if (code !== 0) {
      console.warn(`\x1b[33m[create] 依赖安装失败（exit ${code}）——请手动执行 ${packageManager} install\x1b[0m`);
    }
  }

  // CONTRACT.md：能力契约速查（由 CAPABILITY_CATALOG 渲染 + 模板已用接缝标注）
  try {
    // 相对 lib/cli/ 的兄弟目录（e9da481 拆分时误写成 ../lib/ 致 CONTRACT.md 一直生成失败）
    const { renderContractDoc, loadContractCatalog } = await import("../contract-doc.mjs");
    const contractCatalog = await loadContractCatalog(PKG_ROOT);
    await fs.writeFile(
      path.join(targetDir, "CONTRACT.md"),
      renderContractDoc({
        catalog: contractCatalog,
        cliVersion: pkgVersion,
        platformRange: contract.platformRange,
        clientAbi: contract.clientAbi,
      }) + "\n",
      "utf-8"
    );
  } catch (err) {
    console.warn(
      `\x1b[33m[create] CONTRACT.md 生成失败（不影响工程）: ${err?.message ?? err}\x1b[0m`
    );
  }

  console.log(nextStepsMessage({ targetDir, packageName: answers.packageName, packageManager }));
}

/**
 * ginkgo capabilities：能力目录自省（docs/cli-create-app-plan.md §4.3 投影一）。
 * 数据源 = 运行时解析到的 app-sdk CAPABILITY_CATALOG（版本与平台一致）。
 */

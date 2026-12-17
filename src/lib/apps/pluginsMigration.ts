/**
 * 存量扁平插件树 → per-app 私有树 的一次性迁移（阶段 3b）。
 *
 * 背景（docs/plugin-dependency-isolation-design.md §5.2）：阶段 3a 起新装应用落
 * `plugins/apps/<enc>/`；存量用户的旧树（`plugins/node_modules` 扁平布局）需要
 * 首启一次性搬迁：把应用本体 rename 进各自私有树、从旧全局并集提取该应用的直接
 * 依赖声明、非白名单依赖（旧闭包投影/registry 下载物）随本体一并搬迁进 per-app
 * 树、按白名单重建契约闭包链接（runtime 供给，**不触网**），最后清空旧扁平树。
 * 声明了但旧树里不存在的依赖记入 missing（下次安装补齐），不静默丢弃。
 *
 * 幂等：`plugins/.migrated-v2` 标记 + 目录存在性续跑（中途失败再次启动继续）。
 * 回退：迁移前把 `plugins/node_modules` 条目清单快照到 `plugins/.migration-backup.json`
 * （只记路径不拷内容）；迁移中失败时把已挪走的包目录挪回原位（best-effort）。
 * 应急开关：`GINKGO_PLUGINS_LAYOUT=flat` 时跳过迁移（路径助手退回旧布局）。
 */
import fs from "node:fs/promises";
import fssync from "node:fs";
import path from "node:path";
import { isRuntimeSuppliedAllowed } from "./contractAllowlist";
import {
  appNodeModulesDir,
  appPackageDir,
  declareAppDependencies,
  isLegacyFlatLayout,
  provisionContractClosure,
} from "./pluginTree";

/** 迁移完成标记（存在即跳过） */
export const MIGRATION_MARKER = ".migrated-v2";
/** 迁移前快照（路径清单，非内容） */
export const MIGRATION_BACKUP = ".migration-backup.json";

export interface PluginTreeMigrationReport {
  /** 本次是否真正执行了迁移 */
  migrated: boolean;
  /** 未执行时的原因（already-migrated / no-legacy-tree / layout=flat） */
  reason?: string;
  /** 本次搬迁的应用包名 */
  apps: string[];
  /** 契约闭包重建后仍缺失的依赖（不触网：留给下次安装补齐） */
  missing: string[];
}

export async function migrateLegacyPluginTree(args: {
  pluginsDir: string;
  runtimeNm: string;
  /** 已安装应用的包名清单（config/apps.json 的 package 字段） */
  packages: string[];
}): Promise<PluginTreeMigrationReport> {
  const { pluginsDir, runtimeNm, packages } = args;
  const empty = (reason: string): PluginTreeMigrationReport => ({
    migrated: false,
    reason,
    apps: [],
    missing: [],
  });

  if (isLegacyFlatLayout()) return empty("layout=flat");
  if (fssync.existsSync(path.join(pluginsDir, MIGRATION_MARKER))) {
    return empty("already-migrated");
  }
  const legacyNm = path.join(pluginsDir, "node_modules");
  if (!fssync.existsSync(legacyNm)) return empty("no-legacy-tree");

  // 迁移前快照：旧 node_modules 条目清单（只记路径、不拷内容）
  const snapshot = (await fs.readdir(legacyNm, { withFileTypes: true })).map((e) => e.name);
  await fs.writeFile(
    path.join(pluginsDir, MIGRATION_BACKUP),
    JSON.stringify({ at: new Date().toISOString(), entries: snapshot }, null, 2) + "\n",
    "utf-8"
  );

  // 旧全局并集声明（应用声明提取的来源）
  let legacyDeps: Record<string, string> = {};
  try {
    const legacyPkg = JSON.parse(
      await fs.readFile(path.join(pluginsDir, "package.json"), "utf-8")
    ) as { dependencies?: Record<string, string> };
    legacyDeps = legacyPkg.dependencies ?? {};
  } catch {
    // 旧声明缺失：仅搬迁目录，声明按应用自身 package.json 兜底
  }

  // 搬迁动作台账（失败回退用）：应用本体是 move（rename，唯一所有者）；
  // 依赖目录是 copy（旧扁平树里一份真实目录可能被多个应用共享，源保留到清旧树）
  const moved: Array<{ from: string; to: string; kind: "move" | "copy" }> = [];
  const apps: string[] = [];
  const missing: string[] = [];

  try {
    for (const pkg of packages) {
      const from = path.join(legacyNm, pkg);
      if (!fssync.existsSync(from)) continue; // 未装过，或已迁（续跑）
      const to = appPackageDir(pluginsDir, pkg);
      if (fssync.existsSync(to)) continue; // 已在 per-app 树（续跑）
      await fs.mkdir(path.dirname(to), { recursive: true });
      try {
        await fs.rename(from, to);
      } catch {
        // 跨设备 rename 退化：复制后删除
        await fs.cp(from, to, { recursive: true });
        await fs.rm(from, { recursive: true, force: true });
      }
      moved.push({ from, to, kind: "move" });
      apps.push(pkg);
    }

    // 逐应用：写 per-app 声明 + 按白名单重建契约闭包（runtime 供给，不触网）
    for (const pkg of packages) {
      const pkgDir = appPackageDir(pluginsDir, pkg);
      if (!fssync.existsSync(pkgDir)) continue;
      let appDeps: Record<string, string> = {};
      let appVersion: string | undefined;
      try {
        const manifest = JSON.parse(
          await fs.readFile(path.join(pkgDir, "package.json"), "utf-8")
        ) as { version?: string; dependencies?: Record<string, string> };
        appDeps = manifest.dependencies ?? {};
        appVersion = manifest.version;
      } catch {
        // 包 manifest 不可读：声明按旧并集兜底
      }
      const perApp: Record<string, string> = {};
      for (const dep of Object.keys(appDeps)) {
        // 旧并集优先（记的是解析后精确版本），缺失时回落应用自身声明
        perApp[dep] = legacyDeps[dep] ?? appDeps[dep];
      }
      perApp[pkg] = legacyDeps[pkg] ?? appVersion ?? "*";
      await declareAppDependencies(pluginsDir, pkg, perApp);

      const closure = await provisionContractClosure(pluginsDir, pkg, runtimeNm);
      missing.push(...closure.missing);

      // 非白名单依赖（阶段 2 后闭包不再投影）：把旧扁平树里的物理条目搬迁进
      // per-app 树——cp + rename 到 staging（真实目录可能被多应用共享，源保留到
      // 清旧树）；旧树里也没有的（声明了但从未落地，旧闭包曾标 missing 的形态）
      // → 记入 missing，由下次安装补齐（迁移不触网）。
      const appNm = appNodeModulesDir(pluginsDir, pkg);
      for (const dep of Object.keys(appDeps)) {
        if (dep.startsWith("node:") || isRuntimeSuppliedAllowed(dep)) continue;
        const dest = path.join(appNm, dep);
        if (await fs.lstat(dest).catch(() => null)) continue; // 续跑：已迁
        const legacyEntry = path.join(legacyNm, dep);
        const stat = await fs.lstat(legacyEntry).catch(() => null);
        if (!stat) {
          missing.push(dep);
          continue;
        }
        await fs.mkdir(path.dirname(dest), { recursive: true });
        const tmp = `${dest}.mig-${process.pid}.tmp`;
        await fs.rm(tmp, { recursive: true, force: true });
        if (stat.isSymbolicLink()) {
          // 旧闭包 symlink（绝对路径指向 runtime）：原样重建为 symlink——不依赖
          // fs.cp 的链接语义（跨 Node 版本行为差异），dangling 链接也可安全重建
          await fs.symlink(
            await fs.readlink(legacyEntry),
            tmp,
            process.platform === "win32" ? "junction" : "dir"
          );
        } else {
          await fs.cp(legacyEntry, tmp, { recursive: true });
        }
        await fs.rename(tmp, dest);
        moved.push({ from: legacyEntry, to: dest, kind: "copy" });
      }
    }

    // 清空旧扁平树（剩余条目都是旧共享闭包投影/别的应用遗留）
    await fs.rm(legacyNm, { recursive: true, force: true });
    await fs.rm(path.join(pluginsDir, ".resolved.json"), { force: true });
    await fs.writeFile(
      path.join(pluginsDir, MIGRATION_MARKER),
      JSON.stringify({ at: new Date().toISOString(), apps }, null, 2) + "\n",
      "utf-8"
    );
    return { migrated: true, apps, missing };
  } catch (err) {
    // 失败回退（best-effort）：move 条目把目录挪回旧位置；copy 条目（依赖目录）
    // 删除已落 per-app 的副本即可——源在旧树里从未被动过
    for (const m of moved.reverse()) {
      try {
        if (m.kind === "move") {
          if (!fssync.existsSync(m.from)) {
            await fs.mkdir(path.dirname(m.from), { recursive: true });
            await fs.rename(m.to, m.from);
          }
        } else {
          await fs.rm(m.to, { recursive: true, force: true });
        }
      } catch {
        // 回退失败不掩盖原错误
      }
    }
    throw err;
  }
}

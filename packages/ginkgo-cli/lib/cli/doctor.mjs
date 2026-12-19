#!/usr/bin/env node
// ginkgo doctor：环境体检（bin/ginkgo.mjs 拆分）。
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export function resolveDoctorHome(args) {
  let home = process.env.GINKGO_HOME || process.env.GINKGO_DATA_DIR || path.join(os.homedir(), ".ginkgo");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--home") home = path.resolve(process.cwd(), args[++i]);
  }
  return home;
}

/** 存储体检：各目录占用 + 保留策略计划（--dry-run / 默认只报告，不删除） */

export async function handleDoctor(args, { homeDir }) {
  const dryRun = !args.includes("--apply");
  const dirSize = async (dir) => {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      let total = 0;
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) total += await dirSize(full);
        else {
          const st = await fs.stat(full).catch(() => null);
          total += st?.size ?? 0;
        }
      }
      return total;
    } catch {
      return 0;
    }
  };
  const fmt = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const stat = async (label, dir) => {
    const size = await dirSize(dir);
    console.log(`  ${label.padEnd(12)} ${fmt(size).padStart(10)}  ${dir}`);
    return size;
  };

  console.log(`[doctor] 存储根: ${homeDir}${dryRun ? "（dry-run：只报告，不删除；加 --apply 执行清理）" : ""}`);
  let total = 0;
  total += await stat("config/", path.join(homeDir, "config"));
  total += await stat("secrets/", path.join(homeDir, "secrets"));
  total += await stat("data/", path.join(homeDir, "data"));
  total += await stat("plugins/", path.join(homeDir, "plugins"));
  console.log(`  ${"合计".padEnd(12)} ${fmt(total).padStart(10)}`);

  // 保留策略计划（批次 E W5d）：清理对象 = 会话沙箱目录（<appId>/<sessionId>，
  // 按 mtime 判龄）；工作区记录只是元数据不动。与服务器同一语义
  // （src/lib/storageRetention.ts planSandboxRetention）。
  try {
    const root = path.join(homeDir, "data", "workspaces");
    const storageJson = path.join(homeDir, "config", "storage.json");
    let config = {};
    try {
      config = JSON.parse(await fs.readFile(storageJson, "utf-8"));
    } catch {}
    const ws = config.workspaces ?? {};
    if (!ws.maxAgeDays && !ws.maxCount) {
      console.log("[doctor] 未配置保留策略（config/storage.json）——不做清理。示例：");
      console.log('  { "workspaces": { "maxAgeDays": 90, "maxCount": 200 } }');
    } else {
      const DAY = 86400000;
      const now = Date.now();
      const dirs = [];
      for (const appId of await fs.readdir(root).catch(() => [])) {
        const appDir = path.join(root, appId);
        for (const sessId of await fs.readdir(appDir).catch(() => [])) {
          const abs = path.join(appDir, sessId);
          const st = await fs.stat(abs).catch(() => null);
          if (st?.isDirectory()) dirs.push({ rel: `${appId}/${sessId}`, abs, mtimeMs: st.mtimeMs });
        }
      }
      const flagged = new Map();
      if (ws.maxAgeDays > 0) {
        const cutoff = now - ws.maxAgeDays * DAY;
        for (const d of dirs) {
          if (d.mtimeMs < cutoff) flagged.set(d.rel, d);
        }
      }
      if (ws.maxCount > 0) {
        const kept = dirs.slice().sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, ws.maxCount).map((d) => d.rel);
        for (const d of dirs) if (!kept.includes(d.rel)) flagged.set(d.rel, d);
      }
      console.log(`[doctor] 保留策略命中 ${flagged.size}/${dirs.length} 个会话沙箱目录`);
      for (const [rel] of flagged) console.log(`  - ${rel}`);
      if (!dryRun && flagged.size > 0) {
        for (const [rel] of flagged) {
          await fs.rm(path.join(root, rel), { recursive: true, force: true }).catch(() => {});
        }
        console.log(`[doctor] 已清理 ${flagged.size} 个（--apply）`);
      }
    }
  } catch (err) {
    console.warn(`[doctor] 工作区扫描异常（已忽略）: ${String(err)}`);
  }
}

/**
 * ginkgo create：应用脚手架初始化（docs/cli-create-app-plan.md §3）。
 * 纯逻辑在 lib/create-app.mjs；本函数只负责交互收集与输出。
 */

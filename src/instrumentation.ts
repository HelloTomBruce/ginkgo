/**
 * 服务端启动引导（Next.js instrumentation）。
 *
 * 两件事必须发生在「首个请求之前」：
 *   1. 解析并下发统一存储根（`GINKGO_RESOLVED_HOME`）。能力包与应用包禁止
 *      import 宿主模块，它们的模块级单例经该变量读取存储根；晚解析会让先被判定的
 *      包回退到 cwd，形成分裂存储。
 *   2. 按 `config/apps.json` 注册应用（内置 + 已安装的第三方）。否则动态安装的
 *      应用重启后不在注册表里——安装等于一次性有效。
 *
 * 两者都用动态 import 延迟加载，避免把应用包依赖图拖进 instrumentation 自身的编译单元。
 */
export async function register(): Promise<void> {
  // edge runtime 无 node:fs；存储根与应用引导只在 nodejs runtime 有意义
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { getDatasourcesConfigFile, getGinkgoHomeDir, getSecretsDir, hasLegacyLocalStorage } =
    await import("@/lib/storagePaths");

  const home = getGinkgoHomeDir();
  console.log(`[storage] 数据根: ${home}`);

  // 0.3.0 起数据根默认 ~/.ginkgo、不再"看目录内容猜"。cwd 里的旧布局（./data、
  // ./config）会被**忽略**——这正是用户"以为数据丢了"的场景，必须告警：
  //   a) 未显式配置且 cwd 有旧布局 → 提示 GINKGO_LOCAL_STORAGE / storage:migrate；
  //   b) 显式配置了别的根且 cwd 有旧布局 → 提示两处并存、给出迁移助手。
  // CLI 启动器（bin/ginkgo.mjs）有同款提示；这里覆盖 pnpm start / 裸 next start。
  const explicit =
    process.env.GINKGO_HOME?.trim() || process.env.GINKGO_DATA_DIR?.trim();
  const { isLocalStorageEnabled } = await import("@/lib/storagePaths");
  if (hasLegacyLocalStorage()) {
    if (!explicit && !isLocalStorageEnabled()) {
      console.warn(
        `[storage] 检测到当前目录存在旧布局（./data 或 ./config），但本次运行的数据根是 ${home}。` +
          "0.3.0 起不再自动沿用当前目录：如需继续用当前目录请设 GINKGO_LOCAL_STORAGE=1" +
          "（pnpm dev / pnpm start 已自动设置）；如需把旧数据并入新根，运行 `pnpm storage:migrate`（只复制、不删源）。"
      );
    } else if (explicit) {
      console.warn(
        "[storage] 检测到本地 ./data 或 ./config 与显式配置的存储根并存。" +
          "平台不会自动迁移；如需合并请执行 `pnpm storage:migrate`（先复制、校验后再手动删除源目录）。"
      );
    }
  }

  // 一次性迁移：把数据源连接串搬进 secrets/（幂等）。
  // 只在"首次访问数据源管理器"时迁移是不够的——不打开设置面板的用户会一直保留明文
  // DSN（回归实测：只 curl /api/apps 时配置文件没被迁移）。这里只碰 config 层，
  // 不初始化 manager，避免把原生依赖（duckdb/sqlite）拖进启动路径。
  // 存储保留策略（批次 E W5d）：后台异步执行，不阻塞启动；默认无配置 = 不清理。
  // 清理对象 = 会话沙箱目录（<appId>/<sessionId>，按 mtime 判龄）；工作区记录
  // 只是元数据不清理。
  void (async () => {
    try {
      const { applySandboxRetention } = await import("@/lib/storageRetention");
      const { getConfigDir, getWorkspacesRootDir } = await import("@/lib/storagePaths");
      const plan = await applySandboxRetention({
        configDir: getConfigDir(),
        workspacesRootDir: getWorkspacesRootDir(),
        dryRun: false,
      });
      if (plan.items.length > 0) {
        console.log(
          `[retention] 已按 storage.json 策略清理 ${plan.items.length}/${plan.scanned} 个过期会话沙箱目录`
        );
      }
    } catch (err) {
      console.warn("[retention] 清理异常（已忽略）:", err);
    }
  })();

  try {
    const { migrateInlineSecrets } = await import("@ginkgolab/datasources");
    const moved = migrateInlineSecrets(
      getDatasourcesConfigFile(),
      getSecretsDir()
    );
    if (moved > 0) {
      console.log(
        `[datasources] 已把 ${moved} 条连接串迁入 secrets/（配置文件不再保存口令）`
      );
    }
  } catch (err) {
    console.error("[datasources] secrets 迁移异常（已忽略，配置保持原样）:", err);
  }

  // 一次性迁移：把 config 里的 MCP headers 搬进 secrets/（幂等）。
  // 必须放在启动期而不是首次访问 MCP 时——否则用户只要不打开 MCP 面板，令牌就一直
  // 明文留在配置里（e2e 实测：迁移只在 getMcpManager 时才发生，等于没做）。
  try {
    const { migrateMcpSecretsSync } = await import("@/lib/mcpStore");
    const moved = migrateMcpSecretsSync();
    if (moved > 0) {
      console.log(
        `[mcp] 已把 ${moved} 个 MCP 服务的 headers 迁入 secrets/（config 不再保存令牌）`
      );
    }
  } catch (err) {
    console.error("[mcp] secrets 迁移异常（已忽略，配置保持原样）:", err);
  }

  try {
    // CLI 种子预装先于 bootstrap（§3.6）：幂等物理安装 seeded 应用到 plugins，
    // 使 bootstrap 的安装解析路径能载入全部首带应用。失败不阻断宿主启动。
    const { preinstallSeedApps } = await import("@/lib/apps/seedInstaller");
    await preinstallSeedApps();
  } catch (err) {
    console.error("[seeds] 种子预装异常（已忽略，宿主继续启动）:", err);
  }

  try {
    const { bootstrapApps } = await import("@/lib/apps/bootstrap");
    await bootstrapApps();
  } catch (err) {
    // 应用生态损坏不应让宿主起不来
    console.error("[apps] 启动引导异常（已忽略）:", err);
  }
}

import {
  createDatasourceManager,
  type DatasourceManager,
} from "@ginkgolab/datasources";
import {
  getDatasourcesConfigFile,
  getFileStorageDir,
  getSecretsDir,
} from "@/lib/storagePaths";

const globalForDatasources = globalThis as unknown as {
  __ginkgo_datasources__?: DatasourceManager;
};

/**
 * 应用级单例：挂载在 globalThis 防止 Next.js 开发环境热重载与路由分包产生多实例。
 *
 * **canonical 单例（批次 C，W2 Step 1）**：无条件写回 globalThis（此前仅开发态写，
 * 生产态应用包经 globalThis 复用时会拿不到 → 各自自建副本）。应用安装形态
 * （app-analytics install 等）优先复用本实例——同进程共享配置缓存/连接缓存/
 * secrets 接线，杜绝"设置改完应用侧读到旧值"与行为分裂。
 *
 * **过渡追踪项（M3，docs/package-structure-remediation-plan.md P3-⑥）**：
 * 目标形态为「宿主不注入、应用自持装配」，本文件是宿主与应用之间最后的
 * 运行时依赖通道。移除条件：外仓 app-analytics 发版内联装配后删除本文件；
 * 验收：`pnpm verify` + `pnpm cli:smoke`（隔离 HOME 启动能暴露对宿主
 * 单例的残留依赖）；移除时同步核查 `src/lib/datasourcesHttp.ts` 的转发。
 */
export const datasources =
  globalForDatasources.__ginkgo_datasources__ ??
  createDatasourceManager({
    configPath: getDatasourcesConfigFile(),
    filesDir: getFileStorageDir(),
    // 连接串与配置分离：secrets/（0600）保存口令，config/datasources.json 只留引用
    secretsDir: getSecretsDir(),
  });

globalForDatasources.__ginkgo_datasources__ = datasources;

/** 测试/诊断用访问器：返回 canonical 单例（与 globalThis 同一对象） */
export function getDatasources() {
  return datasources;
}

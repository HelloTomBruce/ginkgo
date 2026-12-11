import type { AppConfigFile } from "./registry";

/**
 * 种子应用的初始配置（**代码里的种子，不是运行期配置**）。
 *
 * 为什么不能 import `config/apps.json`：`config/` 被 gitignore（内含用户本地的
 * 数据源、MCP 密钥等），全新克隆里不存在——把它当模块 import 会让 `pnpm typecheck`
 * 在 CI 上直接失败（真实发生过：`Cannot find module '../../../config/apps.json'`）。
 *
 * 事实来源约定不变：
 *   - 运行期以 `<存储根>/config/apps.json` 为准（`appConfigServer.loadAppsConfig`）；
 *   - 该文件不存在（首次运行）时用本种子初始化；
 *   - 本种子同时提供客户端首屏的同步兜底（registry 单例构造）。
 *
 * 单一应用模型迁移 Phase 4：`builtin` 概念消亡，首带应用统一为 `seeded` 标记
 * ——随 CLI 分发种子 tarball，首启物理预装进 plugins（dev 源码通道在非生产
 * 环境按 workspace 包解析，见 workspaceAppsDev）。
 *
 * CLI 种子收敛（2026-12）：仅 `analytics` / `general` 保持 `seeded: true`
 * （随 CLI 打包 tarball 预装）；design / ppt / video 已发布 npm，标记
 * `seeded: false`——不进 CLI 种子清单，用户经应用中心按包名安装。
 * 注意：非种子条目**不能**以 enabled 形态混进 CLI 首启配置，否则 D1 自愈
 * 会在首启时把缺失包自动 `npm install` 回来，预装收敛即失效。
 */
export const DEFAULT_APPS_CONFIG: AppConfigFile = {
  apps: [
    {
      id: "analytics",
      name: "智能数据分析",
      package: "@ginkgolab/app-analytics",
      enabled: true,
      seeded: true,
    },
    {
      id: "general",
      name: "通用智能助手",
      package: "@ginkgolab/app-general",
      enabled: true,
      seeded: true,
    },
    {
      id: "design",
      name: "体验设计工坊",
      package: "@ginkgolab/app-design",
      enabled: true,
      seeded: false,
    },
    {
      id: "ppt",
      name: "演示工坊",
      package: "@ginkgolab/app-ppt",
      enabled: true,
      seeded: false,
    },
    {
      id: "video",
      name: "视频创作工坊",
      package: "@ginkgolab/app-video",
      enabled: true,
      seeded: false,
    },
  ],
};

/** 取一份可变副本：调用方（配置读改写）会就地修改，不能污染模块级种子 */
export function cloneDefaultAppsConfig(): AppConfigFile {
  return structuredClone(DEFAULT_APPS_CONFIG);
}

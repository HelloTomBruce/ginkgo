import {
  validateAppDefinition,
  type AppPackageDefinition,
  type EnvCheckItem,
  type EnvCheckReport,
} from "@ginkgolab/app-sdk";
import { DEFAULT_APPS_CONFIG } from "./defaultAppsConfig";

/**
 * 默认主应用 ID（用于向后兼容未指定 appId 的旧会话）：
 * general 是平台内置种子里的中性应用（零数据源/看板前提），作为回落锚点
 * 对所有会话语义安全——analytics 等领域应用不缺席假设不成立（可被卸载）。
 */
export const DEFAULT_APP_ID = "general";

export interface AppConfigEntry {
  id: string;
  name?: string;
  package?: string;
  enabled?: boolean;
  /**
   * 平台种子应用（单一应用模型迁移 Phase 4）：随 CLI 分发种子 tarball，
   * 首启物理预装进 plugins（跳过交互式权限握手，信任自有应用）。
   */
  seeded?: boolean;
  /**
   * 种子版本（首启幂等预装的新鲜度判定游标）。
   * @deprecated D2 状态/配置分离：运行态迁至 `data/apps-state.json`
   * （appStateStore.ts）。本字段仅为**迁移期兼容读取**保留（展示投影 / 窗口兜底），
   * 写路径一律走 `upsertAppState`，禁止写回 config。
   */
  seedVersion?: string;
  /** @deprecated legacy 字段（兼容读取一个版本）：`builtin: true` 等价 `seeded: true` */
  builtin?: boolean;
  /**
   * 安装时用户确认过的权限集合（审计留痕，不参与运行时判定）。
   * @deprecated D2 分离：同 seedVersion，运行态在 appStateStore，写路径禁写 config。
   */
  permissions?: string[];
  /**
   * 安装来源（W3-L1c 审计/展示）：registry 裸名安装 / tarball 本地包安装。
   * @deprecated D2 分离：同 seedVersion，运行态在 appStateStore，写路径禁写 config。
   */
  installSource?: "registry" | "tarball";
  /**
   * 安装期环境校验快照（审计留痕，不参与运行时判定）。
   * @deprecated D2 分离：同 seedVersion，运行态在 appStateStore，写路径禁写 config。
   */
  envCheckSnapshot?: {
    status: EnvCheckReport["status"];
    checkedAt: string;
    items: EnvCheckItem[];
  };
}

export interface AppConfigFile {
  apps: AppConfigEntry[];
}

/** 条目是否为平台种子应用（legacy `builtin: true` 兼容等价读取） */
export function isSeededEntry(entry: AppConfigEntry): boolean {
  return entry.seeded === true || entry.builtin === true;
}

/**
 * 注册表异常兜底（领域中立）：仅在 bootstrap 全部失败、注册表为空时撑住
 * getOrDefault / listApps 调用方（防 crash + 让界面能自我诊断）。
 *
 * **零应用领域语义**：不复制任何应用的名字/描述/图标/欢迎语——历史版本这里
 * 抄过 analytics 的文案，既违反「组合根零应用语义」，也必然与真实 manifest
 * 漂移（实测已漂移）。兜底只声明"注册表不可用"这一平台事实。
 *
 * **`client.welcomeMessage` 不得承载诊断信息**：欢迎语是界面文案，会经
 * `getOrDefault` 出现在会话首屏。历史版本把它写成"应用注册表暂不可用（启动
 * 引导失败）…"，而首屏客户端注册表几乎总是尚未就绪 → 用户看到的是运维诊断，
 * 且旧流程会把它当成首条 assistant 消息落盘。诊断归 `description`（应用中心）
 * 与启动日志；这里只放领域中立的问候占位。
 */
const NEUTRAL_FALLBACK_PACKAGE: AppPackageDefinition = {
  manifest: {
    id: DEFAULT_APP_ID,
    name: "应用注册表不可用",
    description: "启动引导未载入任何应用（详见服务端日志与 /api/apps 载入报告）",
    icon: "Box",
    version: "0.0.0",
  },
  client: {
    welcomeMessage: "👋 你好！我是本平台的智能助手，有什么可以帮你的？",
    presetQueries: [],
  },
  server: {},
};

export class AppRegistry {
  private apps: Map<string, AppPackageDefinition> = new Map();
  private enabledStates: Map<string, boolean> = new Map();
  private appOrder: string[] = [];

  constructor(config: AppConfigFile = DEFAULT_APPS_CONFIG) {
    this.initFromConfig(config);
  }

  /**
   * 基于配置**重置**注册表（幂等）。
   *
   * 仅供进程启动引导使用：会清空已注册应用、启用态与顺序后重放配置。
   * 运行期改启用态请走 `setEnabled`，不要调用本方法。
   *
   * **本模块零应用包导入**（RSC 双面约束）：registry 被客户端组件链与服务端
   * 路由共同 import——任何一侧的应用定义静态导入都会在另一侧的求值语境炸掉
   * （index 定义在 server 条件下触发模块级 createContext；install 定义把
   * pg/duckdb 拖进浏览器 bundle，Phase 4 双双实测）。应用定义的注册来源：
   *   - 服务端 bootstrap：dev 源码通道（install 合并定义，见
   *     workspaceAppsInstallDev）/ 生产安装解析（plugins 树）；
   *   - 客户端目录：workspaceAppsClientDev（dev index 定义）/ 服务端投影。
   * 本方法只登记顺序与启用态。
   */
  public initFromConfig(config: AppConfigFile): void {
    this.apps.clear();
    this.enabledStates.clear();
    this.appOrder = [];

    const entries = Array.isArray(config?.apps) ? config.apps : [];

    for (const entry of entries) {
      if (!entry.id) continue;
      this.appOrder.push(entry.id);
      this.enabledStates.set(entry.id, entry.enabled !== false);
    }
  }
  /**
   * 注册应用包（同时校验 requiredCapabilities 词汇表：
   * 未知能力仅告警不拦截——前向兼容第三方应用，防拼写漂移）
   */
  register(
    app: AppPackageDefinition,
    options?: { enabled?: boolean; index?: number }
  ): void {
    const id = app.manifest.id;
    this.apps.set(id, app);

    if (options?.enabled !== undefined) {
      this.enabledStates.set(id, options.enabled);
    } else if (!this.enabledStates.has(id)) {
      this.enabledStates.set(id, true);
    }

    if (!this.appOrder.includes(id)) {
      if (typeof options?.index === "number" && options.index >= 0) {
        this.appOrder.splice(options.index, 0, id);
      } else {
        this.appOrder.push(id);
      }
    }

    // runtime 档验证（规则唯一声明在 app-sdk validate.ts，D4 收敛）：
    // 结构问题在 defineApp 已抛出；此处只消费词汇告警（前向兼容第三方）
    const { warnings } = validateAppDefinition(app, "runtime");
    for (const warning of warnings) {
      console.warn(`[registry] ${warning}`);
    }
  }

  /**
   * 动态设置应用的启用状态
   */
  setEnabled(id: string, enabled: boolean): boolean {
    if (!this.apps.has(id)) return false;
    this.enabledStates.set(id, enabled);
    return true;
  }

  /**
   * 检查应用是否启用
   */
  isAppEnabled(id: string): boolean {
    return this.apps.has(id) && this.enabledStates.get(id) !== false;
  }

  /**
   * 获取已注册应用（**不论启用态**）。
   *
   * 只用于「这个 id 是否被注册」这类注册态判断；任何**执行**路径
   * （工具装配、动作分发、运行时服务解析）必须用 `getEnabled`，
   * 否则停用只是 UI 假象。
   */
  get(id: string): AppPackageDefinition | undefined {
    return this.apps.get(id);
  }

  /**
   * 获取已启用应用：未注册或已停用均返回 undefined（执行路径唯一入口）。
   */
  getEnabled(id: string): AppPackageDefinition | undefined {
    if (!this.isAppEnabled(id)) return undefined;
    return this.apps.get(id);
  }

  /**
   * 注销应用：同时清除注册项、启用态与顺序位。
   *
   * 卸载流程必须调用，否则「已卸载」的应用仍能通过 `has()` 通过守卫，
   * 继续被动作网关分发（参见 packageManager.uninstallPackage）。
   */
  unregister(id: string): boolean {
    const existed = this.apps.delete(id);
    this.enabledStates.delete(id);
    this.appOrder = this.appOrder.filter((item) => item !== id);
    return existed;
  }

  /**
   * 客户端目录投影注册（**浏览器侧专用**）。
   *
   * npm 安装的第三方应用只在服务端 bootstrap 注册——浏览器侧经 /api/apps 的
   * `clientProjection`（纯数据客户端契约）补注册，使切换器/工作台渲染链路可达。
   * 与服务端 register 的差异：投影定义无服务端运行时（server 为空对象），
   * 不可用于任何执行路径（工具装配 / 动作分发 / 产物刷新）。
   * 种子应用**不要**走本方法——dev 源码通道（workspaceAppsClientDev）或
   * 本地静态定义（含真实插槽组件）优先。
   */
  public registerProjection(
    app: AppPackageDefinition,
    options?: { enabled?: boolean }
  ): void {
    this.register(app, options);
  }

  /**
   * 获取指定应用，不存在或已禁用则兜底返回默认应用（DEFAULT_APP_ID = general，
   * 注册表为空时再退中性兜底包 NEUTRAL_FALLBACK_PACKAGE）
   */
  getOrDefault(id?: string | null): AppPackageDefinition {
    if (id && this.apps.has(id) && this.isAppEnabled(id)) {
      return this.apps.get(id)!;
    }
    return this.apps.get(DEFAULT_APP_ID) ?? NEUTRAL_FALLBACK_PACKAGE;
  }

  /**
   * 列出所有已注册且已启用的应用包（严格按配置顺序）
   */
  list(): AppPackageDefinition[] {
    const result: AppPackageDefinition[] = [];
    for (const id of this.appOrder) {
      const app = this.apps.get(id);
      if (app && this.enabledStates.get(id) !== false) {
        result.push(app);
      }
    }
    // 补齐可能在 appOrder 之外动态 register 的应用
    for (const [id, app] of this.apps.entries()) {
      if (!this.appOrder.includes(id) && this.enabledStates.get(id) !== false) {
        result.push(app);
      }
    }
    return result;
  }

  /**
   * 全部已注册 id（含已停用），顺序与 list() 一致。
   * 用于诊断/引导报告——`list()` 只返回启用项，无法表达「注册了但停用」。
   */
  getRegisteredIds(): string[] {
    return this.list().map((app) => app.manifest.id).concat(
      this.appOrder.filter(
        (id) => this.apps.has(id) && this.enabledStates.get(id) === false
      )
    );
  }

  /**
   * 检查某个应用是否已注册
   */
  has(id: string): boolean {
    return this.apps.has(id);
  }
}

/**
 * 全局应用注册表单例。
 *
 * 挂载 globalThis：Next.js 开发态热重载 / 路由分包会各自求值模块，模块级
 * `new AppRegistry()` 会产生多实例——instrumentation 启动引导只写入其中一个，
 * 其它路由（/api/apps/[appId]/action、catch-all 等）拿到空注册表，报
 * 「App not found: <id>」。与 datasources canonical 单例同款做法，无条件写回。
 */
const globalForAppRegistry = globalThis as unknown as {
  __ginkgo_app_registry__?: AppRegistry;
};
export const appRegistry =
  globalForAppRegistry.__ginkgo_app_registry__ ?? new AppRegistry();
globalForAppRegistry.__ginkgo_app_registry__ = appRegistry;

/**
 * 获取默认应用
 */
export function getDefaultApp(): AppPackageDefinition {
  return appRegistry.getOrDefault(DEFAULT_APP_ID);
}

/**
 * 按 ID 获取应用
 */
export function getApp(id: string): AppPackageDefinition | undefined {
  return appRegistry.get(id);
}

/**
 * 获取所有可用应用列表
 */
export function listApps(): AppPackageDefinition[] {
  return appRegistry.list();
}

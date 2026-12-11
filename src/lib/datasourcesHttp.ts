import {
  createDatasourceHttpHandlers,
  type DatasourceHttpHandlers,
} from "@ginkgolab/datasources/http";
import { datasources } from "@/lib/datasources";

/**
 * 数据源能力 HTTP 面挂载（宿主组合根唯一装配）：L2 工厂 + 数据源管理器单例。
 *
 * Phase 3 路由坍缩后，/api/datasources/* 与 /api/cross-source/* 的全部薄壳
 * 路由经本出口委托（业务校验与编排全部在 L2，宿主零内联实现）。
 *
 * 迁移期曾保留一份 `datasources-http-legacy.ts`（迁移前实现逐字快照 +
 * `GINKGO_DATASOURCES_HTTP_LEGACY` 开关）。**已删除**：该快照仅对"已发布过
 * 旧实现的生产环境"有回滚价值，而 Phase 3 尚未发布——双份业务逻辑本身就是
 * 更大的风险（411 行平行实现、只有 GET 被测试、守卫还要为它开白名单）。
 */
let cached: DatasourceHttpHandlers | null = null;

export function getDatasourcesHttp(): DatasourceHttpHandlers {
  if (!cached) {
    cached = createDatasourceHttpHandlers({ datasources });
  }
  return cached;
}


# @ginkgolab/app-kit

能力工具组合器（L2 **聚合位**）：把 sandbox / browser / web / diagram 四个能力包的
工具装配收敛成一次调用——会话作用域、沙箱目录、权限档、prompt 段与 toolPermissions
全部预接线。

```ts
import { composeCapabilityTools } from "@ginkgolab/app-kit";

// 应用 server 契约内
getTools: async (ctx) => {
  const kit = await composeCapabilityTools(ctx, {
    sandbox: "full",      // 跟随会话模式（plan 自动降 readonly）；"readonly" 强制
    browser: "core",      // 25 高频工具；"all" 全量；会话作用域自动隔离
    web: true,            // web_fetch（web_search 需 extras.webSearch）
    diagram: true,        // diagram_*（python3 导入增强探测自理）
  });
  return { ...kit.tools /*, 其余应用自有工具 */ };
},
buildSystemPrompt: (ctx) => `${领域提示词}\n${kit.promptSection}`,
toolPermissions: { ...kit.toolPermissions /*, 应用自有映射 */ },
```

## 边界与约定

- **唯一聚合位**：本包是全仓唯一允许 import 全部能力包的包（架构边界 K2 白名单
  单向：kit → 能力包合法；能力包之间、能力包 → kit 均禁止，见
  `src/lib/kernel-boundary.test.ts` 与 `eslint.config.mjs`）。应用包**直接消费本包**，
  不得自行拼装多能力包（装配漂移正是本包的存在理由）。
- **spec 契约在 L0**：`@ginkgolab/app-sdk` 的 `CapabilityToolsetSpec` / `ComposedToolset`；
  本包只做实现，可被替换而不动契约。
- **v1 不含 datasources**：数据类应用的深域装配（schema 摘要 / 跨源 / 语义层）
  继续应用自持（iteration-plan-v0.5.md §6）。
- **发布形态**：`@ginkgolab/browser` 包装层内联进本包产物（私有包、无发布管线；
  重依赖 `dsh-browser-view` 保持 external，由运行时闭包供给）。browser 转公开发布后
  移回 external + dependencies（见 tsup.config.ts 注释）。
- **diagram fail-soft**：资产缺失等装配异常仅失去 diagram_* 能力并 warn 留痕，
  不拖垮整个工具面（与 app-general 参考实现同一纪律）。

import type { AppClientContract } from "@ginkgolab/app-sdk";
import { analyticsLibrary } from "@ginkgolab/components";
import { AnalysisCanvas } from "./client/AnalysisCanvas";
import { SourcePicker } from "./client/SourcePicker";
import { resolveMethodologyPresets } from "./client/methodologyPresets";
import { MethodologyModal } from "./client/MethodologyModal";
import { ComponentCatalogModal } from "./client/ComponentCatalogModal";
import { CrossSourceSettings } from "./client/CrossSourceSettings";

// 客户端契约的纯数据部分收敛到服务端安全文件（单一事实来源）：
// clientContract 同时被本文件（workspace 完整形态）与 ./install.ts（npm 安装
// 形态）消费，防止双份声明漂移。
import { analyticsClientData } from "./clientContract";

export { analyticsManifest } from "./manifestMeta";

export const analyticsClient: AppClientContract = {
  ...analyticsClientData,
  // 声明该应用所需的外部插槽与其对应组件
  WorkspaceComponent: AnalysisCanvas,
  InputAccessoryComponent: SourcePicker,
  sidebarQuickActions: [
    {
      key: "methodology",
      label: "分析方法论",
      icon: "BookOpen",
      // 应用自治弹层：宿主统一管理 open 状态渲染（快捷动作组件插槽）
      Component: MethodologyModal,
    },
    {
      key: "components",
      label: "可视化组件",
      icon: "LayoutGrid",
      // 看板组件目录（本应用 DSL 组件集 + 演示样例）
      Component: ComponentCatalogModal,
    },
  ],
  // 显式声明本应用自治的看板组件库（包含 24 个数据分析图表/布局/指标组件）
  dashboardLibrary: analyticsLibrary,
  // 设置中心应用分区：跨源映射为本应用领域自有配置（平台级数据源/模型配置归宿主）
  settingsSections: [
    {
      key: "cross-source",
      label: "跨源映射",
      icon: "Link2",
      Component: CrossSourceSettings,
    },
  ],
  // 推荐列表 = 方法卡合并集（运行时解析插槽）
  resolvePresetQueries: resolveMethodologyPresets,
};

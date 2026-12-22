import type {
  AppClientContract,
  AppClientRuntimeExports,
} from "@ginkgolab/app-sdk";

function mergeSpecsByKey<T>(
  base: T[] | undefined,
  runtime: T[] | undefined,
  getKey: (item: T) => string
): T[] | undefined {
  if (!runtime || runtime.length === 0) return base;
  if (!base || base.length === 0) return runtime;

  const runtimeMap = new Map(runtime.map((item) => [getKey(item), item]));
  const merged = base.map((item) => {
    const key = getKey(item);
    const override = runtimeMap.get(key);
    if (!override) return item;
    runtimeMap.delete(key);
    return { ...item, ...override };
  });

  for (const extra of runtimeMap.values()) {
    merged.push(extra);
  }
  return merged;
}

type ExhaustiveRuntimeFields = {
  [K in keyof Required<AppClientRuntimeExports>]:
    | AppClientContract[K]
    | undefined;
};

/**
 * 将应用的纯数据/基础客户端契约与 `manifest.clientEntry` 动态加载的运行期导出合并。
 * 内置应用与未加载运行期模块时直接透传基础契约。
 */
export function mergeClientContractWithRuntime(
  base: AppClientContract,
  runtime?: AppClientRuntimeExports | null
): AppClientContract {
  if (!runtime) return base;

  const WorkspaceComponent = base.WorkspaceComponent ?? runtime.WorkspaceComponent;
  const InputAccessoryComponent =
    base.InputAccessoryComponent ?? runtime.InputAccessoryComponent;

  // 穷举校验：AppClientRuntimeExports 新增插槽时若此处漏合并，编译期直接报错
  const mergedRuntime: ExhaustiveRuntimeFields = {
    WorkspaceComponent,
    InputAccessoryComponent,
    uiSpecLibrary: base.uiSpecLibrary ?? runtime.uiSpecLibrary,
    MessageBlockExtension: base.MessageBlockExtension ?? runtime.MessageBlockExtension,
    resolvePresetQueries:
      base.resolvePresetQueries ?? runtime.resolvePresetQueries,
    sidebarTabs: mergeSpecsByKey(
      base.sidebarTabs,
      runtime.sidebarTabs,
      (tab) => tab.key
    ),
    sidebarQuickActions: mergeSpecsByKey(
      base.sidebarQuickActions,
      runtime.sidebarQuickActions,
      (action) => action.key
    ),
    settingsSections: mergeSpecsByKey(
      base.settingsSections,
      runtime.settingsSections,
      (section) => section.key
    ),
    toolRenderers: mergeSpecsByKey(
      base.toolRenderers,
      runtime.toolRenderers,
      (spec) => spec.toolName
    ),
    approvalRules: mergeSpecsByKey(
      base.approvalRules,
      runtime.approvalRules,
      (rule) => rule.toolName
    ),
  };

  return {
    ...base,
    ...mergedRuntime,
    hasWorkspace:
      base.hasWorkspace !== false &&
      Boolean(base.hasWorkspace || WorkspaceComponent),
    hasInputAccessory:
      base.hasInputAccessory !== false && Boolean(InputAccessoryComponent),
  };
}

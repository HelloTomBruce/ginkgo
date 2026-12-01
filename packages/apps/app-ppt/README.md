# @ginkgolab/app-ppt 演示工坊

把传统演示文稿应用（PowerPoint/Keynote）改造为 **agent 应用**，运行于 [Ginkgo 智能体应用平台](https://github.com/ginkgo-ai/ginkgo)：

- 人说意图，agent 规划**叙事大纲**（受众 → 叙事弧 → 章节幕），经确认后逐页设计；
- agent 的唯一写作面是结构化 **slide-spec**（页级 diff 修订，禁全档重写）；
- 确定性编译器产出**产物三件套**：`spec` + 可放映单文件 HTML（亮暗双主题、翻页、演讲者备注）+ 可在 PowerPoint / WPS 打开继续编辑的 **.pptx**（主交付物）；
- **动效**：切页动效 + 元素级入场动画（标题先出、要点逐条浮现、双栏飞入等），由编译器做标准 OOXML 注入（pptxgenjs 无动效 API），WPS / PowerPoint / Keynote 均认；
- `compile_deck` 是唯一的领域工具，其余文件操作消费平台沙箱原子工具（plan 只读 / execute 全量同源判定）。

## 安装（第三方应用形态）

本包**不走宿主内置注册**，以 npm 包分发、经平台应用中心或配置安装：

```bash
# 方式一：应用中心 UI（GINKGO_ALLOW_APP_INSTALL 开启后，应用市场安装）
# 方式二：config/apps.json 声明（package 指向本包，非 builtin）
{
  "apps": [
    { "id": "ppt", "name": "演示工坊", "package": "@ginkgolab/app-ppt", "enabled": true, "builtin": false }
  ]
}
```

安装器从 plugins 目录 `resolve(裸包名)` 加载根出口 `.`（服务端安全的 install 定义，工具装配随定义自带）。未声明 `permissions`（零工具过滤）；依赖的平台能力：`workspace_sandbox` / `filesystem` / `bash`（均为 `PLATFORM_PROVIDED_CAPABILITIES`，无需额外部件）。

工作台（三件套清单 + 多 deck 切换 + HTML 放映 + pptx 下载）经 manifest 的 `clientEntry` 机制由宿主加载**本应用自带的插件组件**渲染——npm 安装形态与内置形态同等工作台体验。第三方条目属于本地运行态：**不会进入 CLI seeds**（assemble-cli 拷贝时投影为仅内置条目）。

## 演示动效（切页 + 元素级入场）

动效由**确定性编译器**生成（pptxgenjs 无动效 API，编译器在产出后做标准 OOXML 注入——`<p:transition>` 切页 + `<p:timing>` 元素行为树），WPS / PowerPoint / Keynote 均认：

```jsonc
{
  "version": 1,
  "transition": "fade",          // 切页动效：fade（缺省）| push | wipe | none
  "pages": [
    { "layout": "bullets", "...": "…",
      // 元素级入场编排（可选；未声明时编译器自动套缺省序列——全要素按语义位顺序淡入）
      "animations": [
        { "target": "title",   "effect": "fade",   "trigger": "onClick" },
        { "target": "content", "effect": "wipeUp", "trigger": "afterPrevious", "delayMs": 150 }
      ]
    }
  ]
}
```

- `effect`：fade / wipeUp / wipeDown / wipeLeft / wipeRight / flyUp / flyDown / flyLeft / flyRight / appear
- `trigger`：afterPrevious（自动续播，缺省）/ withPrevious / onClick
- 网页版 HTML 同步呈现编排意图（激活页子元素交错入场）；`"animations": []` 显式关闭该页动效

## 出口

| 子路径 | 内容 | 运行环境 |
| --- | --- | --- |
| `.` | **npm 安装入口**（install 定义：manifest + 纯数据 client + server 全量，工具随定义自带） | 服务端 |
| `./install` | 同 `.`（显式别名） | 服务端 |
| `./definition` | 完整定义（含工作台插槽组件） | 客户端 |
| `./client` | 幻灯片预览工作台组件 | 客户端 |
| `./manifest` | 纯元数据 | 服务端安全 |
| `./server` | 工具装配 / 动作分发 / 交付物契约 | 服务端 |

> 与 analytics / design 的 rootless 惯例不同，本包**发布根出口 `.`**——第三方安装器从 plugins 目录 `resolve(裸包名)` 加载根入口（服务端安全定义）。详见 [docs/app-integration-guide.md](../../docs/app-integration-guide.md) §4.11 例外说明。

## 许可

MIT

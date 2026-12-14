import { defineConfig } from "vitepress";

/**
 * Ginkgo 文档站配置（GitHub Pages 项目页：https://hellotombruce.github.io/ginkgo/）
 * 约定式站点根为 docs/，构建产物输出至 docs/.vitepress/dist（由 deploy-pages.yml 发布）。
 */
export default defineConfig({
  title: "Ginkgo",
  lang: "zh-CN",
  // GitHub Pages 项目页必须以仓库名作为 base
  base: "/ginkgo/",
  cleanUrls: true,
  lastUpdated: true,

  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/ginkgo/logo.svg" }],
    // 品牌青玉（oklch 42% 0.072 172 ≈ #115a48），与产品契约同源——勿回填候选期墨紫
    ["meta", { name: "theme-color", content: "#115a48" }],
  ],

  locales: {
    root: {
      label: "简体中文",
      lang: "zh-CN",
      description:
        "Ginkgo 智能体应用平台：统一对话宿主 + 可插拔应用体系 + 平台级 Agent 运行底座",
      themeConfig: {
    nav: [
          { text: "指南", link: "/guide/getting-started" },
          { text: "架构", link: "/guide/architecture" },
          {
            text: "深度文档",
            items: [
              { text: "应用接入规范", link: "/app-integration-guide" },
              { text: "应用设计模式", link: "/app-design-patterns" },
              { text: "UiSpec 渲染规范", link: "/ui-spec-rendering-spec" },
              { text: "交互模式契约", link: "/interaction-mode-contract" },
              { text: "平台生态路线图", link: "/platform-ecosystem-roadmap" },
              { text: "架构整改方案", link: "/architecture-remediation-plan" },
              { text: "国际化方案", link: "/i18n-plan" },
              { text: "包发布手册", link: "/package-publishing" },
              { text: "主题 Token 规范", link: "/theme-tokens" },
              {
                text: "主题定调对照",
                link: "/design/theme-directions.html",
              },
              { text: "LLM Harness 多实例部署", link: "/llm-harness-multi-instance" },
            ],
          },
          {
            text: "仓库",
            link: "https://github.com/HelloTomBruce/ginkgo",
          },
        ],
    sidebar: [
          {
            text: "指南",
            items: [
              { text: "快速开始", link: "/guide/getting-started" },
              { text: "底座架构", link: "/guide/architecture" },
              { text: "五条底座原则", link: "/guide/principles" },
              { text: "环境变量", link: "/guide/environment-variables" },
              { text: "新应用接入质量准入清单", link: "/guide/quality-checklist" },
            ],
          },
          {
            text: "生态与集成",
            items: [
              { text: "应用接入规范", link: "/app-integration-guide" },
              { text: "应用设计模式", link: "/app-design-patterns" },
              { text: "UiSpec 渲染规范", link: "/ui-spec-rendering-spec" },
              { text: "交互模式契约", link: "/interaction-mode-contract" },
              { text: "平台生态路线图", link: "/platform-ecosystem-roadmap" },
              { text: "架构整改方案", link: "/architecture-remediation-plan" },
              { text: "国际化方案", link: "/i18n-plan" },
            ],
          },
          {
            text: "设计规范",
            items: [
              { text: "主题 Token 规范", link: "/theme-tokens" },
              { text: "三方向视觉对照", link: "/design/theme-directions.html" },
            ],
          },
          {
            text: "LLM Harness",
            items: [
              { text: "多实例部署", link: "/llm-harness-multi-instance" },
            ],
          },
        ],
      },
    },
    en: {
      label: "English",
      lang: "en-US",
      link: "/en/",
      description:
        "Ginkgo agent app platform: a unified chat host, pluggable apps, and a platform-grade agent runtime base.",
      themeConfig: {
        // en locale：不继承共享 search 的中文翻译，用 VitePress 默认英文占位
        search: { provider: "local" },
        nav: [
          { text: "Guide", link: "/en/guide/getting-started" },
          {
            text: "Deep Dives",
            items: [
              { text: "Integration Guide", link: "/en/app-integration-guide" },
              { text: "Theme Tokens", link: "/en/theme-tokens" },
              { text: "Internationalization", link: "/en/i18n-plan" },
            ],
          },
          {
            text: "Repo",
            link: "https://github.com/HelloTomBruce/ginkgo",
          },
        ],
        sidebar: [
          {
            text: "Guide",
            items: [
              { text: "Getting started", link: "/en/guide/getting-started" },
              { text: "Foundation architecture", link: "/en/guide/architecture" },
              { text: "Five foundation principles", link: "/en/guide/principles" },
              { text: "Environment variables", link: "/en/guide/environment-variables" },
              { text: "App quality checklist", link: "/en/guide/quality-checklist" },
            ],
          },
          {
            text: "Ecosystem & Integration",
            items: [
              { text: "Integration Guide", link: "/en/app-integration-guide" },
              { text: "App Design Patterns", link: "/en/app-design-patterns" },
              { text: "UiSpec Rendering Spec", link: "/en/ui-spec-rendering-spec" },
              { text: "Interaction Mode Contract", link: "/en/interaction-mode-contract" },
              { text: "Platform Ecosystem Roadmap", link: "/en/platform-ecosystem-roadmap" },
              { text: "Package Publishing", link: "/en/package-publishing" },
              { text: "Theme Token Spec", link: "/en/theme-tokens" },
              { text: "Internationalization", link: "/en/i18n-plan" },
              { text: "LLM Harness Multi-Instance", link: "/en/llm-harness-multi-instance" },
            ],
          },
        ],
        footer: {
          message: "Ginkgo agent app platform · Docs powered by VitePress",
          copyright: "Copyright © Ginkgo Contributors",
        },
      },
    },
  },

  themeConfig: {
    logo: "/logo.svg",
    siteTitle: "Ginkgo",



    socialLinks: [
      { icon: "github", link: "https://github.com/HelloTomBruce/ginkgo" },
    ],

    editLink: {
      pattern: "https://github.com/HelloTomBruce/ginkgo/edit/main/docs/:path",
      text: "在 GitHub 上编辑此页",
    },

    outline: { level: [2, 3], label: "本页目录" },
    // 站内全文搜索（VitePress local provider；深度文档 9+ 篇，纯侧栏检索不够用）
    search: {
      provider: "local",
      options: {
        translations: {
          button: { buttonText: "搜索文档", buttonAriaLabel: "搜索文档" },
          modal: {
            noResultsText: "未找到相关结果",
            resetButtonTitle: "清除查询条件",
            footer: { selectText: "选择", navigateText: "切换", closeText: "关闭" },
          },
        },
      },
    },
    docFooter: { prev: "上一页", next: "下一页" },
    lastUpdatedText: "最后更新",
    returnToTopLabel: "回到顶部",
    sidebarMenuLabel: "菜单",
    darkModeSwitchLabel: "主题切换",

    footer: {
      message: "Ginkgo 智能体应用平台 · 文档站由 VitePress 驱动",
      copyright: "Copyright © Ginkgo Contributors",
    },
  },
});

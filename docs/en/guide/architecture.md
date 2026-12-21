# Foundation Architecture

Ginkgo is an **agent-application platform** (not a single bespoke product). Layers and dependency direction are always one-way: **Shell → Apps → Capabilities → Contracts** (reverse and cross-layer imports are forbidden).

```text
┌────────────────────────────────────────────────────────────────┐
│ L4 Host shell src/ (Next.js 16 / React 19)                     │
│  Composition root (registry / runtimeServers / thin API routes)│
│  Shared UI framework: ChatDashboard · ChatSidebar · MessageList│
│  Zero app domain semantics — everything renders by declaration │
└──────────────┬─────────────────────────────────────────────────┘
               │ POST /api/analyze (Data Stream Protocol, wired per appId)
               ▼
┌────────────────────────────────────────────────────────────────┐
│ L3 App packages packages/apps/* (contract: ginkgo-app-sdk)     │
│  app-general: sandbox + browser automation tools /             │
│               ArtifactViewer multi-view workbench              │
│  app-analytics / app-design / app-ppt / app-video: migrated    │
│  to the ginkgo-apps repo (npm-install form / CLI seed preinstall)│
├────────────────────────────────────────────────────────────────┤
│ L2 Capability packages packages/ginkgo-*                       │
│  sandbox (atomic tools + permission scopes) · datasources      │
│  (direct connections + read-only gateway)                      │
│  browser (Playwright automation + scopes + session isolation)  │
│  components (dashboard library + rendering infra + UI          │
│  primitives) · chart-spec (spec contract)                      │
│  web (lightweight web capability) · harness-core (generic      │
│  agent base)                                                   │
│  models (zero-dep isomorphic model & provider contract +       │
│  metadata)                                                     │
│  diagram (diagram authoring) · app-kit (capability composer,   │
│  the single aggregation point)                                 │
├────────────────────────────────────────────────────────────────┤
│ L1 Orchestration ginkgo-llm (domain-neutral)                   │
│  streamText + model-chain resilience + StreamHub relay +       │
│  three-dimensional circuit breaking + context projection       │
│  governance + four seams (prompt/tools/deliverable/onTaskFinish)│
├────────────────────────────────────────────────────────────────┤
│ L0 Contracts ginkgo-app-sdk: single source of truth (types +   │
│ defineApp)                                                     │
└────────────────────────────────────────────────────────────────┘
               │ model output ```ginkgo code block
               ▼
        UiSpecRenderer streams progressively into interactive dashboards
```

## Package Structure

| Package | Facade | Responsibility |
| --- | --- | --- |
| `packages/ginkgo-app-sdk` | `defineApp` / `AppPackageDefinition` | **L0 contract layer**: manifest, client slots, server contract, artifact protocol, message-area extensions |
| `ginkgo-apps/apps/analytics` (migrated, see [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)) | `createAnalyticsServer` | Data Analyst app (deep app): three-mode prompts, schema summaries, method cards, cross-source mapping, data-source tools, fully self-owned dashboard artifact domain |
| [`ginkgo-apps/apps/design`](https://github.com/HelloTomBruce/ginkgo-apps) | `getDesignTools` | Design Studio app (migrated out of the platform repo): multi-viewport responsive visual boards (iframe), design-system token board, style compliance audits |
| `packages/apps/app-general` | `getGeneralTools` | General Assistant app: sandbox atomic tools (ginkgo-sandbox) + browser automation (ginkgo-browser), ArtifactViewer multi-view workbench (files / Git / terminal / browser tabs) |
| `ginkgo-apps/apps/ppt` (migrated, see [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)) | `pptAppPackage` | Presentation Studio app: presentation projects, layout, and export |
| `ginkgo-apps/apps/video` (migrated, see [ginkgo-apps](https://github.com/HelloTomBruce/ginkgo-apps)) | `videoAppPackage` | Video Studio app: HyperFrames projects, keyframe storyboards, and video rendering |
| `packages/ginkgo-sandbox` | `createSandboxTools` | Sandbox workspace capability package: four atomic tools (read/edit/write/bash) + explorer read-only enhancement preset, full/readonly permission scopes, run_command env whitelist |
| `packages/ginkgo-browser` | `createBrowserTools` / `buildBrowserPromptSection` | Browser automation capability package: dsh-browser-view (Playwright) → AI SDK Tool adapter, full/readonly permission scopes (allowlist pruning at wiring), core/all toolsets, session-scope isolation, prompt derived from the same source |
| `packages/ginkgo-models` | `isReasoningModel` / `resolveContextWindow` / `findPreset` | **L2 contracts & metadata**: zero-dependency isomorphic model package. Provider preset catalog, model parameter normalization, reasoning detection, dynamic models.dev catalog merge & cache, context-window specs |
| `packages/ginkgo-chart-spec` | `parseDashboardSpec` / `applyJsonPatch` | DashboardSpec 2.0 declarative state tree + RFC 6902 JSON Patch engine (zod-only) |
| `packages/ginkgo-harness-core` | `ContextEngine` / `createTerminationTool` / `MCPClientManager` | Generic agent harness: context trimming & compression, onion-model tool aspects, task lifecycle assertions, 3D budget runaway protection, MCP connection pool, FinOps ledger |
| `packages/ginkgo-datasources` | `createDatasourceManager` / `QueryGateway` | Structured data-source direct connections + QueryGateway safe gateway + read-only guard pipeline + Schema Card + Certified Queries semantic layer |
| `packages/ginkgo-components` | `analyticsLibrary` | Dashboard presentation component library (24 components) + rendering infra (UiSpecRenderer / DSL validator / FilterBus) + shared UI primitives |
| `packages/ginkgo-llm` | `createAnalyzeHandler` | **Domain-neutral** LLM orchestration: model-chain resilience, StreamHub relay, three-dimensional circuit breaking, context projection governance, four seams |
| `packages/ginkgo-web` | `createWebTools` | Lightweight web capability: web_fetch / web_search (self-built search backends via the adapter contract), literal SSRF guards |
| `packages/ginkgo-app-build` | `createRuntimeShimPlugin` / `serverInstallBuild` | App build toolchain (zero-dep): IIFE shims, tsup presets, bundledDeps assertion, `ginkgo create` template master |
| `packages/ginkgo-app-kit` | `composeCapabilityTools` | **L2 aggregation point**: sandbox/browser/web/diagram wired in one call (session scoping / permission levels / prompt sections / toolPermissions suggestions); apps must wire multi-capability sets through the kit |
| `packages/ginkgo-cli` | `ginkgo` (bin) | CLI launcher + standalone distribution: start/dev/create/capabilities/link/doctor, seed first-boot idempotent preinstall |

The host `src/` keeps only: composition-root assembly (registry / bootstrap / app installation and seed preinstall), the shared UI framework (session flow / message timeline / settings center / App Center), and thin API routes (`/api/analyze`, `/api/apps/[appId]/action`, `/api/apps/[appId]/[...path]`, `/api/datasources/*`, `/api/cross-source`, `sessions`, `workspace`, etc. are all package-forwarding; the former `/api/dashboards/*` and `/api/methodology` now live in analytics' `httpHandlers`).

**App loading and dependencies**: all five apps share the npm install form (root export `"."` → install definition; client slots via the `clientEntry` IIFE). In dev, the browser uses the index definition while bootstrap enriches the server with the install definition. The app's server contract carries all runtime logic (tools / actions / artifacts / health / lifecycle), and the host `runtimeServers.ts` only passes through the registry. Apps locate external packages/assets with `@ginkgolab/app-sdk/package-resolution`.

## Foundation Contract: Slots & Capabilities

Apps **declare** client slots (the host renders per declaration), **implement** server seams (the host calls them), and **consume** capability-package factories. Full contract in the [Integration Guide](/en/app-integration-guide); summary:

**Client slots** (`AppClientContract`): `welcomeMessage`, `presetQueries` + `resolvePresetQueries`, `WorkspaceComponent` / `InputAccessoryComponent`, `sidebarTabs` / `sidebarQuickActions`, `dashboardToolbar`, `dashboardLibrary` (UiSpec component library), `messageExtensions`, `workspaceView` / `workspaceMount`.

**Server seams** (`AppServerContract`): `buildSystemPrompt` / `getTools` / `dispatchAction` / `httpHandlers` / `healthCheck` / `checkEnvironment` / `listArtifacts` / `refreshArtifact` / `onSessionEnd`, plus the `deliverable` / `onTaskFinish` wrap-up contracts; `ctx.mode` (direct/plan/execute) flows through prompts and tool wiring — plan mode collapses the sandbox to the read-only scope automatically.

**Capability consumption**: sandbox tools (`@ginkgolab/sandbox`), browser automation (`@ginkgolab/browser`), lightweight web (`@ginkgolab/web`), the data-source gateway (datasources), dashboard rendering (components + chart-spec), diagram authoring (diagram), the capability tool composer (`@ginkgolab/app-kit`, the single aggregation point for multi-capability wiring), and base facilities like `zodTool` (harness-core). Capability packages never import apps or the host — they decouple via protocol-layer types.

## Rendering Pipeline

In-chat UI is driven by the model's ` ```ginkgo ` fenced DSL, in four stages:

```
Extract   extractUiSpec()          recognizes ```ginkgo only; takes the last block; strips it from prose; detects fence closure
Gate      Boolean(dashboardLibrary)  app declared no component library → the whole chain is off; the block renders as prose
Render    UiSpecRenderer       streaming throttle (~8fps) + ErrorBoundary(resetKey=content) self-heal
Library   app-owned createLibrary() instance (built-in declared via manifest / npm distribution exported via clientEntry)
```

The component library has **two faces**: a React face (browser rendering) and a Schema face (`component: () => null`, for prompt component-doc generation and AST validation), both sharing the same props definitions. The host only ferries the library and never interprets its contents (`unknown`), preserving zero app domain semantics.

The existing enhancement chain on the dashboard side (`DashboardSpecRenderer` scenario): parse & validate → FilterBus cross-component linking → RFC 6902 JSON Patch incremental updates.

Full spec in the [UiSpec Rendering Spec](/en/ui-spec-rendering-spec).

# Five Foundation Principles

The design constitution that governs all new code. Any PR violating one of the following should be rejected at review.

## 1. Contracts First

Every extension point is declared in app-sdk — the client declares UI capabilities (`dashboardToolbar` / `workspaceView` / `workspaceMount` / `messageExtensions` / `resolvePresetQueries` / quick-action `Component`), and the server declares runtime capabilities (`buildSystemPrompt` / `getTools` / `needsWorkspace` / `listArtifacts` / `refreshArtifact`).

New capabilities enter the contract first, then the implementation; bypassing the protocol layer with private wiring is forbidden.

## 2. One Composition Root

App registration happens only in bootstrap (the dev source channel / installed-package resolution) and the CLI seed preinstaller. `src/lib/apps/registry.ts` owns the single registry and `DEFAULT_APP_ID`, while `runtimeServers.ts` only passes through the registry (**zero appId branches**). The rest of the host is forbidden from comparing appIds, scattering defaults, or statically importing app packages (the only allowlist: the two dev source-channel files) — always import the registry's `DEFAULT_APP_ID` / `getOrDefault`.

## 3. Semantics as Declarations

The host's app-distinction logic must be **data** declared by the app (booleans / enums / substring patterns); prompt-regex matching and hardcoded copy are forbidden.

## 4. Thin API Shell

Next.js file routes only do "unwrap the package → delegate to the app/capability handler → map status codes"; business validation and orchestration belong to packages (e.g. `/api/apps/[appId]/[...path]` → the app's `httpHandlers`, `/api/apps/[appId]/action` → `dispatchAction`, `/api/datasources/*` → `@ginkgolab/datasources/http`).

## 5. One-Way Dependencies

Shell → Apps → Capabilities → Contracts; apps never import each other, and capability packages never import each other (decoupled via protocol-layer types).

::: warning Domain-Neutrality Red Line
`packages/ginkgo-llm` forbids any app domain semantics — prompt / tool / deliverable copy is injected exclusively by app packages through the four seams: `resolveAppPrompt` / `resolveAppTools` / `deliverable` / `onTaskFinish`.
:::

## Companion Constraints

### Theme Maintenance

- **The contract lives in the capability package**: the single source of truth for colors/motion is `packages/ginkgo-components/src/styles/theme.css` (pure CSS, zero Tailwind dependencies) + `tailwind.css` (the `@theme inline` adapter); the host `src/app/globals.css` only assembles and must not inline colors;
- **Color role split**: `brand` = jade (structural: primary buttons / selection / focus ring / chart primary series), `gold` = autumn gold (signature: logo / achievements / glows / thinking sheen — never primary buttons or body text), `info` only for pure informational hints;
- **Hardcoded palette classes are forbidden** (`bg-slate-50` etc.) — eslint `no-restricted-syntax` fails directly; always use semantic tokens;
- **Motion tiers**: `duration-quick|base|panel|brand` + `ease-out-quint|inout|spring`, no bare ms; glows use `glow-brand` / `shadow-glow-gold`, hardcoded `rgba()` forbidden;
- Dark mode follows the system `prefers-color-scheme` (both light and dark sets must be complete); components never write `dark:` classes;
- The full token list, motion table, and three extension methods are in the [Theme Token Spec](/en/theme-tokens); the three-direction visual comparison is in the [Theme Direction Comparison](/design/theme-directions.html) (Chinese).

### Zero Data-Source Hardcoding

- No data source (id / name / product name) is ever hardcoded; everything is user-configuration driven;
- Cross-source joins are driven by the `mappings` in `config/cross-source-map.json` — when "a mapping exists and both sides are active", cross-source tools, prompt rules, and the welcome-message claim switch on together via the single `resolveCrossSourcePairs()` judgment;
- Capability claims are app-autonomous: feature switches that depend on data sources are delivered by the server's `/api/datasources` `features`; the client never infers locally.

### App Package Boundaries

App packages must **never** pierce the host: tsconfig must not configure `@/*` pointing at the host `src/`; shared rendering/UI infrastructure comes from `@ginkgolab/components` or is owned inside the package.

- Server-side package/asset location must go through `@ginkgolab/app-sdk/package-resolution` (pure filesystem resolution). Do not write `createRequire(import.meta.url)` in app/capability server code — Next/Turbopack rewrites module anchors inside chunks, breaking resolution; an architecture guard enforces this.

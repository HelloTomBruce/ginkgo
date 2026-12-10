# UiSpec Component Rendering: Architecture and Design Specification

> Status: **Active** (platform mechanism v1)
> Scope: all apps that need to "render structured results into UI inside the conversation" (built-in and npm-distributed)
> This document is the **single source of truth** for this capability; other documents reference this one instead of restating the rules (to avoid rule drift).

---

## 1. What Problem This Mechanism Solves

Model output is text, yet an app's deliverables often need to be "seen" rather than "read" — dashboards, charts, layout previews.
The UiSpec mechanism lets the model write a constrained DSL block in its reply, and the platform renders it into **real React components**,
so users see the result directly and request changes right in the conversation.

It is not a generic Markdown enhancement but a **rendering capability declared by the app**: the app decides which components can be rendered,
and the platform only provides the rendering mechanism.

---

## 2. Architecture: The Four-Stage Pipeline

```
Model output: a ```ginkgo fenced DSL block
     │
① Extract  extractUiSpec()            Host: src/lib/extractUiSpec.ts
     │   Recognizes only ```ginkgo; takes the last block; strips it entirely from the prose; detects whether the fence is closed
     │
② Gate  supportsDashboard = Boolean(dashboardLibrary)
     │   App declares no component library → extraction skipped entirely; the code block renders as Markdown prose
     │
③ Render  <UiSpecRenderer library>   Foundation: @ginkgolab/components
     │   Streaming throttle / error-boundary self-healing / client tool injection
     │
④ Component library  app-owned createLibrary() instance
         Built-in apps ← manifest.client.dashboardLibrary
         npm-distributed ← dashboardLibrary exported from the clientEntry IIFE
```

### 2.1 Responsibility Boundaries

| Layer | Owner | Responsible for | Not responsible for |
| --- | --- | --- | --- |
| Extraction & gating | Host (L4) | Recognizing fences, splitting prose, evaluating the capability switch | Does not understand DSL content |
| Rendering engine | L2 `@ginkgolab/components` | Parsing, streaming, error isolation, tool channel | Knows no specific component |
| Component library | App package (L3) | Component defs, props schemas, rendering implementations | Not concerned with extraction & gating |
| Delivery channel | Host | Carries the component library over to the renderer | Does **not interpret** its content (`unknown`) |

**Red line**: host code must never contain app domain semantics (component names, business field names). The architecture guard test
`src/lib/architecture-guards.test.ts` blocks violations.

### 2.2 Extraction Rules (Host)

| Rule | Implementation detail |
| --- | --- |
| Fence recognition | `/```ginkgo[ \t]*\r?\n?([\s\S]*?)(?:```|$)/gi` — **explicit `ginkgo` only** |
| Other fences | `json` / `jsonc` / `sql` / bare fences → always rendered as plain code text, not extracted |
| Multiple blocks | Take the **last** ginkgo block (the newest/final deliverable version) and strip **all** ginkgo blocks from the prose |
| Truncation detection | Unclosed fence (`isClosed === false`) → the host renders "output truncated" plus a one-click continue button |
| Streaming | An unclosed fence is not treated as failure — a normal intermediate state during streaming |

### 2.3 Rendering Engine Interface

```ts
interface UiSpecRendererProps {
  content: string;                 // Extracted DSL (fence stripped)
  isStreaming?: boolean;
  // Structured action: prompt is the text to send, type is the action kind (no longer flattened into a string)
  onAction?: (action: { prompt: string; type?: string }) => void;
  toolProvider?: UiSpecToolMap;    // Client tools; defaults to UiSpecToolProviderContext
  library?: unknown;               // App component library; falls back to analyticsLibrary
}
```

**Action types and mode semantics**: the third argument of a component's `triggerAction(prompt, formName?, { type, params })` carries
`type` and the structured payload `params` up to the host. **The payload only travels with confirmation-type actions** (≤32KB, not persisted);
the `params` of ordinary actions never enters the request body, and the app must consume it as untrusted data (it may originate from model-generated DSL). Only `ginkgo.confirm-plan` (plan-confirmation card) and `ginkgo.approve-build`
(mode-elevation approval) — these two reserved types carry semantics: the host uses them to switch the session mode to Build and to start
this turn with confirmation semantics; every other `type` (including custom values the model passes to `ActionButton` via DSL) is treated as an ordinary message,
producing no side effects. The constants are defined in `@ginkgolab/app-sdk`'s `action.ts`.

Two internal performance and stability designs (worth reusing for new engines):

- **Streaming throttle**: `useStreamingThrottled(content, isStreaming, 120)` — during streaming, AST re-parsing is limited to ~8fps;
  the moment streaming ends, 100% of the content is applied synchronously. Complex reports with many charts will freeze the main thread without throttling.
- **Error self-healing**: `<ErrorBoundary resetKey={renderContent}>` — degradation triggered by half-finished syntax errors mid-stream
  automatically resets and retries once the complete token arrives, because resetKey changes.

---

## 3. The Dual-Face Construction of Component Libraries

UiSpec components are typically built as **two same-source entities**:

| Face | Entity | Characteristics | Consumers |
| --- | --- | --- | --- |
| **React face** | `defineComponent({ component: (props) => <JSX/> })` | Contains React, browser-only | Rendering |
| **Schema face** | `defineComponent({ component: () => null })` + the same zod props | No React, importable on the server | Prompt assembly, AST validation, DSL serialization |

```ts
// Shape of each definition in serverLibrary.ts
export const serverMetricCard = defineComponent({
  name: "MetricCard",
  description: "...",
  props: z.object({ /* same-source zod schema as the React face */ }),
  component: () => null,        // The server only needs the schema, not React
});
```

**Why the two faces are necessary**: the server cannot import React when assembling the System Prompt or validating DSL.
The Schema face auto-generates the component documentation inside the Prompt via `renderComponentKitDocumentation(serverLibrary)` —
**change a component's props and the Prompt documentation follows automatically**.

### 3.1 Current Adoption

| App | React face | Schema face | Prompt component docs |
| --- | --- | --- | --- |
| analytics | `analyticsLibrary` | `serverLibrary` | ✅ Auto-generated |
| ppt | `pptLibrary` | `pptServerLibrary` | ✅ Auto-generated |

### 3.2 How the Two Faces Truly Share One Source

Extract props into a **shared module with zero React dependencies** so that both faces reference the same definition. Two ways to organize:

**① Single-component primitives** — one props file

```
primitives/
├── slideThumbnailsProps.ts      single source of truth for props/description (imports zod only)
├── SlideThumbnails.tsx          React face: react-lang + shared props
└── slideThumbnailsServer.ts     Schema face: lang-core + shared props + component: () => null
```

**② Multi-component apps / component sets** — a `props/` directory grouped by domain

```
src/props/
├── layout.ts        Root / ReportLayout / FocusLayout / ComparisonLayout /
│                    MonitoringLayout / CohortRetentionLayout / MetricGrid
├── charts.ts        AnalyticsChart / SpecChart / ComboChart / FunnelChart / RadarChart / ContributionHeatmap
├── data.ts          DataTable / RankingList
├── metrics.ts       MetricCard / GaugeProgress
├── insight.ts       InsightBox / ActionPlanCard / ActivityTimeline
└── interaction.ts   AnalyticsFilterBar / ActionButton / ReactiveSimulator / PlanReviewCard
```

Each component exports `xxxProps` (a zod schema) and `xxxDescription` (a string). Thin shells on both sides:

```ts
// React face (component file)
export const DataTableDef = defineComponent({
  name: "DataTable",
  description: dataTableDescription,
  props: dataTableProps,          // ← same reference
  component: (…) => <DataTable … />,
});

// Schema face (serverLibrary.ts)
export const serverDataTable = defineComponent({
  name: "DataTable",
  description: dataTableDescription,
  props: dataTableProps,          // ← same reference
  component: () => null,
});
```

Apps assemble their own Schema library (the constructor is provided via the server export, so no direct dependency on `@openuidev/lang-core` is needed):

```ts
// app-ppt/src/server/pptServerLibrary.ts
export const pptServerLibrary = createServerLibrary({
  components: [serverRoot, serverSlideThumbnails],
  root: "Root",
});
```

The server export `@ginkgolab/components/server` provides `createServerLibrary` /
`serverRoot` / `serverSlideThumbnails` (isomorphic pure implementations, **no React**).

> The export does **not** provide `defineComponent`: currently all Schema components come from the components package, and apps only assemble them.
> If a custom Schema-face component is truly needed, import it from `@openuidev/lang-core` then — avoiding preset-but-unused APIs.

**Consistency is guarded by tests** — not by good intentions:

| Test | Assertions |
| --- | --- |
| `components/src/props/consistency.test.ts` | The two faces' component-name sets are equal; **the same component's props are the same object reference** (not an isomorphic copy); docs cover all components and signatures include all fields |
| `app-ppt/src/server/pptServerLibrary.test.ts` | The same four checks as above, applied to the ppt library |

> The `props === props` reference-equality assertion is the key — it is stronger than "fields are identical": it catches fake same-source setups where
> two definitions have identical content but are declared separately.

> **Props typing strategy**: use concrete types for structured required inputs (`z.object` / `z.record` / `z.array`),
> and `z.any()` for inner element structures. Reason: `z.any()` is treated as optional in zod; if required parameters are also typed
> as `z.any()`, every generated signature carries a `?`, and the model assumes all of them can be omitted.

---

## 4. Three Lines of Defense for Fault Tolerance

UiSpec's input is unreliable model output. **Lenient input, strict output** is a hard requirement, not an optional optimization.

| # | Defense | Approach | Location |
| --- | --- | --- | --- |
| 1 | **Lenient props** | Except for a few critical required fields, everything is `z.any().describe("...")` — so the parser never drops a component over a type mismatch | Each Def's `props` |
| 2 | **Coercion functions** | Inside the component, normalize `Record<string, unknown>` into strong types: tolerate JSON strings, missing fields, extra fields | Component function body |
| 3 | **Single-component isolation** | `ComponentSafeWrapper` wraps each Def's component; a single component's exception degrades in place to a warning card and never breaks the whole block | `internal/ComponentSafeWrapper` |

```tsx
// Canonical compliant example
props: z.object({
  steps: z.any().describe("有序步骤 [{title, detail?}]"),   // 1. Lenient intake
}),
component: ({ props }) => (
  <ComponentSafeWrapper name="YourComponent">              {/* 3. Isolation */}
    <YourComponent steps={coerceSteps(props?.steps)} />     {/* 2. Coercion */}
  </ComponentSafeWrapper>
)
```

### 4.1 Collection Parsing Rules

`parseArrayProp(value)` accepts only **arrays of objects**; non-object items are filtered out.

| Expected type | Correct approach |
| --- | --- |
| `Obj[]` | `parseArrayProp(raw)` |
| `Obj[][]` (nested arrays) | Parse it yourself: `raw.filter(Array.isArray).map(els => els.filter(isObject))` |

`SlideThumbnails`'s `slides` is exactly such a nested array — it once rendered blank because `parseArrayProp` was misused.

---

## 5. Design Specification

### 5.1 Layer Ownership (Mandatory)

| Rule | Rationale |
| --- | --- |
| The rendering engine stays in L2; **component libraries must belong to apps** | The platform provides the mechanism; apps provide the content |
| Generic primitives go into `primitives/` and are **never registered into any app's component library** | Directory semantics are the declaration; the first primitive is `SlideThumbnails` |
| Primitives carry **zero domain semantics**: no app schema concepts at all | Otherwise they cannot be reused across apps |
| A primitive's design tokens (type scale / palette) are **injected via props** | Each app's design-language differences stay on the app side |
| Primitives **must have fallbacks** | When app injection is incomplete they must not produce invalid styles (`SlideThumbnails`'s `FALLBACK_PALETTE`) |
| The host only shuttles component libraries, typed as `unknown` | Keeps zero app domain semantics |
| **Same-source rendering takes precedence over component reuse**: an app may provide its own **same-named, same-signature** implementation (the props definition is still the single L2 copy) | When "preview matches the deliverable" is a hard requirement (ppt's layout preview and compiled output share the isomorphic kernel `compose/renderHtml.ts`, pinned byte-for-byte by golden tests); L2 primitives remain for lightweight scenarios with no output-alignment requirement |

### 5.2 Component Definitions (Mandatory)

| Rule | Explanation |
| --- | --- |
| A component library must register `Root` | The parser treats `Root` as the root node |
| Every Def must have a `description` | It feeds the DSL syntax hints; the model picks components based on it |
| **`props` declaration order = DSL positional argument order** | The model passes arguments by position; wrong order misassigns fields |
| Required fields must be non-optional | `z.any()` is required by default; only `z.any().optional()` is optional |
| Complex props use `z.any()` + runtime coercion | See §4 |

### 5.3 DSL Syntax Constraints (Forbidden; each has a recorded pitfall)

| Constraint | Consequence of violation | Correct form |
| --- | --- | --- |
| Fence language must be `ginkgo` | Rendered as plain code text — the top cause of "written correctly but not displayed" | ` ```ginkgo ` |
| **Object literals must not be call arguments** | **Silently parsed into empty props, with no error** | `Comp(a1, a2, a3)` |
| Exactly one ginkgo block per reply | The renderer takes only the last one; earlier blocks are discarded | Merge or batch |
| Object literals **as array items** are allowed | — | `[{ "title": "x" }]` ✅ |

```
✅ root = Root([Comp(canvas, typeScale, palette, slides, titles, scale)])
❌ root = Root([Comp({ canvas: {...}, typeScale: {...} })])   ← empty props, no error
```

> Constraint 2 is the most dangerous trap of this mechanism: the failure is **silent** (the block shows "ready" but contains nothing).
> When onboarding a new app, you must include positive and negative examples in the Prompt and lock them in with tests.

### 5.4 Validation

`UiSpecDslValidator` is a factory-style validator, not bound to any specific component set:

```ts
const validator = createUiSpecDslValidator(yourLibrary);
validator.validate(content);   // Pre-checks whether a ```ginkgo block conforms to the AST schema
```

When no `ginkgo` fence matches, it returns `ok: true` directly (ordinary content is never blocked).

---

## 6. Distribution-Form Differences

| Form | Where the component library is declared | Additional requirements |
| --- | --- | --- |
| **Built-in** (registered in the registry) | `manifest.client.dashboardLibrary = yourLibrary` | None |
| **npm-distributed** | Not available (see below) | Two mandatory steps, see §6.1 |

`dashboardLibrary` is a **runtime object containing functions**; `buildClientProjection` drops it
when projecting `GET /api/apps` — npm-distributed apps **must** ship it via the client bundle.

### 6.1 The Two Mandatory Steps for npm-Distributed Apps

**① Export the component library through the IIFE** (same channel as `WorkspaceComponent`)

```ts
// src/clientRuntime.ts
export { YourWorkspace as WorkspaceComponent } from "./client/YourWorkspace";
export { yourLibrary as dashboardLibrary } from "./client/yourLibrary";
```

**② Shim the UI runtime at build time**

```ts
// tsup.config.ts (the esbuildPlugins of the IIFE config)
build.onResolve({ filter: /^@openuidev\/react-lang$/ }, () => ({
  path: path.join(shims, "reactLang.ts"),
}));
```

```ts
// src/shims/reactLang.ts
const rt = (globalThis as any).__GINKGO_RUNTIME__;
export const createLibrary = rt.createLibrary;
export const defineComponent = rt.defineComponent;
```

Two reasons; neither is optional:

1. **Size**: without the shim, the entire UI runtime gets bundled into the plugin (measured: 2.2MB → 852KB);
2. **Same source**: if the parser and renderer come from two separate implementations, schema-validation behavior drifts — such issues are extremely hard to debug.

The same shim for `react` / `react/jsx-runtime` is an existing requirement (otherwise hooks throw Invalid hook call).

---

## 7. Checklist for Adding a New Rendering Component

- [ ] Is the component **app domain content** (goes into the app's component library) or a **generic primitive** (goes into `primitives/`)?
- [ ] The component Def is registered into the component library, and the library contains `Root`
- [ ] The `description` clearly states "when to use this component"
- [ ] The `props` declaration order is confirmed (it is the DSL positional argument order)
- [ ] Required vs optional is distinguished correctly (`z.any()` vs `z.any().optional()`)
- [ ] The component body is wrapped in `ComponentSafeWrapper`
- [ ] Complex props have coercion functions; nested arrays do not misuse `parseArrayProp`
- [ ] The component library is declared: built-in via `client.dashboardLibrary`, npm-distributed via the `clientRuntime` export
- [ ] (npm distribution) the `@openuidev/react-lang` shim is configured
- [ ] The Prompt includes positive and negative DSL examples, especially "object literals must not be call arguments"
- [ ] Tests cover: the DSL parses + the production rendering path (`<Renderer library>`) produces content
- [ ] Block title: `dashboardToolbar.title` is set (otherwise "Dynamic Dashboard" is displayed)

---

## 8. Known Limitations and To-Dos

| Item | Impact | Recommendation |
| --- | --- | --- |
| Object-literal arguments **fail silently** | Extremely costly to debug | File an issue upstream on `@openuidev/lang-core`: parse failures should land in `meta.errors` |
| `primitives/` holds only one primitive | Missing a step-by-step process for "how to add a new primitive" | Add it when the second primitive appears; avoid speculating on the spec |
| No DSL version number | When component props change breaking, historical messages may render incorrectly | Prefer "adding fields" over "modifying fields" when changing |

---

## 9. Related Documents

| Document | Content |
| --- | --- |
| [app-integration-guide.md](/en/app-integration-guide) | The full picture of app integration (contract tables, server seams, checklists) |
| [theme-tokens.md](/en/theme-tokens) | Color/motion tokens (how components pick colors) |
| `packages/ginkgo-components/README.md` | Engine implementation details, shared UI primitives, `primitives/` constraints |
| `packages/ginkgo-app-sdk/README.md` | `dashboardLibrary` / `clientEntry` contract definitions |
| `packages/apps/app-ppt/README.md` | The first complete consumption case (layout preview) |

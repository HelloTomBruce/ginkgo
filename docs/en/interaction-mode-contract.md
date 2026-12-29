# Interaction mode design (light version): two modes + one origin marker

> Purpose: defines the platform-level contract for Plan / Build — **the user has exactly two modes, the app reads exactly one extra boolean, and the host has exactly two rules**.
> Upstream docs: [App Integration Guide](/en/app-integration-guide.md), [UI-Spec Rendering Spec](/en/ui-spec-rendering-spec.md);
> Single source of truth for protocol types: `packages/ginkgo-app-sdk/src/types.ts`.
> Status: **Design finalized (light version v2) + P0/P1/P2 landed**, 2026-12. P0 implements "stop flattening actions / unified confirmation channel /
> single write point / reconnect freeze"; P1 implements "protocol collapses to plan|build + confirm / remove execute / ChatInput props consolidated";
> P2 implements "tool `mutating` capability declaration and guard / sandbox permission mapping consolidation / structured `actionPayload` /
> `PLAN_MODE_DELIVERABLE_VIOLATION` telemetry". Supersedes the same-day heavier draft (see §10 for rejected alternatives).

---

## 0. Summary

```text
User: two modes              Plan  propose a plan first, I confirm   /   Build  just do it
App: two values + one marker  ctx.mode = plan | build   +   ctx.confirm = whether this turn was "just confirmed"
Host: two rules               flip the switch → change the mode   /   click confirm → switch to Build and this turn carries confirm=true
```

The contract adds exactly three things:

1. Requests/context gain `confirm?: boolean`;
2. Renderer actions pass through `type` (the whitelist keeps two values); the host uses it to recognize "this is a confirm action";
3. Tools may optionally declare `mutating?: boolean` (the sole basis for the mode → capability boundary).

**No** policy objects, mapping tables, effect merging, priority arbitration, clamping, or server-side mode-change events. `execute` is removed from the protocol vocabulary.

Net effect: the design doc cut in half, open review decisions down from 6 to 2, app manifests **zero changes**, `clientProjection` **zero changes**.

---

## 1. Mental model (reviewers only need this section)

### 1.1 Three perspectives, one sentence each

| Perspective | Everything you need to understand |
|---|---|
| **User** | Two modes on the bottom switch: Plan (propose first) / Build (execute directly). After confirming a plan it automatically lands on Build. |
| **App author** | Two values for `ctx.mode` plus one boolean `ctx.confirm`; branch in your own prompt. No policy to declare. |
| **Host** | The switch changes the mode; a confirm action = switch to Build + send a turn carrying `confirm`. **Two rules, one write point.** |

### 1.2 All app-side semantics: a three-row table

| `ctx.mode` | `ctx.confirm` | Behavior |
|---|---|---|
| `plan` | — | Read-only exploration; produces a confirmation card (no final deliverable) |
| `build` | `false` | Deliver directly |
| `build` | `true` | Deliver an already-confirmed plan: no re-planning, no follow-up questions, execute with the clarification defaults |

The three rows are mutually exclusive and exhaustive — no fourth combination to understand. Every difference across today's four apps falls within these three rows.

### 1.3 If you only remember three sentences

1. **`confirm` is not a mode — it is "why this turn was initiated".**
2. **A confirm action has exactly one consequence**: the mode goes to Build and this turn carries `confirm=true`.
3. **Mode and permissions are two different things**: `plan` is the only read-only mode; `build` has full capabilities whether or not `confirm` is set.

---

## 2. Why `execute` gets cut

### 2.1 It was never a mode

`execute` originates in exactly two places: clicking plan confirmation (`useChatSessionController.ts:518-521`) and approving an escalation (`:529-540`). Users cannot select it, and sessions do not persist it. Its real meaning is "**this turn was initiated by the user clicking confirm**" — an origin attribute, not a state.

### 2.2 Treating it as a mode value forces a fake problem

As long as `execute` is a mode value, the host must answer "does the Build mode map to `direct` or `execute`". The heavier draft chose `execute` (so analytics could consume method cards), but this directly conflicts with `execute`'s prompt premise:

> The first sentence of analytics's execute prompt is "The conversation history contains an analysis plan (PlanReviewCard) the user has now confirmed"
> (`prompt.ts:474`; the same applies to ppt's landing-flow section at `prompt.ts:307`)

When the user actively switches to Build with a new question, there is no confirmed plan in the history. Sending `execute` then = **fabricating a premise** for the model. That forces `turnModeOf` so apps can pick their own mapping, clamping to handle invalid combinations, and priority merging — **the root cause of this entire complexity chain is treating a boolean as an enum**.

### 2.3 Once restored to a boolean, the whole complexity chain disappears

| Heavier-draft construct | Light-version counterpart |
|---|---|
| `TurnMode` (3 values) | `confirm` (boolean) |
| `AppModePolicy.turnModeOf` (mapping table) | Gone — `build` is just `build` |
| `AppModePolicy.switchable/labels` | Gone (no app needs it) |
| `ActionModeEffect` + priority merging + clamping | One built-in rule: confirm → build + confirm |
| `modeHint` (server-side mode change) + arbitration | Not built (speculative need) |
| `ToolCapability{mutating,effects,source}` + three-phase policy | A single field: `mutating?: boolean` |

---

## 3. Current state and defects (condensed)

### 3.1 Existing implementation

- Mode: `session.planMode`, persisted by `useSessionManager` (`useSessionManager.ts:540-563`);
- Request mapping: `planMode=true → mode:"plan"`, otherwise no `mode` field (`useChatSessionController.ts:394-401`); the handler normalizes the default to `direct` (`handler.ts:1010-1012`);
- App side: the 4 apps each branch in their own prompt; analytics's `execute` branch injects method cards (`pendingPlan`) and the "carry out the confirmed plan" constraints.

### 3.2 Defect 1: in-card confirmation does not migrate the mode (reproduced)

The confirm button in `PlanReviewCard` goes through `triggerAction(prompt)` → `UiSpecRenderer.tsx:114-128`, which **flattens the `ActionEvent` into a string and drops `type`** → `onAction` in `MessageList.tsx:678-683` receives only the message text → the host cannot recognize "this is a confirm action"; the mode does not move and the request is still `mode:"plan"`.

The text fallback button works fine, though, because it goes through the bypass parameter `{planConfirm:true}` (`MessageList.tsx:571-587`). **One semantic, two implementation paths — one works, one does not** — a structural problem of the bypass-parameter mechanism.

### 3.3 Defect 2: mode restrictions guessed from names

The read-only guard matches tool-name prefixes (`handler.ts:106-130`): `write_*/edit_*/delete_*/drop_*/init_*/bash/run_command`. Any tool whose name misses the list bypasses the guard. Three apps re-derive the permission level on their own (`general`, `ppt`, `design`); analytics declares nothing (its data tools are read-only to begin with).

### 3.4 Defect 3: mode/deliverable inconsistency goes unchecked

analytics's dashboard is model output in ```ginkgo DSL, not a tool call, so the tool layer cannot intercept "dashboard produced during plan". Today there is no observable signal at all.

---

## 4. Contract

### 4.1 Client: keep only the mode

```ts
// packages/ginkgo-app-sdk/src/types.ts — unchanged
export type InteractionMode = "plan" | "build";
```

- `AppClientContract.defaultInteractionMode` stays unchanged (default `"plan"`); **no `AppModePolicy` is introduced**;
- `buildClientProjection` needs no new field (`clientProjection.ts:48-49` already projects it);
- App manifests: **zero changes**.

### 4.2 Request: two `mode` values + `confirm`

```ts
export interface AnalyzeRequestBody {
  /** "plan" | "build"; legacy "direct"/"execute" values are normalized at the transport layer and removed after one version */
  mode?: "plan" | "build" | "direct" | "execute";
  /** This turn was initiated by a user confirm action (not persisted; valid for this turn only) */
  confirm?: boolean;
}
```

Normalization is a **pure function, in a single place**:

| Request value | Normalized result |
|---|---|
| `"plan"` | `{ mode:"plan",  confirm:false }` |
| `"build"` / `"direct"` / absent | `{ mode:"build", confirm: body.confirm === true }` |
| `"execute"` (legacy clients) | `{ mode:"build", confirm:true }` |
| `confirm:true` with `mode:"plan"` | `{ mode:"build", confirm:true }` (confirm implies build; log a warn) |

Security note: `confirm` **grants no permissions** — `build` is already full; `confirm` only affects prompt semantics. Forging `confirm` at most makes an app inject an extra "carry out the confirmed plan" passage; it does not widen the capability surface.

### 4.3 Server context

```ts
export interface AppServerContext {
  /** "plan" | "build" ("direct"/"execute" removed) */
  mode?: "plan" | "build";
  /** This turn was initiated by a confirm action; valid for this turn only */
  confirm?: boolean;
  // ...everything else unchanged
}
```

Apps receive it exactly as before (`resolveAppPrompt` / `resolveAppTools` already pass the structure through, `analyze/route.ts:115-149`); it is just one more field.

### 4.4 Actions: pass through the upstream `type`, recognize only two values

The upstream `ActionEvent` from `@openuidev/lang-core` is already structured (`{ type, params, humanFriendlyMessage, formState?, formName? }`), and the third argument of `useTriggerAction()` can carry `{ type }` (`ActionButton.tsx:32` is an existing precedent). The platform only needs to **stop flattening**:

```ts
// app-sdk
export interface RendererAction {
  /** Text sent as the user message (equivalent to the old actionPrompt; a bare string remains compatible) */
  prompt: string;
  /** Action type; only the two values below are interpreted by the platform — all others pass through untouched with no side effects */
  type?: string;
}

export const CONFIRM_ACTION_TYPES = ["ginkgo.confirm-plan", "ginkgo.approve-build"] as const;
export function normalizeRendererAction(input: string | object): RendererAction;
```

Rules:

- `type` hits `CONFIRM_ACTION_TYPES` → the host performs "switch to Build + confirm";
- Any other `type` (including custom types the model passes to `ActionButton` via DSL) → **treated as a plain message, no side effects**;
- No `ginkgo.*` prefix wildcarding; `params` takes no part in mode decisions, and is **uploaded only with confirm-type actions** as
  `actionPayload` (params of plain actions are not uploaded, shrinking the untrusted-payload surface).

> Why not give actions `modeAfter`/`turnMode`: there is only one consequence to express (confirm → build), so it is built in; the moment actions can carry their own transitions, you are back to "policy merging" complexity.

### 4.5 `planConfirm` fallback: semantics built in

`AppMessageExtensions.planConfirm` keeps its **structure unchanged** (`patterns/label/actionPrompt`); on click the host constructs `{ type:"ginkgo.confirm-plan", prompt: actionPrompt }`. Therefore:

- The existing four apps' manifests: **zero changes**;
- "Model missed the DSL" (text fallback) and "card rendered normally" (component action) produce the same `RendererAction`; divergence becomes impossible.

### 4.6 Tools: one `mutating` (P2, landed)

```ts
// Optional annotation on tool definitions (an extra field on CoreTool, read structurally)
interface ModeScopedTool { capability?: { mutating: boolean } }
```

Guard logic (`packages/ginkgo-llm/src/handler.ts`):

```text
plan mode:
  mutating === true  → block, prompt to call request_build_permission
  mutating === false → allow (declaration takes precedence over tool name)
  mutating missing   → fall back to name heuristics + TOOL_MUTATING_UNDECLARED telemetry
```

- The flag hangs on CoreTool as the structured field `mutating`, injected into the interceptor context (`ToolExecutionContext.metadata`) via `composeToolInterceptors`' `getContext`; harness-core needs no type changes;
- Declarers: the six sandbox tools (read-only false / writes and commands true), datasource `toAiTools` (default false, writable sources explicitly true), and the MCP adapter (`readOnlyHint:true` → false; `readOnlyHint:false` or `destructiveHint:true` → true; only when both are absent does it stay undeclared);
- The capability type `ToolModeCapability` lives in `@ginkgolab/harness-core` (shared by sandbox/orchestration); the protocol package no longer re-declares it;
- The permission-level mapping is consolidated into `permissionForMode(ctx.mode)` (the `@ginkgolab/sandbox/permission` subpath; no Node side effects, safe to reference from prompts);
- No `effects` breakdown and no fail-closed phasing. **There is exactly one semantic boundary: can it write.**

### 4.7 Sandbox: one derived function

```ts
// @ginkgo-sandbox
export const permissionForMode = (mode?: "plan" | "build") =>
  mode === "plan" ? "readonly" : "full";
```

The three duplicated derivations in general / ppt / design are replaced by calls to it; `createSandboxTools({ permission })` stays unchanged (`tools.ts:445-475`).

### 4.8 Source C: session-state arbitration (elevate-only, landed)

The third mode-source reserved by F6.7 (`tasks/phase0/T3.1`: "the session-state source is reserved for the session contract RFC") is now honored. It applies to **chat turns only** (source A); UI direct calls (source B) keep the single-point normalization of §4.2 unchanged.

```ts
// ginkgo-llm AnalyzeHandlerOptions (optional injection; absent = bit-identical behavior)
resolveAuthoritativeTurn?: (input: { sessionId: string; request: NormalizedTurn }) =>
  Promise<NormalizedTurn | undefined>;
```

The arbitration direction is consolidated at a single point in the llm layer (`mergeAuthoritativeTurn`):

| Request (normalized) | Session-authoritative mode | Effective mode |
|---|---|---|
| plan (no confirm) | build | **build** — elevate; the incident shape (a legacy chain losing confirm semantics is caught by the persisted session mode) |
| build | plan | build — downgrades are never honored: downgrading belongs to §5.1 `applyMode`; a server-side downgrade would break a legitimate build turn under the planMode PUT latency race |
| confirm turn (confirm=true) | — | Request-normalized value (confirm implies build; semantically independent, arbitration does not apply) |
| No session record / planMode field absent / read failure | — | Request-normalized value (no opinion; arbitration is an enhancement, not a prerequisite) |

- Host implementation (`src/lib/chat/analyzeRuntime.ts`): reads `sessionStore.planMode` (field absent = true, matching the `useSessionManager` client default "missing field means plan"); mode drift emits a `[mode-drift]` structured audit (same console-JSON style as `[plan-deny]`, greppable); downgrade-direction drift is also logged (the llm layer clamps it away) for multi-tab drift diagnosis.
- The llm layer stays domain-neutral: the hook signature only sees a neutral "authoritative mode"; interpreting the session mode field (e.g. `planMode`) belongs to the host. Known boundary = multi-tab downgrade drift is not handled (D5 single-user local; revisit together with the elevation-credential scheme when going multi-tenant).
- Known asymmetry (intentional, on record): the mode-switch PUT (`applyMode`) races the next request — a turn sent immediately after switching back to plan may be elevated to build because the in-flight PUT has not landed yet (fail-open for one turn, self-healing afterwards); this is the flip side of "downgrades are never honored" protecting legitimate build turns. Tighten together with the elevation-credential scheme when going multi-tenant.
- Client / app manifests / storage protocol: zero changes (the existing `planMode` persistence is reused as-is).

---

## 5. Host: two rules, one write point

### 5.1 Rules

```ts
// The single state write point
const applyMode = (next: InteractionMode) => {
  if (next === currentMode) return;      // idempotent
  setPlanMode(next === "plan");          // persists + updates the UI
};

// The single request-body builder
const turnBody = (opts?: { confirm?: boolean }) =>
  opts?.confirm
    ? { mode: "build" as const, confirm: true }        // confirm implies build; planMode is not read
    : { mode: planMode ? ("plan" as const) : ("build" as const) };

// The two entry points
onToggle(mode)            → applyMode(mode) + the user's next-turn append uses turnBody()
onRendererAction(input)   → const a = normalizeRendererAction(input);
                            if (CONFIRM_ACTION_TYPES.includes(a.type)) applyMode("build");
                            append(a.prompt, { body: turnBody({ confirm: isConfirm }) });
```

Escalation approval (`ToolInvocationCard.tsx:121-140`) produces `ginkgo.approve-build` itself — no separate write point anymore.

### 5.2 Two hidden problems fixed along the way

1. **Reconnect drift**: the reconnect probe currently uses the live `nextModeBody()` (`useChatSessionController.ts:452`), so a mode switch in flight makes the reconnect request body mismatch the running task. Fix: freeze `streamTurnRef` when the turn starts; reconnect and `onTaskFinish` always read the frozen value.
2. **Bypass parameter removal**: `nextModeBody({planConfirm:true})` and the separate `setPlanMode(false)` in `handleApproveEscalation` are deleted together; all confirmations go through the same route.

### 5.3 Props consolidation

`ChatInput` currently uses 4 props to express 1 piece of state (`ChatInput.tsx:20-28`): `mode`/`planMode`/`onModeChange`/`onPlanModeChange`. Consolidate to `mode` + `onModeChange`, with `ChatDashboard` updated in step (`ChatDashboard.tsx:469-484`). `planMode` survives one version, marked `@deprecated`.

---

## 6. App-side changes

### 6.1 Each app changes one condition line

| App | Today | Change to | Manifest |
|---|---|---|---|
| analytics | `mode === "execute"` | `mode === "build" && ctx.confirm` | unchanged |
| ppt | `mode === "execute"` | same as above | unchanged |
| general | `mode === "execute"` | same as above | unchanged |
| design | `isPlanMode` only | no change | unchanged |

analytics's `pendingPlan` consumption, method-card injection, and `onTaskFinish` extraction logic all stay untouched — only the branch condition changes form.
P1 also renamed `getExecuteSystemPrompt` to `getConfirmedExecutionPrompt` (naming only), removing the leftover "execute is a mode" mental baggage.

### 6.2 Components and render points

| Location | Change |
|---|---|
| `UiSpecRenderer.tsx:114-128` | No longer flattens; produces a `RendererAction` (keeping `type`) |
| `PlanReviewCard.tsx:110-125` | `triggerAction(prompt, undefined, { type:"ginkgo.confirm-plan" })` |
| `MessageList.tsx:571-587` | The fallback button constructs the same typed action; the bypass parameter is removed |
| `ToolInvocationCard.tsx:121-140` | Approval produces `ginkgo.approve-build` |
| `AppWorkspaceProps.onAction` (`types.ts:169`) | Type widened to `RendererAction \| string`; `AnalysisCanvas` already passes through, no logic change needed |
| `DashboardPreviewModal` | Reads only `prompt`; the preview state **does not migrate the mode** (explicit convention) |

---

## 7. Consistency and observability (optional; cheap to do in one pass)

Check only at the end of a plan turn whether "a deliverable that should not exist was produced":

```ts
export interface AppDeliverableContract {
  /** Deliverable markers allowed in plan mode, default ["PlanReviewCard"] */
  planModeMarkers?: string[];
}
```

If `mode === "plan"` and the text hits `evidenceMarkers` but contains none of `planModeMarkers` ⇒ emit `PLAN_MODE_DELIVERABLE_VIOLATION{sessionId, appId}`. **Output is not trimmed** (content the user has already seen is not rolled back).

Telemetry events (3, no more):

| Event | Trigger |
|---|---|
| `MODE_TRANSITION` | Actual mode change (with source: user/action) |
| `PLAN_MODE_DELIVERABLE_VIOLATION` | Mode–deliverable inconsistency |
| `TOOL_MUTATING_UNDECLARED` | A plan turn hits a tool with no declared `mutating` (falls back to name heuristics) |

---

## 8. Migration plan

### P0 · Fix the defects (✅ landed)

> Implementation: `packages/ginkgo-app-sdk/src/action.ts`, `UiSpecRenderer` pass-through, `PlanReviewCard` declaring the type,
> host `applyMode`/`confirmAndSend`, `streamTurnRef` freeze.

- `RendererAction` + `normalizeRendererAction` (app-sdk);
- `UiSpecRenderer` passes through `type`; `PlanReviewCard` sends `ginkgo.confirm-plan`;
- Host: `handleRendererAction` recognizes confirm types → `applyMode("build")` + `turnBody({confirm:true})`;
- The fallback button and escalation approval switch to the same typed action; the bypass parameter and the separate write point are removed;
- At this stage `mode:"execute"` is **kept** as the transport value for confirm turns (zero server-side changes).

**Acceptance**: in-card confirm → bottom switch flips to Build + request carries `mode:"execute"` + `planMode=false` persisted; fallback and escalation behavior do not regress.

**Rollback**: frontend + component library only; rolling back restores the status quo.

### P1 · Cut `execute` (✅ landed)

> Implementation: `handler.normalizeTurn()` (`"direct"/"execute"` normalized at the transport layer; SDK types already collapsed);
> `AppServerContext.mode` two values + `confirm`; analytics/ppt/general branch changes one line (design unchanged);
> `ChatInput` four props consolidated to `mode` + `onModeChange`; the `onTaskFinish` event carries `confirm`.
> **Note**: P0's acceptance description (request `mode:"execute"`) is superseded by P1 — the confirm turn's request body is now
> `{ mode:"build", confirm:true }`.

- The handler adds `normalizeTurn()` (§4.2 table); `AppServerContext.mode` collapses to two values + `confirm`;
- The three apps' branch conditions change one line; the `onFinish` event carries `confirm` (for telemetry);
- SDK types changed directly (the platform does not yet distribute third-party apps; the transport layer keeps `"direct"/"execute"` normalization for one version);
- `ChatInput` props consolidated; `streamTurnRef` frozen.

**Acceptance**: `rg '"execute"' packages/apps` returns nothing; the three-row table reproduces across all apps; `pnpm verify` all green.

### P2 · Capability matrix and structured payload (✅ landed)

- Tool `mutating` flag + guard reworked to "declaration first, name-heuristic fallback + telemetry";
- `permissionForMode` consolidates the three permission derivations in general/ppt/design (new side-effect-free subpath);
- Request-body `actionPayload` (≤32KB, current turn only) → `AppServerContext.actionPayload`;
- On confirm, `PlanReviewCard` sends down `{ clarifications, methods }`; analytics method injection becomes a
  **payload > pendingPlan > prose** three-tier chain, and clarification answers are injected into the execution prompt as structured segments
  (**DATA-only discipline**: per-field 200-character truncation + JSON escaping, so model-generated payloads cannot be elevated into system-prompt instructions);
- `AppDeliverableContract.planModeMarkers` (default `["PlanReviewCard"]`) + `PLAN_MODE_DELIVERABLE_VIOLATION` telemetry when a plan turn
  produces out-of-scope deliverables (output not trimmed).

The three items are mutually independent and landed together.

**Review fixes (same batch)**: `@ginkgolab/sandbox/permission` was added to the tsup entry and
`publishConfig.exports` (otherwise the published `app-ppt` package fails on import with `ERR_PACKAGE_PATH_NOT_EXPORTED`,
reproduced via `pnpm pkg:smoke --from-pack`); two similar historical omissions in `@ginkgolab/components` were fixed in the same pass
(`./layout/Root`, `./primitives/slideThumbnailsProps`); a packaging guard test "source subpath references ⊆ target package's publish exports"
was added; plus a controller-level regression case (fallback confirm → mode switch → request body confirm → `planMode` persisted).

---

## 9. Test strategy

**Protocol pure functions** (app-sdk)
- `normalizeRendererAction`: string / upstream `ActionEvent` / dirty data;
- `normalizeTurn`: `plan` / `build` / `direct` / `execute` / `confirm:true & mode:plan`.

**Host**
- In-card confirm, text fallback, and escalation approval — three channels → the same result (Build + `confirm:true`);
- Custom type (simulating DSL forgery) → no mode migration, no confirm;
- Idempotent: no duplicate PUT for the same mode;
- Reconnect freeze: after an in-flight mode switch, the reconnect request body stays unchanged.

**Components**
- `PlanReviewCard` produces `type:"ginkgo.confirm-plan"`;
- `UiSpecRenderer` does not flatten (`type` arrives intact).

**Architecture guards** (appended to `src/lib/architecture-guards.test.ts`)
- Call sites of `setPlanMode(` are only `useSessionManager` (definition) and `applyMode` (executor);
- No `planConfirm` conditional branches in the host (outside the unified action route).

**Manual acceptance**

| # | Scenario | Expected |
|---|---|---|
| 1 | analytics plan → in-card confirm | Dashboard produced; bottom switch on Build; next turn is build |
| 2 | Model misses the DSL → text fallback | Same as 1 |
| 3 | general escalation → approve | Same as 1 |
| 4 | After confirm, the user manually switches back to Plan | The user wins; no abnormal reconnect |
| 5 | New question in Build mode (confirm=false) | Delivers directly; no "carry out the confirmed plan" passage injected |

---

## 10. Rejected alternatives (including the same-day heavier draft)

| Alternative | Reason rejected |
|---|---|
| **`execute` as a third mode value** (core of heavier draft v1) | It describes "why this turn started", not "session state"; once it becomes a mode value, you must answer the build-mapping question, and the only mapping answer (execute) fabricates the premise "a confirmed plan exists in history". |
| **`AppModePolicy` (`turnModeOf`/`switchable`/`labels`)** | The mapping problem is itself a derivative of the error above; `switchable`/`labels` have no real app need. Apps wanting different semantics can just branch on `mode+confirm` in the prompt. |
| **`ActionModeEffect` + effect merging + clamping** | Only one consequence needs expressing (confirm → build). Allowing actions to carry transitions returns to policy-merging complexity and widens the "model forges transitions via DSL" surface. |
| **`modeHint` (server-suggested mode change)** | Speculative need; no app has raised it. Add a minimal event if one ever shows up. |
| **Capability matrix (`effects`/`source`/fail-closed, three phases)** | The semantic boundary is one question: "can it write". Effect breakdown and phased strategy are security engineering, not an app contract; they belong inside the guard's implementation. |
| **Adding more bypass parameters to `onAction`** (current `{planConfirm:true}`) | Every added channel forces the host to add another flag and check; the live defect is a product of exactly this mechanism. |
| **Apps writing `session.planMode` directly** | Breaks ownership of user-visible state; concurrent apps would stomp on each other. |
| **Making mode a generic state machine** | `ctx.mode` would become a string template and prompt/tool assembly would lose decidability; multi-stage app needs go through `sessions.updateContext` (analytics's `pendingPlan` is already the exemplar). |

---

## 11. Open decisions (2)

1. ~~**Request field naming**~~ **Decided**: adopt `confirm?: boolean` (implemented in P1).
2. ~~**Legacy-value compatibility window**~~ **Landed**: the transport layer keeps `"direct"` / `"execute"` normalization (`normalizeTurn`),
   SDK types and all app code have collapsed to two values + `confirm`; the compatibility branch can be removed next version.

---

## 12. Change list

| Type | Location | Change |
|---|---|---|
| Added | `app-sdk/src/types.ts` | `RendererAction`, `CONFIRM_ACTION_TYPES`, `AppServerContext.confirm` |
| Added | `app-sdk/src/modePolicy.ts` (or `action.ts`) | `normalizeRendererAction`, `normalizeTurn` |
| Modified | `app-sdk/src/types.ts` | `AppServerContext.mode` collapsed to `"plan" \| "build"` |
| Modified | `ginkgo-components/UiSpecRenderer.tsx` | Passes through `type`, no flattening |
| Modified | `ginkgo-components/interaction/PlanReviewCard.tsx` | Sends `ginkgo.confirm-plan` |
| Modified | `src/hooks/useChatSessionController.ts` | `applyMode`, `turnBody`, frozen `streamTurnRef`, bypass parameter removed |
| Modified | `src/components/chat/{MessageList,ChatInput,ToolInvocationCard,DashboardPreviewModal}.tsx` | Unified action types; props consolidated |
| Modified | `ginkgo-llm/src/handler.ts` | `normalizeTurn`; `AppResolutionContext` carries `confirm`/`actionPayload`; the guard reads `mutating`; `PLAN_MODE_DELIVERABLE_VIOLATION` |
| Added | `ginkgo-sandbox/src/permission.ts` + `./permission` subpath | `permissionForMode` (no Node side effects, referenceable from prompts) |
| Modified | `ginkgo-sandbox/src/tools.ts`, `ginkgo-datasources/src/adapters/ai.ts`, `harness-core/src/mcp/toolAdapter.ts` | `mutating` flags (sandbox/datasource/MCP annotations) |
| Modified | `ginkgo-components/interaction/PlanReviewCard.tsx` | The confirm action sends down `{clarifications, methods}` |
| Modified | `apps/{analytics,ppt,general}` prompt | Condition changed in one line |
| Modified | [ui-spec-rendering-spec.md:67](/en/ui-spec-rendering-spec.md#L67) (`onAction` signature), [app-integration-guide.md](/en/app-integration-guide.md) | Docs sync |
| Added | `ginkgo-llm/src/turnMode.ts`, `contracts.ts`, `modelParams.ts`, `handler.ts` | `mergeAuthoritativeTurn` (elevate-only arbitration) + `resolveAuthoritativeTurn` hook (source C, optional injection) |
| Added | `src/lib/chat/analyzeRuntime.ts` | Host authoritative-mode implementation (reads `sessionStore.planMode`, `[mode-drift]` audit) |
| Unchanged | The four apps' manifests, `clientProjection`, the `sandbox` toolset, `AppDeliverableContract` | — |

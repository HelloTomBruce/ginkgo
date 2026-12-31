# Platform Ecosystem Roadmap: Capability Package Expansion and Third-Party App Distribution

> Positioning: the architectural roadmap for this repo evolving from "a product that ships with two apps" into "the Ginkgo agent application platform + an app ecosystem".
> Upstream doc: [App Integration Guide](/en/app-integration-guide) (how a single app integrates); this doc answers the **platform-side**
> questions — which capability packages need to grow, and how third-party apps are distributed and installed.
> Status: design finalized (2026-11); each phase is annotated with priority and prerequisites, with a per-phase implementation plan drawn up before execution.

## 0. Current Baseline

Platform consolidation is complete (commit `61803cd`):

- The orchestration layer `@ginkgolab/llm` is domain-neutral; the four seams (`resolveAppPrompt` /
  `resolveAppTools` / `deliverable` / `onTaskFinish`) are the only injection points for app domain logic;
- `@ginkgolab/app-sdk` carries the slot protocol (manifest / client slots / server contracts /
  artifact protocol / deliverable contract / `defineApp`);
- Six platform services: orchestration, data semantics (datasources), rendering (components), methodology,
  workspace sandbox, artifact protocol;
- App registration: `src/lib/apps/registry.ts` with **compile-time static imports** — the starting constraint for the distribution evolution.

Ecosystem prerequisites (in priority order):

1. **Capability negotiation loop (✅ landed 2026-12 as an evidence-based health loop)**: `capabilityNegotiator` has been upgraded from a static
   platform vocabulary to a "capability probe registry" (`src/lib/apps/platformCapabilityProbes.ts`) —
   platform-provided capabilities are evidenced item by item (the sandbox family verifies storage-root availability; everything else self-certifies by shipping with the host), while out-of-registry capabilities
   (external CLI types) keep the red line of delegating to the app's `server.healthCheck`; missing items enter
   `missingCapabilities` with evidence and are served via GET /api/apps. Hard degradation at registration (app visible but unusable) is still not implemented;
   trigger conditions: a real misuse incident or multi-replica deployment.
2. **per-app tool gating (near term)**: in the local single-machine form, third-party code will run directly in-process; while auth is absent
   it is the only compensating security boundary (see §2 P1 permission model for details).
3. **Auth multi-tenancy (WS-10 closeout; priority lowered → deployment-time prerequisite)**: `authenticate` is still an
   anonymous stub, and the sessions/dashboards/schema-cards stores have no tenant dimension. Deferred for the local single-machine / trusted-environment
   form; it must land first when the platform is deployed to a shared environment (multi-user, public-facing),
   at which point the GET probes and `/api/usage` need to carry the tenant as well (noted in handler comments).

---

## 1. Capability Package Expansion Roadmap

Principles (all reuse the proven injection pattern): **protocol in app-sdk, implementation in standalone packages, instances injected by the host composition root
through `createXxx(deps)` factories**; capability packages are unaware of specific apps; apps declare
`requiredCapabilities` and the host negotiates graceful degradation by availability.

| # | Capability package | What it solves | Priority | Existing anchors |
| --- | --- | --- | --- | --- |
| ① | **ginkgo-memory** memory/knowledge | Cross-session memory, user preferences, lightweight knowledge base (RAG) — a shared hard requirement for general/support/research apps | ★★★ | `sessions` channel (extend in the same pattern as pendingPlan); harness tokenizer for the memory budget |
| ② | **Document deliverables** (components extension + document-spec) | The dashboard DSL is dashboard-centric today; adding document primitives (sections/tables/export) unlocks a second class of apps (app-sdk comments already reserve "the document-writing package provides DocumentEditor") | ★★★ | `CATALOG_GROUPS` as the single registration source + isomorphic `serverLibrary` extension; artifact protocol already reserves `type:"document"` |
| ③ | **ginkgo-scheduler** scheduled tasks/subscriptions | Scheduled dashboard refresh, daily/weekly report subscription push; an amplifier for the artifact protocol | ★★ | `refreshArtifact` is already compute-only — the scheduling layer only needs to call it on a timer; harness telemetry for observability |
| ④ | **ginkgo-executor** sandboxed execution | Restricted code execution (resource limits/timeouts/network policy) — a hard requirement for devops/simulator/data-science apps | ★★ | **Base layer already landed**: the `ginkgo-sandbox` capability package (default five-tool set read/edit/write/bash/list_dir + full/readonly permission tiers + env whitelist; already consumed by general/ppt/design); remaining evolution for this item = worker/vm isolation + declarative permissions + approval edge |
| ⑤ | **File understanding** (ginkgo-ingest extension) | Ingesting unstructured content such as PDF/Word/JSON | ★★ | Reuse the `fileStore.ingestFiles` staging→atomic-replace pipeline directly |
| ⑥ | **ginkgo-share** sharing/export | Share links, PDF/image export, iframe embed — closing the artifact propagation loop | ★ | `.ginkgo.json` snapshots already exist; DashboardPreviewModal's read-only rendering is reusable |
| ⑦ | **App-level quotas** (harness-core extension) | appId-dimensioned metering/limits/billing — the commercialization foundation once third-party apps are listed | ★ (do alongside distribution) | Add an appId field to `CostLedger.record`, backward compatible |

Every capability package ships the same deliverable set: the package (protocol types + factory + default implementation) + app-sdk contract extensions +
factory-level tests + incremental sections in the integration guide.

**Merged with debt paydown**: "capability negotiation loop" cleared, in 2026-12 via the evidence-based health loop, the old debt of unvalidated `requiredCapabilities`
declarations (see §0); implementing ④ will also fold general's `run_command` blacklist model into declarative permissions.

---

## 2. Third-Party App Distribution (Three-Stage Evolution + Lightweight App Channel)

### P1 · Dynamic Registration + Config-Driven (✅ Landed · 2026-11)

**Goal**: installing an app = "install the package + one config line", zero host code changes.

> **Implementation status**: bootstrapping (`src/instrumentation.ts` → `src/lib/apps/bootstrap.ts`) registers built-in and third-party apps from the on-disk
> `config/apps.json`; the capability negotiation loop landed as
> `PLATFORM_PROVIDED_CAPABILITIES` + app-owned `server.healthCheck` (zero host domain semantics);
> permission model v1 landed as `manifest.permissions` + `server.toolPermissions` + a default-deny
> tool gate (`src/lib/apps/permissionGate.ts`).
> **Config-driven assembly (decision 2026-12: exempted)**: factory assembly in `runtimeServers` keeps the appId branching —
> an adversarial review (19 findings, all with code anchors) argued that the benefits of config-driven assembly (capabilities added via config) are not proportional to the costs
> (indirection-layer debugging, degraded options type safety, prompt-claim consistency, permissionGate interaction rework).
> Classified as a **dual-form design decision**: built-in apps are assembled statically (a composition-root responsibility) + third-party apps carry their own assembly (app-ppt
> has proven this viable). Re-evaluation triggers: multi-tenancy/commercialization (app-level quotas ⑦) arriving, or a devops-style "pure config
> integration" app actually landing.
> **2026-12 progress**: `@ginkgolab/app-ppt` (Presentation Workshop) became the **first third-party app installed from npm** —
> built-in registration has been withdrawn; it installs with `builtin:false` via the plugins directory + `config/apps.json`; its client
> components are delivered and loaded by the host through the `manifest.clientEntry` mechanism (see integration guide §4.11 exceptions section), proving
> the third-party form of "tool assembly ships with the definition" is viable and **requires no** runtimeServers branching; the config-driven
> consolidation of factory assembly (the remaining item in this paragraph) still awaits more pure-config apps before being handled uniformly.
>
> In the same period, the channel for third-party apps to **ship their own UiSpec component libraries** was completed: `dashboardLibrary` (renamed **`uiSpecLibrary`** in v0.5, same semantics) is a runtime object
> (contains functions) and cannot be served through the JSON projection of `GET /api/apps`, so it is instead exported along with the `clientEntry` IIFE
> and retrieved by the host via `useAppClientEntry` (the host only transports, never interprets — zero domain semantics). To keep plugins from
> repeatedly inlining the UI runtime, `@openuidev/react-lang`'s `createLibrary`/`defineComponent` are also provided by the host through
> `window.__GINKGO_RUNTIME__` — which incidentally guarantees the parser and renderer share one source (two implementations would
> cause schema-validation behavior drift). With this, the two paths "built-in apps declare `client.dashboardLibrary` / third-party apps
> export it with their bundle" form a closed loop; spec in [ui-spec-rendering-spec.md](/en/ui-spec-rendering-spec),
> integration summary in [app-integration-guide.md](/en/app-integration-guide) §3.1.

- `config/apps.json`: `{apps: [{package: "@ginkgolab/app-devops", enabled: true, runtime?: {...}}]}`
  — consistent with the repo's "zero hardcoding in config" principle;
- `appRegistry` dynamically registers via `await import(pkg)` at startup according to config; factory assembly in `src/lib/apps/runtimeServers.ts`
  moves to config-driven (factory package name + dependency mapping into config);
- **Capability negotiation loop (✅ landed 2026-12 as the evidence-based health loop)**: the probe registry validates `requiredCapabilities`
  against platform capabilities; missing → health matrix degraded + evidence note (app visible but flagged unusable) instead of a runtime crash;
  hard degradation at registration is not done (trigger conditions in §0); the floor against runtime misuse is the default-deny tool gate;
- **Permission model v1 (pulled forward from P2)**: with auth multi-tenancy deferred, this is the compensating security boundary
  for third-party code entering the process — the manifest declares `permissions: ["datasources.read",
  "workspace.write", "mcp:gitlab"]`, and the host enforces a per-app tool whitelist gate at the `resolveAppTools` dispatch point
  (the harness onion aspect `composeToolInterceptors` is the ready-made hook).

### P2 · App Directory + Install Management + Permission Model (Partially Landed)

> **Landed**: App Center UI (AppStoreModal) + install/enable-disable/uninstall APIs + the two-step permission handshake
> (409 → confirm → enable) + real uninstall (npm uninstall + registry deregistration).
> **Security prerequisites**: installs off by default (`GINKGO_ALLOW_APP_INSTALL`), a dedicated token, spec whitelist.
> **Not landed**: remote directory service (manifest index / screenshots / review status).

- **App directory service**: manifest index (name/version/screenshot/required capabilities/permission declarations) + directory API +
  a sidebar "App Market" entry (reusing the AppSwitcher interaction slot);
- **Install management**: UI-triggered installs (host runs the package install or git pull) → enable/disable/update/uninstall,
  with state persisted to `config/apps.json`;
- **Permission model v2**: on top of P1's tool whitelist, add data-plane granularity (source-level/field-level masking) and
  permission-approval UX (show the required permission list at install time);
- App-level quotas (⑦) land in this phase.

### P2.5 · Prepackaged Publishing (✅ Landed · 2026-11 · see docs/package-publishing.md)

**What landed**: 10 packages (8 platform packages + 2 app packages) now have publishConfig / tsup builds / engines /
dependency classification, publish in four DAG layers, and passed real-consumer smoke tests (install tarball → full-chain import → server entry
executable → root entry banned). Scope unified as `@ginkgolab/*` (formerly `@ginkgo-apps/*` → `@ginkgolab/app-*`; the `@ginkgo` org name was already taken, hence `@ginkgolab`).

The three conditions originally judged as necessary, and how they finally landed:

1. Build as ESM with **a separate artifact set per entry**; client entries get the `"use client"` banner, server entries don't;
2. Publish the whole dependency chain, with normal npm dependencies between packages (no more inlining); consumers need no `transpilePackages`;
3. App packages **do not publish a root entry** (it mixes client components); only `./manifest` / `./server` / `./client`;
4. Repo CI still runs `next build` (tsc/vitest alone can't surface RSC boundary problems).

Any "bundle the whole package + global banner" approach breaks the boundaries (measured: bundling a single package leaves the server-side `manifest` undefined; removing the banner makes recharts enter RSC and throw error 106).

**Decided**: `@ginkgolab/datasources` is no longer inlined (`noExternal` emptied); packages use normal dependencies — app package
artifacts dropped from 956K/1.1M to 140K/64K as a result, which also eliminated the problem of "inlined CJS dependencies causing dynamic require
errors in ESM artifacts". The `publishConfig` override semantics were verified in practice: **`pnpm pack` honors it, `npm pack` does not**.

~~Remaining TODO: after the first release, introduce changesets for multi-package version coordination~~ — **completed 2026-12**:
Changesets 3.x now drives per-package independent versions, internal dependencies use `workspace:^` (published as `^x.y.z`),
release state is decided by per-package tags, the version step auto-adds patch changesets for embedding containers, and the
release workflow selectively builds/publishes only the pending set. See [package-publishing.md](package-publishing.md)
and [package-independent-versioning-plan.md](../package-independent-versioning-plan.md) (Chinese plan).

### P3 · Runtime Sandbox Distribution (Long Term · App-Store End State · Invest Only After the First Two Stages Prove the Ecosystem)

- **App package format spec**: `ginkgo-app.tgz` = `manifest.json + client.js + server.js`
  (standard ESM bundle);
- **Server side**: worker_threads / `node:vm` isolated execution, capabilities injected as explicit handles
  (capabilities are objects, no `require`/`fs`) — the Cloudflare Workers model;
- **Client side**: iframe / ShadowRealm rendered slot components, postMessage bridging;
- **Trust chain**: package signature verification + version locking + directory review status;
- Benefit: third-party apps stay out of the host process dependency tree — true "download and use"; cost: sandbox infrastructure and debugging experience.

### Ultra-Light App Channel (Usable in Parallel with P1)

Most "third-party integrations" are really just **tool integrations** — MCP is the de facto standard. The host supports
"installing an MCP server declaration + an app skin" (manifest references an MCP source + pure-config prompts),
growing lightweight apps at zero package-distribution cost; fully isomorphic with the AGENTS datasource zero-hardcoding principle.

---

## 3. Landing Order and Validation

```
Phase 4a (~1 week)   : dynamic registration / config-driven (P1) + capability negotiation loop + per-app tool gating v1
                       — the platform goes from "can run" to "can install" (no auth prerequisite)
Phase 4b (~1.5 weeks): memory capability package (①) + document deliverables (②) + directory/install management (P2, permission model v2)
                       — the first capability surface truly facing third parties
Phase 4c (on demand) : scheduling / sandboxed execution / sharing ③④⑥ + P3 runtime distribution
Phase 4d (at deployment time): auth multi-tenancy (WS-10 closeout) — trigger: multi-user sharing / public-facing deployment demand appears
```

**Validation strategy** (following this repo's existing pattern):

- Every capability package: factory-level unit tests + incremental sections in the integration guide;
- The new app **devops (engineering productivity)** runs through 4a/4b as the first "third-party-perspective app integrated per the spec" —
  it consumes both ④ sandboxed execution and ⑦ quotas, making it the live litmus test for the spec and the permission model;
- Distribution chain: P1 uses a local directory simulating the install source for end-to-end tests (install → enable → use → uninstall); from P2 on, add
  rejection-path tests for the permission gate.

## 4. Relationship to Existing Docs

- [App Integration Guide](/en/app-integration-guide): the protocol source of truth from the single-app perspective; as ecosystem capabilities
  ship, update its §4/§6 incrementally (new seam fields / new artifact types);
- [Multi-Instance Deployment Guide](/en/llm-harness-multi-instance): the **operations-entry** source of truth for the WS-8–13 multi-instance infrastructure;
  this roadmap's 4d (auth, deployment-triggered) is the final closeout of its WS-10
  (the early v1/v2 implementation-plan snapshots were deleted once implementation completed; the decision trail is in git history);
- Root README / AGENTS.md: update the platform description in step with phase implementation.

## 5. Agent Methodology Audit Record (2026-11, Cross-Checked Against the DocMind "agent" Knowledge Base)

> Conclusions of a full audit of the platform against the local agent-engineering knowledge base (the Anthropic system: six topics — architecture/workflows/tools/RAG/caching/prompt engineering).
> Topic 5 (prompt engineering), Topic 4 (tool engineering),
> and Topic 2 (caching & cost) landed 9 implementation items (3 feat commits after v0.1.4); Topic 3 and
> Topic 1 were confirmed as "different architectural premises / already met", with zero implementation items. The following are the long-term records produced by the audit.

### 5.1 Knowledge-Base Retrieval Blueprint (Topic 3, Trigger-Based Kickoff)

**Trigger**: kick off when document-corpus requirements appear (users upload analysis reports/business documents for the agent to retrieve and cite).
Ginkgo is currently a real-time datasource analysis architecture with no static corpus — building a vector store now would be prepaying the architecture tax for a future feature.

Blueprint essentials (implement per Topic 3's six modules at that point): Contextual Retrieval prefix injection → Contextual
Embeddings + Contextual BM25 dual-path → weighted RRF fusion → Cross-Encoder reranking (including
Lost-in-the-Middle reordering and zero-recall circuit breaking) → CRAG confidence branching → RAG Triad evaluation gate.
The three existing keyword routers `matchCertifiedQueries` / `scoreTableRelevance` / `layoutRouter`
are already a small-scale isomorphic form of this system; when the scale arrives, the upgrade path is: fixed weights → IDF weighting.

### 5.2 Golden Evaluation Set (Shared Gap of Topics 1/5, Checklist #10)

The only unmet item among the 10 entries of the platform architecture self-check list. At kickoff, use the **two-layer pyramid** from Topic 1 article 08 as the
design framework: single-step atomic evaluations (routing/tool selection/parameter extraction, high-frequency CI gates) + E2E task completion rate
(30–50 real scenarios including boundary dirty data); evaluation dimensions fold into the RAG Triad (context relevance/faithfulness/
answer relevance); a failure-case flywheel (a production bad case's first action goes into the eval set, not into prompt edits);
offline batch runs can use the Anthropic Batch API (-50% cost).

### 5.3 Orchestrator-Workers Pattern (Topic 1, Structural Long-Term Item)

Kick off when the single-agent loop can no longer carry "multi-file/multi-dimension dynamic decomposition" scenarios (trigger conditions in article 00's
four scenario-grading questions, Q4). Today's analytics/general scenarios are already covered by the plan→execute two-stage flow — do not pre-build.

### 5.4 MCP External Tool Risk Grading (Topic 4 Record, Permission Model v2)

Connected MCP source tools are filtered by app declarations but don't distinguish read/write risk levels. Before connecting **write-type** MCP sources,
permission model v2 needs tool-level risk-grade declarations (four grades: read-only / low-risk write / sensitive write / destructive + HITL tickets).

### 5.5 model-pricing.json Pricing Table (Topic 2 Record)

The cache-breakpoint and discounted-billing path is wired through, but `config/model-pricing.json` hasn't been created yet (without the table, usage is metered
but not priced). When adding the table, run `pnpm cli:assemble` in lockstep to sync seeds (packaging-guards will block
drift).

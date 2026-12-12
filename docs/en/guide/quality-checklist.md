# New App Quality Admission Checklist

All new apps (`packages/apps/*`) must pass the following seven quality gates at admission or architecture review. The full paradigm is in the [Integration Guide](/en/app-integration-guide).

## Admission Checklist

- [ ] **1. Deliverable-centric (WorkspaceView)**
      The right side must host a dedicated domain-deliverable workbench (data dashboards, code tree / Git / terminal, architecture topology, etc.); pure single-column chat is rejected.

- [ ] **2. Plan/Execute isolation (Plan-first)**
      Implement state isolation between `Plan` and `Build/Execute` modes; planning-phase permission scopes collapse to read-only automatically, with an explicit user-confirmation signal.

- [ ] **3. HITL approval & high-risk interception**
      Declare `approvalRules` for side-effect or high-risk actions (writing files, running shell commands, modifying config, writing databases, etc.); pause and render the `ApprovalCard`.

- [ ] **4. Real-environment awareness (Workspace as Ground Truth)**
      The model must never hallucinate from memory; sense real state live from the sandbox filesystem, Git, or data sources via atomic tools, and prune context dynamically to prevent attention scatter.

- [ ] **5. Tool closure & self-healing guidance**
      Tools stay cohesive and atomic; execution errors must return constructive guidance (with self-heal clues) empowering the agent to repair itself.

- [ ] **6. One-way dependencies & semantic conventions**
      Apps must not reverse-pierce the host (no `@/*` alias); colors and themes consume CSS semantic tokens 100% — hardcoded palette classes are forbidden.

- [ ] **7. Contract declaration & releasability**
      Permissions: when data / sandbox / command capabilities are needed, declare `manifest.permissions` and `server.toolPermissions` as a pair —
      the host applies default-deny gating per the mapping; undeclared tools are never mounted.
      External dependencies: CLI/service dependencies are probed autonomously by `server.healthCheck` (the host doesn't guess your command names).
      Release: exports split into `./manifest` / `./server` / `./definition` / `./client`, no mixed root entry exposed;
      `pnpm pkg:verify` + `pnpm pkg:smoke` must both pass before release (see the [Package Publishing manual](/en/package-publishing)).

- [ ] **8. In-chat UI rendering (optional capability)**
      When structured results need rendering as UI (dashboards / charts / previews): own a `createLibrary()` component library
      (must include `Root`); built-in apps declare `client.dashboardLibrary`, while npm-distributed apps export the same
      `dashboardLibrary` from `clientRuntime` and shim `@openuidev/react-lang`.
      Organize props as **two faces** (a React face and a Schema face sharing one props definition — see the existing
      convention in `src/props/`), otherwise the prompt component docs drift from the implementation.
      The prompt must include positive and negative DSL examples — especially "object literals cannot be call arguments"
      (they silently parse as empty).
      See the [UiSpec Rendering Spec](/en/ui-spec-rendering-spec).

- [ ] **9. i18n readiness (recommended)**
      Provide en entries for host-rendered copy (welcomeMessage / workspaceTitle / preset cards /
      sidebar tabs) via the `client.messages` overlay (first-screen copy first; flat Chinese fields
      stay required); append `outputLanguageInstruction(ctx)` to the system prompt so AI output
      language is correct under an English UI. Plugin-drawn components read the current language
      from `window.__GINKGO_RUNTIME__.locale` (fall back to Chinese on older hosts).
      Contract details: [Internationalization](/en/i18n-plan) §4/§5.

## Built-in App Reference

| App | Deliverable-centric | Plan-first | HITL | Notes |
| --- | :-: | :-: | :-: | --- |
| app-analytics | ✅ Dashboard workbench | ✅ | ✅ | Deep app; full-paradigm reference implementation |
| app-design | ✅ Board / token board | ✅ | ✅ | Design Studio |
| app-general | ✅ ArtifactViewer | ✅ | ✅ | General Assistant minimal paradigm |
| app-ppt (npm install) | ✅ Artifact workbench + style library | ✅ | — | **First third-party distribution form**; two-face UiSpec component library + layout preview |

When adding a new app, start from the built-in app closest to your domain and replace the domain semantics (prompts / tools / deliverables / slot components).

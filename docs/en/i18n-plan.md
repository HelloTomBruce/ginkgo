# Internationalization (light version): a self-owned message catalog + three language axes

> Purpose: decides how the **product itself** is internationalized — no i18n framework, each layer owning its own concern.
> Upstream docs: [Foundation architecture](/en/guide/architecture.md), [App Integration Guide](/en/app-integration-guide.md), [Interaction Mode Contract](/en/interaction-mode-contract.md);
> Single source of truth for contract types: `packages/ginkgo-app-sdk/src/types.ts` (`AppClientContract`).
> Status: **Design finalized v1 (2026-12)**. Option B (self-owned message catalog) won; the next-intl routing-segment option was rejected — rationale and the conditions that would overturn it are in §8.
> Progress (2026-12): **all four phases landed**.
> - **P0 (five host-chrome surfaces)**: settings center (shell + models tab + MCP/engine/governance/app-ecosystem panels) / layout skeleton, sidebar, header bar / chat stream / datasource panel / artifact workbench, app center, dashboard preview — all bilingual.
> - **P1**: `AppMessages` / `AppMessagesByLocale` contract + `clientProjection` whitelist registration + `__GINKGO_RUNTIME__.locale` (getter, feature-detected) + host-side `localizeClientContract` resolution + en overlays for the five built-in apps (first-screen copy + preset cards overridden by id).
> - **P2**: `locale`/`outputLocale` propagated with the request (orchestration → `AppServerContext` → app prompt); the `outputLanguageInstruction()` helper + injection into all five apps' prompts + language-branched compactor; the settings-center "AI output" switch (follow interface / Chinese / English); server-side copy via `translateFor(locale, key)` (the whole native-folder-picker chain is localized and `/api/workspace/pick-folder` accepts `locale`).
> - **P3**: integration guide §3/§4.1/§9 and quality checklist item 9 (both languages).
> - **Guards**: `i18n-contract` (key sets / no CJK / placeholders / non-empty) + `i18n-guard` (no bare Chinese in host components; comments and console diagnostics exempt).
> Scope: the product itself (host L4 + built-in apps L3). The docs site is already bilingual and belongs to VitePress; it shares no entries with this design.

---

## 0. Summary

```text
Host chrome       Self-owned catalog src/i18n/         Type-driven: a missing key fails the build
App data fields   client.messages overlay              Projected via clientProjection; flat fields untouched
Plugin-drawn UI   In-package dict + runtime.locale     Feature detect + fallback; no version gate
AI output language Third axis, separate switch         Follows the UI language by default, overridable
```

**No** i18n framework, no language segment in the URL, no `[locale]` route, no ICU message format, no React Context provider.

The contract grows by exactly three increments:

1. `AppClientContract` gains an optional `messages?: AppMessagesByLocale` (an overlay, not a replacement);
2. `clientProjection` registers `messages` in its whitelist (pure data, projected as-is);
3. `window.__GINKGO_RUNTIME__` gains `locale` (feature-detected; plugins fall back to Chinese on older hosts).

Net effect: host UI copy collapses from `624` scattered literals into two tables; third-party apps need **zero** migration (not declaring `messages` keeps current behavior); `manifest` is unchanged.

---

## 1. Mental model: three language axes

This section is all a review needs. **The three axes are independent** — that is the essential difference from "just add an i18n library":

| Axis | Owned by | Carried by | Why it must be independent |
|---|---|---|---|
| **Interface language** (host chrome) | L4 host | `src/i18n/` message tables | Pure presentation layer, no domain meaning |
| **App interface language** (fields the host renders for an app) | Declared by L3 app, rendered by the host | `client.messages[locale]` | The copy belongs to app domain; the host must not own it |
| **AI output language** | L3 app prompt + host injection | Locale travels with the request, injected via `resolveAppPrompt` | Chinese UI ≠ AI speaks Chinese (see §5) |

Key judgement: **the interface language and the AI output language share a default but must be independently overridable.** A user on a Chinese UI asking for an English closing report is normal; hard-wiring the two together is the most common rework trap in systems like this.

---

## 2. Why not next-intl (a list of facts)

It is not that "the framework is heavy" — all three of its core values are **void** in this project, plus one hard blocker:

| next-intl capability | The actual fact in this project | Source |
|---|---|---|
| `[locale]` route segment + middleware | The UI is a **single** page, and it is `"use client"` + `dynamic(ssr:false)` | `src/app/page.tsx`; `src/app/` holds nothing but `api/` and that page |
| `getTranslations` in RSC | All UI copy is produced in the browser; the server renders no interface copy at all | Same as above |
| SEO / hreflang alternates | A local-first CLI app (`GINKGO_HOME` + localhost:3006): no indexable HTML, no shareable-URL need | `packages/ginkgo-cli` |
| Provider + `useTranslations` | **Hard blocker**: third-party client components load as IIFE and share only through `window.__GINKGO_RUNTIME__`, so a plugin cannot reach the same Context instance mounted in the host tree | `src/lib/apps/clientRuntimeBridge.ts` |

The fourth row is decisive: making `useTranslations` usable inside plugins would require shoving that Context into the runtime object too — i.e. **writing one i18n library's selection into the integration contract**, which directly violates "contract first + apps own their domain". The host must not dictate which translation library an L3 app package uses.

Locale preference also already has a mature peer class locally: `localStorage` holds keys such as `ginkgo_active_app_id` and `ginkgo_llm_context_window`. A locale is the same shape and needs no URL to carry it.

---

## 3. Host layer (L4)

```text
src/i18n/
  types.ts      LocaleCode = "zh-CN" | "en-US"
  zh-CN.ts      Source of truth (Dict)
  en-US.ts      const en: Dict — a missing key fails the build
  index.ts      t() / getLocale() / setLocale() / subscribe()
```

### 3.1 Types are the guard

`zh-CN.ts` is the single source of truth; the English table is declared as `const en: Dict = {...}`. **A missing translation is not a runtime fallback — it is a tsc error.** That is harder than any lint rule; the docs site's "fall back to Chinese on missing translation" is a content-site compromise that a product UI should not inherit.

```ts
// Illustrative, not final code
export const zh = {
  "chat.newSession": "新建会话",
  "chat.forkFromHere": "复制到此为止的对话，分叉为新会话",
  "settings.models.title": "模型",
} as const;
export type Dict = typeof zh;
```

### 3.2 Exactly one kind of interpolation

`t("chat.copyMessage", { index })` supports only simple `{name}` substitution. **No ICU**:

- Chinese has no plurals; English plurals are branched at the catalog level (`items.one` / `items.other`) and chosen explicitly by the call site — explicit beats implicit for readability;
- Dates/numbers/currency **never enter the catalog**; call `Intl.DateTimeFormat` / `Intl.NumberFormat` directly;
- The benefits of ICU (plurals, gender, select) are less likely to be needed within the product's planning horizon than they cost to maintain.

### 3.3 Locale state without Context

A module-level singleton plus `useSyncExternalStore`: `setLocale()` writes `localStorage` and broadcasts; `useLocale()` subscribes.

Two reasons:

1. **Plugins must be able to read it**: an IIFE plugin cannot hook into the host Context (§2), so a singleton is the only shape both sides can reach;
2. **One less provider**: `ChatDashboard` has several render roots (message stream / sidebar / settings modal); adding a provider means either wrapping every root or missing one.

### 3.4 Persistence and initial value

- Key name `ginkgo_locale`, consistent with the existing `ginkgo_*` keys;
- Default: read `localStorage` → otherwise sniff `navigator.language` (non-`zh` falls to `en-US`);
- `<html lang>`: `src/app/layout.tsx` is a Server Component and still emits the static initial `zh-CN`; since UI copy is `ssr:false` anyway, **no cookie injection** — the client writes `document.documentElement.lang` after mount.

---

## 4. App layer (L3)

### 4.1 The contract is an overlay, not a replacement

Existing flat fields such as `welcomeMessage: string` **are all kept with unchanged semantics**. New:

```ts
/** Localized overlay: the host takes one entry per current interface language, falling back to the flat field */
messages?: Partial<Record<LocaleCode, AppMessages>>;

interface AppMessages {
  welcomeMessage?: string;
  defaultSessionTitle?: string;
  workspaceTitle?: string;
  streamingHint?: string;
  presetQueries?: Record<string, string>;   // override label by presetQuery id
  sidebarTabs?: Record<string, string>;     // override label by tab id
  workspaceViews?: Record<string, string>;
}
```

Resolution order is fixed at `messages[locale]?.[field] ?? flat field`.

**Why an overlay**: a third-party package already published that does not declare `messages` keeps working — **zero breakage**; the five built-in apps can migrate app by app and field by field instead of in one big bang. This matches the project's existing "absent means degraded, not broken" style.

### 4.2 Projection must be registered

`clientProjection` is a **whitelist** projection: an unregistered field never reaches the browser (the header comment in `src/lib/apps/clientProjection.ts` states it is the only channel by which the browser receives third-party apps, with the rule "data fields are preserved as-is"). `messages` is pure data, so it passes through by the existing rule: `...(client.messages !== undefined ? { messages: client.messages } : {})`.

### 4.3 Plugin-drawn components: own dictionary + read `runtime.locale`

Fields the host renders on an app's behalf go through §4.1; **copy for UI the plugin draws itself stays inside the plugin package** (L3 owned), taking the current language from `__GINKGO_RUNTIME__.locale` and selecting its own dictionary.

No version gate — the project's existing **feature detect + degrade** pattern applies: when `runtime.locale` is not exposed, the plugin falls back to Chinese (same shape as the `useSetFieldValue` degradation on older hosts).

### 4.4 Migration size for the five built-in apps

The fields the host renders for an app are few (6 kinds, `welcomeMessage` among them); most P1 effort is in **plugin-drawn components** (including the IIFE surface of built-in apps):

| Package | Lines containing Chinese (rough, incl. comments and prompts) |
|---|---|
| `app-ppt` | 1238 |
| `app-analytics` | 1115 |
| `app-video` | 906 |
| `app-design` | 327 |
| `app-general` | 314 |

P1 therefore **does not** attempt full coverage; it covers "what the user sees first": workspace title / empty state / primary button / settings section labels. The rest converges over time.

---

## 5. The third axis: AI output language

The conversation compactor in `packages/apps/app-analytics/src/server/index.ts` is the typical hard-coded case: "compress the conversation history below into a Chinese summary (no more than 1200 characters)".

Approach: the locale travels with the request (header `x-ginkgo-locale`); the app appends a language instruction inside `buildSystemPrompt` according to the locale, and non-interactive prompts such as the compactor branch on the locale the same way.

**Default**: AI output language defaults to the interface language; the settings center can override it separately (`ginkgo_output_locale`). Keeping the two decoupled is expressive power this design deliberately preserves.

---

## 6. Phasing and acceptance

| Phase | Content | Size | Acceptance |
|---|---|---|---|
| **P0** | `src/i18n/` skeleton + bilingual host chrome + settings-center language switch | 624 Chinese string literals across 121 files | After toggling, the **component layer** of chat stream / sidebar / settings center is bilingual (`src/components/**/*.tsx` has zero bare Chinese); `pnpm verify` green; `i18n-contract` guard live. **Hook-level user-visible copy (toasts) is out of P0 scope — see §7.3** |
| **P1** | `messages` contract + projection registration + `runtime.locale` + built-in apps' "first screen" | 6 field kinds + 5 apps' first screens | Third-party old packages still work (zero-migration regression case) |
| **P2** | Server-side locale propagation + prompt language injection + output-language switch | 5 app prompts + the compactor | AI output language matches expectations under both Chinese and English UI |
| **P3** | A new chapter in the integration guide + a checklist item "does it ship en entries" | Docs | — |

**P0 is batched by "surface"**, each mergeable on its own, with unmigrated surfaces falling back to Chinese:

1. Settings center (including the language switch itself)
2. Layout skeleton / sidebar / header bar
3. Chat stream (messages, input box, empty state)
4. Datasource panel
5. Artifact workbench / dashboard container

### Hidden migration costs (acknowledge them up front)

- **Test assertions**: existing tests hard-code a lot of Chinese (`ChatDashboard.test.tsx` and others); migrating a surface means updating that surface's assertions in the same change;
- **JSX text nodes**: `<p>copy</p>` cannot be detected by lint; it can only be closed out by hand during migration;
- **Separate comments from literals**: lines in the host containing Chinese total `3057`; after removing pure comment lines `1211` remain, of which `624` are machine-checkable Chinese string literals — that is the bulk of the real migration, and JSX text nodes still need manual closure.

---

## 7. Guards and tests (aligned with existing practice)

### 7.1 Catalog contract — `src/lib/i18n-contract.test.ts`

1. **Key sets equal in both directions**: `zh` and `en` hold exactly the same keys (tsc already guarantees it; a runtime backstop catches `as any` escapes);
2. **No CJK in English values**: intercepts fake translations produced by pasting Chinese as a placeholder;
3. **Placeholder parity**: `{name}` appears identically in both entries (catches missing interpolation);
4. **No empty values**: an entry may not be an empty string.

### 7.2 Interface-copy guard — `src/lib/i18n-guard.test.ts`

Scans `src/components/**/*.tsx` and **forbids bare Chinese**. Line-level heuristics:

- pure comment lines and multi-line `{/* … */}` blocks are skipped — keeping comments in Chinese is established convention;
- trailing comments (`return; // note`) and `console.*` diagnostics are skipped — they never reach the UI;
- any other line containing CJK fails, reporting `file:line` plus the offending text.

Genuine exceptions (e.g. default data written into persisted config) must be registered in the
test's `ALLOWED_EXACT` list **with a written reason** — exceptions are signed off, not silently granted.

> Why a guard test rather than an eslint rule: this repo already locks the theme contract
> (`theme-contract`), the UI contract (`ui-contract`), and architectural boundaries
> (`architecture-guards`) with the same shape. A guard test can express exemptions
> ("comments / diagnostics / persisted data") precisely, which an eslint selector cannot,
> and its failure message can state the fix directly.

The migration discipline is **migrate first, then lock**: the guard is switched on once all five
P0 surfaces are migrated, instead of sitting permanently red — a red line that is expected to be
red is not a red line.

### 7.3 Known gap: hook-level user-visible copy (deferred to P1)

`i18n-guard` only scans `src/components/**/*.tsx`. User-visible copy **outside** that scope still
exists and must be treated as a P1 debt, not as "done":

- `src/hooks/useDashboardActions.ts`, `src/hooks/useChatSessionController.ts` and other `"use client"`
  hooks still contain **40 hardcoded-Chinese `toast("…")` literals** (canvas pinning, refresh, pause
  generation…), which stay Chinese under an English UI;
- those hooks are called by components, so **a green guard does not mean a bilingual app**.

Close-out options (pick one for P1): move toast copy into the dictionary and use `t()` inside the
hook (the hook must also subscribe via `useLocale`, otherwise it will not re-render on switch), or
widen `i18n-guard` to `src/hooks|src/lib` with an explicit exemption table for prompts and
diagnostics. Until then, "P0 complete" in this document means **component layer only**.

---

## 8. Rejected option and the conditions that would overturn it

### 8.1 Rejected: next-intl + `[locale]` route segment

| Dimension | Assessment |
|---|---|
| Benefit | Language in the URL, SEO hreflang, ICU plurals — this project needs **none of the three** (single page / local / no plural requirement) |
| Cost | Rework the root layout and every `/api/*` path; **forces plugin packages to depend on a specific i18n library**, breaking "apps own their domain" |
| Verdict | Rejected |

### 8.2 Overturn conditions (re-evaluate if any appears)

1. A **publicly shareable, multilingual landing/marketing page with SEO requirements** is needed → that should be a separate site (the existing VitePress site or a standalone Next app), **not** route segments strapped onto the main app;
2. The product is split into multiple route segments (e.g. a `/s/[sessionId]` share page, standalone `/settings/*` routes);
3. Genuine plural/gender/bidirectional-text requirements appear (entering Arabic, Russian, and similar markets).

---

## 9. Explicitly out of scope (v1)

- No ICU message format (plurals/gender/select);
- No URL language segment or language subdomain;
- No RTL layout mirroring;
- No translation of server-rendered interface copy (the UI is `ssr:false` already);
- No automatic translation pipeline (machine translation entering the catalog must be human-reviewed; not part of this design);
- Docs-site entries and product entries are **not shared** (VitePress owns the docs site; the product owns `src/i18n/`).

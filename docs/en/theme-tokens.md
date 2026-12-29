# Theme Token System and Migration Mapping

## Where the Source of Truth Lives

| Layer | File | Responsibility |
|---|---|---|
| **Contract (single source of truth)** | `packages/ginkgo-components/src/styles/theme.css` | All color / motion / glow tokens, light & dark sets + **print paper theme**, keyframes. **Pure CSS, zero Tailwind dependency** |
| **Tailwind adapter layer** | `packages/ginkgo-components/src/styles/tailwind.css` | Registers tokens into the Tailwind namespaces (`@theme inline`), producing class names such as `bg-brand-solid`, `duration-panel`, `shadow-glow-gold` |
| **Host assembly** | `src/app/globals.css` | Assembly only: `@import`s the two files above + `@custom-variant dark` + print export + scrollbar and other shell-specific styles. **Contains no color literals** |

> Why the contract doesn't live in the host: app packages (`packages/apps/*`) and capability packages (`packages/ginkgo-components`) both consume the same set of semantic tokens, and the dependency direction is "shell → app → capability → protocol". The contract lives in the capability package; the host and the app packages are merely consumers. The VitePress docs site, third-party hosts, and non-React pages can likewise reuse the same skin by directly doing `@import "@ginkgolab/components/styles/theme.css"`.

Business code is **forbidden** from using concrete palette classes like `bg-slate-50` / `text-blue-600` (eslint `no-restricted-syntax` fails directly); always use the token classes from the tables below.

Dark mode follows the system `prefers-color-scheme` (no manual toggle); both the light and dark value sets live in `theme.css`.

---

## How the Direction Was Chosen

The full visual comparison of the three candidate directions (A Jade Ink / B Autumn Gold Emblem / C Gold–Green Symbiosis), the light/dark dual-mode previews, and the motion playground
are on the archived page [Theme Direction Comparison (Chinese)](/design/theme-directions.html) (a review archive, not the current spec).
Direction C was chosen for the final landing, implemented in two steps A→B: swap in the jade structural color first, then layer on the gold signature.

> One-sentence conclusion: **gold must not be the structural color** (light gold on white has a contrast of only ~1.9:1, and it competes with warning for semantics),
> **green must sink to ink-jade depth** (otherwise it reads as ops-dashboard green). Only with this division of labor does the brand language become complete.

## Color Roles: Who Carries What

This is the core convention of the whole theme — **read this section before changing the theme**.

| Role | Hue | Carries | Never used for |
|---|---|---|---|
| **Brand layer `brand`** | Jade (oklch hue 172) | Primary buttons, selected states, focus rings, links, active tabs, primary chart series | Large decorative background fills |
| **Signature layer `gold`** | Autumn gold (oklch hue 78) | Logo, achievement badges, active indicator bar, CTA hover glow, thinking-state shimmer | **Primary button backgrounds, body text, error/warning** |
| **Status layer** | info 245 / success 152 / warning 85 / danger 22 | Alerts, success/failure/warning states, distinguishing datasource types | Interactive emphasis (that's brand's job) |
| **Neutral layer** | Slightly warm graphite (hue 100–170, chroma ≤0.015) | Surfaces, ink colors, borders | Carrying semantics |

Two hard constraints (written here so they don't get "conveniently" broken again next time):

1. **Gold is never a structural color.** Light gold (oklch 74%) has a contrast of only about 1.9:1 on white — it can neither serve as body text nor as a button background with white text. It is used only for badges, gradients, highlights, and glow.
2. **Green must not fluoresce.** Brand jade is fixed at `oklch(42% 0.072 172)` (dark: `oklch(64% 0.072 172)`): lightness must be pressed down to 42% to carry white text (contrast ≈ 7:1), and chroma down to 0.072 so it doesn't read as "ops-dashboard green".

`success` was deliberately moved from emerald (165) to grass green (152), 20° away from jade (172), distinguished by **hue + lightness** together: success is "bright grass green", brand is "deep ink jade".

---

## Neutral Ladder

| Scenario | Token classes |
|---|---|
| App canvas | `bg-surface-page` |
| Cards / sidebars / dialogs | `bg-card` |
| Sunken wells / table headers | `bg-surface-sunken` |
| Subtle hover fill | `bg-surface-subtle` / `hover:bg-muted` |
| Floating layers / progress tracks / tooltip bubbles | `bg-surface-raised` |
| Active tab | `bg-surface-active` |
| Always-dark panels (DevTools etc.) | `bg-surface-inverse text-surface-inverse-foreground` |
| Default border | `border-border` |
| Weaker dividers | `border-border-subtle` |
| Stronger borders / dashed outlines | `border-border-strong` |
| Primary text | `text-foreground` |
| Secondary emphasis | `text-foreground-strong` |
| Secondary descriptions | `text-foreground-subtle` |
| Auxiliary text | `text-muted-foreground` |
| Placeholders / icons / timestamps | `text-foreground-faint` |
| Focus ring | `focus:ring-ring` |

## Brand Layer (Jade)

| Tier | Class | Typical usage |
|---|---|---|
| Soft background | `bg-brand-soft` | Selected row background |
| Soft background hover | `hover:bg-brand-soft-hover` | |
| Soft background strong | `bg-brand-soft-strong` | Badges, callout blocks |
| Border | `border-brand-border` | |
| Strong border | `border-brand-border-strong` | Focused inputs, current-item outline |
| Text | `text-brand-fg` | Links, active text, icons |
| Strong text | `text-brand-fg-strong` | |
| Solid | `bg-brand-solid` | **Primary buttons, send key** |
| Solid hover | `hover:bg-brand-solid-hover` | |
| On-solid text | `text-brand-on-solid` | Paired with solid backgrounds |
| Continuous scale | `bg-brand-scale-1..4` | Heatmaps |

## Signature Layer (Autumn Gold)

| Tier | Class | Typical usage |
|---|---|---|
| Soft background | `bg-gold-soft` | Achievement badge background |
| Border | `border-gold-border` | Badge outlines, thinking-state badges |
| Text | `text-gold-fg` | Achievement text (deep amber gold, readable on white) |
| Solid | `bg-gold-solid` | Active indicator dots, mini markers |
| On-solid text | `text-gold-on-solid` | |
| Continuous scale | `bg-gold-scale-1..4` | Medal tiers |

Gold currently has only **three** real consumers, and that is deliberate: the active indicator bar (session selection), the thinking-state shimmer, and gold-medal badges (`rank-1` aliases directly to gold).
Before adding a new gold usage, ask: is it a "signature", or just "wanting to add some color"?

## Status Colors

Ten tiers per hue (using `info` as the example — just swap the prefix): `*-soft` / `*-soft-hover` / `*-soft-strong` / `*-border` / `*-border-strong` / `*-fg` / `*-fg-strong` / `*-solid` / `*-solid-hover` / `*-on-solid`.

Hue prefixes: `info` (gray-blue, **for pure informational alerts only**), `success` (grass green), `warning` (amber), `danger` (brick red), `indigo` / `sky` / `violet` (distinguishing colors such as datasource types).

**Text on solid backgrounds always pairs with `*-on-solid`; `text-white` is forbidden** (enforced by `src/lib/ui-contract.test.ts`; black surfaces `bg-black` / `bg-surface-inverse` are exempt). on-solid values adapt across both light and dark sets:
`brand` auto-flips between white text in light and dark text in dark mode; `success` / `warning` use dark text in both modes (solid backgrounds at 58–64% lightness can't hold white text — light warning with white text is only 3.70:1);
`danger` / `info` keep white text in both modes (≥4.5:1). Run `src/lib/theme-contrast.test.ts` to verify whenever you adjust solid-background lightness.

> **Migration note**: historically `info` was borrowed as the interactive emphasis color (the send key, active tabs, selected items, and links all used it). After the direction was set, all of those positions went back to `brand`; `info` is reserved for genuinely neutral informational alerts (e.g. the `info` type of `Toaster`). Use `brand-*` directly for new interactive emphasis.

## Competitive Ranking / Tier Scales (Rank Tiers)

| Tier | soft | border | fg | solid |
|---|---|---|---|---|
| Rank 1 / gold medal (`rank-1`) | `bg-rank-1-soft` | `border-rank-1-border` | `text-rank-1-fg` | `bg-rank-1-solid` |
| Rank 2 / silver medal (`rank-2`) | `bg-rank-2-soft` | `border-rank-2-border` | `text-rank-2-fg` | `bg-rank-2-solid` |
| Rank 3 / bronze medal (`rank-3`) | `bg-rank-3-soft` | `border-rank-3-border` | `text-rank-3-fg` | `bg-rank-3-solid` |

`rank-1` is an **alias** of `gold` (`--rank-1-*: var(--gold-*)`) — the gold medal IS gold;
no second copy is stored in the palette. Changing gold changes the gold medal.

## Chart Palette

`--chart-1` through `--chart-6` (same values in light and dark); chart components read them via CSS variables, and hardcoding hex values is forbidden.

The sequence is **jade → indigo ink → autumn gold → moss green → brick red → cool cyan-gray**: cool (1/2) alternating with warm (3/5), keeping all 6 series distinguishable even in grayscale printing.

---

## Motion System

The whole site has only four duration tiers and two easings. **Never write bare ms values in components** (`src/lib/ui-contract.test.ts` blocks numeric tiers like `duration-150`).

| token | Value | Tailwind class | Where it's used |
|---|---|---|---|
| `--dur-1` | 120ms | `duration-quick` | Press scale, checkmarks, toggles |
| `--dur-2` | 200ms | `duration-base` | Hover background/border/text color |
| `--dur-3` | 280ms | `duration-panel` | Card panel entrance, slider movement, expand/collapse |
| `--dur-4` | 460ms | `duration-brand` | Brand-level slow transitions (one-off ceremonial moments such as leaf-vein growth and first-screen sequences) |
| `--motion-ease-out-quint` | `cubic-bezier(.22,1,.36,1)` | `ease-out-quint` | All movement and exits |
| `--motion-ease-inout` | `cubic-bezier(.4,0,.2,1)` | `ease-inout` | Two-way transitions: sliders, light sweeps, color round-trips |

The default for a bare `transition` (without a duration) has been calibrated to **200ms + quintic**, so writing `transition-colors` in a component is already within the system — no need to sprinkle `duration-*` everywhere.

### Ready-Made Motion Classes

| Class | Effect |
|---|---|
| `animate-surface-appear` | Card/message/popover entrance: translateY 6px + scale .993 → 1, 280ms |
| `animate-sheen` | Thinking-state shimmer: a gold light band sweeps diagonally over 2.1s (just apply it to a pill/bar) |
| `stream-caret` | Streaming text caret: steps and blinks at 1.05s, brand jade |

### Glow (adds light directly, no layout change)

| Class | token | Current consumers |
|---|---|---|
| `glow-brand` / `shadow-glow-brand` | `--glow-brand` | Primary CTA hover, send key |
| `glow-gold` / `shadow-glow-gold` | `--glow-gold` | Leaderboard gold-medal badges |

All glows are written with `oklch(... / alpha)` and follow the theme color automatically — **hardcoding `rgba(0,0,0,.2)` in components is forbidden**.
`logo-glow` is derived with `color-mix(in oklch, var(--gold-solid) 22%, transparent)` and likewise does not hardcode the gold.

> **Keep only tiers with consumers.** The previous version offered a strong tier and `--glow-focus`, both long unused;
> they were removed following "don't generalize before the third use case" — add them back when needed; don't pre-ship an idle API.

Under `prefers-reduced-motion: reduce`, all site animations/transitions are clamped to 0.01ms; this is already handled as a fallback in `theme.css`.

---

## Elevation & z-index

### Shadow ladder

`theme.css` defines five shadow tiers (light/dark pairs: dark surfaces swallow shadows, so each tier is deepened), and the `tailwind.css` adaptation layer **overrides Tailwind's default** `shadow-xs..xl` — writing `shadow-md` in a component consumes the token. To restyle shadows globally (e.g. brand-tinted overlay shadows in dark mode), change theme.css only:

| token | used by |
|---|---|
| `--shadow-elev-xs` | light elements: input/textarea/switch thumb |
| `--shadow-elev-sm` | small hover-lift cards |
| `--shadow-elev-md` | self-drawn overlay panels (select/dropdown/popover) |
| `--shadow-elev-lg` | toast |
| `--shadow-elev-xl` | modals (dialog/dialog-plain/drawer) |

Glows (`--glow-*`) are not part of the shadow ladder — they are signature-layer "add light" with different semantics.

### z-index tiers (three tiers, no bare numbers)

| token | value | used by |
|---|---|---|
| `--z-panel` | 20 | in-place overlay panels (select/dropdown-menu/popover) |
| `--z-modal` | 50 | modal layer (dialog/dialog-plain/drawer portals & overlays); **portaled popovers also belong here** (select-radix/tooltip content mounts to body via Portal, must stack above modals) |
| `--z-toast` | 60 | Toaster (floats above modals) |

Rule of thumb: **in-place panel → panel; anything portaled to body → modal** (a portal escapes its host stacking context and needs the modal tier to overlay modals).

Components must write `z-[var(--z-panel)]` form (the `ui-contract` guard blocks bare numbers). New tiers go into this table first, then get consumed — never invent a fourth tier inside a component.

### Focus ring (two widths, single color source)

The color source is uniformly `--ring` (brand focus jade): standard controls (input/checkbox/switch/button) use `focus-visible:ring-3 focus-visible:ring-ring/50`; small controls and triggers (h-7 select trigger, dropdown/popover/pagination/accordion rows) use `focus-visible:ring-2 focus-visible:ring-ring/50`. The `ring-brand-fg/*` bypass is blocked by the guard — don't add more.

---

## Micro Font-Size Tiers (Typography)

The site has only two micro font-size tiers; **writing `text-[Npx]` fixed values is forbidden** — px doesn't scale with the user's browser font size,
and <10px is below the desktop text floor (enforced by `src/lib/ui-contract.test.ts`):

| Token class | Value | Where it's used |
|---|---|---|
| `text-2xs` | 0.625rem (10px) | Badges, metadata (timestamps/message counts/model counts) — the text floor |
| `text-11` | 0.6875rem (11px) | Existing density tier; px→rem unit conversion only |

Visual de-emphasis below 10px is expressed by **lowering contrast** (`text-foreground-faint` starts at 4.5:1),
not by shrinking the font size.

---

## How App Packages Use the Theme (and How to Reskin)

App packages **don't need to import anything** — colors are runtime custom properties, naturally inherited from the host. Three extension paths, lightest to heaviest:

### A. Cascade Override (Local Reskin)

Override tokens on any container; the subtree inherits automatically:

```tsx
<div style={{ "--brand-solid": "oklch(52% 0.12 265)" } as React.CSSProperties}>
  …every bg-brand-solid in this subtree changes
</div>
```

### B. Accent Aliases (Recommended for App Packages)

App packages depend only on the `--app-accent-*` layer and never bind directly to `brand`:

```tsx
<div data-app-accent="gold">   {/* or info | violet | danger */}
  <button className="bg-app-accent text-app-accent-fg">Primary action</button>
  <span className="text-app-accent-text">Link</span>
</div>
```

Available aliases: `app-accent` / `-hover` / `-fg` / `-soft` / `-soft-hover` / `-border` / `-text`.

### C. Whole-Theme Replacement (Third-Party Hosts)

Just override `:root` after importing the contract — no need to change a single line of `theme.css`. The contract is pure runtime variables and takes no part in build-time computation.

---

## Migration Mapping (old hardcoding → tokens)

| Old pattern (light / dark) | Token class |
|---|---|
| `bg-slate-50 dark:bg-slate-950` (canvas) | `bg-surface-page` |
| `bg-white dark:bg-slate-900` | `bg-card` |
| `bg-slate-50 dark:bg-slate-950` (inputs/sunken wells) | `bg-surface-sunken` |
| `bg-white dark:bg-slate-950` (active tab) | `bg-surface-active` |
| `bg-slate-100 dark:bg-slate-800` | `bg-muted` / `hover:bg-muted` |
| `bg-slate-200 dark:bg-slate-700` | `bg-surface-raised` |
| `bg-slate-950 text-slate-100` (always-dark panels) | `bg-surface-inverse text-surface-inverse-foreground` |
| `border-slate-200 dark:border-slate-800` | `border-border` |
| `border-slate-100 dark:border-slate-800` | `border-border-subtle` |
| `border-slate-300 dark:border-slate-700` | `border-border-strong` |
| `text-slate-900 dark:text-slate-100` | `text-foreground` |
| `text-slate-800 dark:text-slate-200` | `text-foreground-strong` |
| `text-slate-700/600 dark:text-slate-300` | `text-foreground-subtle` |
| `text-slate-500 dark:text-slate-400` | `text-muted-foreground` |
| `text-slate-400 dark:text-slate-500/600` | `text-foreground-faint` |
| `bg-blue-600 hover:bg-blue-700 text-white` (primary button) | `bg-brand-solid hover:bg-brand-solid-hover text-brand-on-solid` |
| `bg-blue-50 dark:bg-blue-950/40` | `bg-info-soft` (use `bg-brand-soft` if it's interactive emphasis) |
| `text-blue-600 dark:text-blue-400` | `text-info-fg` (use `text-brand-fg` if it's interactive emphasis) |
| `focus:ring-blue-500` | `focus:ring-ring` |

## Print Export

Print / PDF export uses **another set of token values**, living in the `@media print` block of `theme.css` (not the host):
paper is always light and text is pressed one step darker overall (grayscale and inkjet lose light colors); colors are driven by `--paper-bg / --paper-fg / --paper-border`.

The host `globals.css` `@media print` handles layout only: releasing height constraints, keeping only the target dashboard, and preventing cross-page breaks.

> Why this boundary is enforced: this token reset used to live in the host and was **missed** during a theme migration,
> leaving print output on the previous version's cold-gray palette the whole time. `src/lib/theme-contract.test.ts` now asserts
> **zero color literals** in host CSS (print block included), so this kind of drift can't happen again.

There are currently three theme-related guards (always on under `pnpm test`):

| Guard | What it blocks |
|---|---|
| `theme-contract.test.ts` | Contract structure: zero color literals in the host, both light and dark sets, app-package color consumption paths |
| `theme-contrast.test.ts` | Token contrast regression: 34 light/dark text/surface combinations at ≥4.5:1 (exact oklch→WCAG conversion; token changes are validated instantly) |
| `ui-contract.test.ts` | Source scan: no `text-white` on semantic solid backgrounds, no fixed <10px font sizes, no bare ms durations (black surfaces exempt) |

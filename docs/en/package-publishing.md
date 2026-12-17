# Package Publishing Manual (Route B: the release dependency chain)

> Status: **publish-ready refactoring completed with consumer smoke tests** (2026-11). One license decision still needs your confirmation before the first public release (see §6).

## 1. Release Scope & Order

Everything uses the **`@ginkgolab`** scope. Packages form a dependency DAG with four layers and **must be published layer by layer** (upper layers can't install until lower ones are out):

> **Why not `@ginkgo`**: an npm scope is the "organization/username" — globally unique and non-claimable. The name `ginkgo` is already registered (no published packages under `@ginkgo`; it's an organization-name squat), so we use `@ginkgolab`. If the scope ever needs to change, `node scripts/set-scope.mjs @<new-scope>` renames everything in one command (package names + imports + docs), followed by `rm -rf .next && pnpm install && pnpm verify`. Re-scoping already-published packages requires deprecating the old names and changing every consumer's imports — expensive, so decide before the first release.

```
Layer 1 (no internal dependencies)
  @ginkgolab/app-sdk      @ginkgolab/models      @ginkgolab/chart-spec      @ginkgolab/datasources
        │                    │                                          │
Layer 2 ├─ @ginkgolab/components (depends on chart-spec)                        │
        └─ @ginkgolab/harness-core (depends on models)                          │
Layer 3    @ginkgolab/sandbox (depends on harness-core)                         │
           @ginkgolab/llm (depends on app-sdk + harness-core)                   │
           @ginkgolab/diagram (depends on app-sdk / harness-core / ai / zod)    │
           @ginkgolab/web (web fetching & browsing, used by General Assistant)  │
Layer 4    @ginkgolab/app-analytics (depends on app-sdk / chart-spec / components / datasources)
           @ginkgolab/app-design (depends on app-sdk / harness-core / sandbox)
           @ginkgolab/app-ppt (depends on app-sdk / components / diagram / harness-core / sandbox / pptxgenjs / zod;
             npm distribution sample: root export "." is the install definition, clientEntry points to the IIFE plugin entry)
           @ginkgolab/app-video (depends on app-sdk / harness-core / sandbox)
Layer 5    @ginkgolab/cli (assembled standalone runtime)
```

`@ginkgolab/app-general` remains out of release scope (`private: true`); when needed, follow the same pattern.

## 2. Release Form (per-package conventions)

| Item | Convention |
| --- | --- |
| Dev-time exports | `exports` → `./src/*.ts` (the repo never depends on dist; a fresh clone can run verify directly) |
| Release-time exports | `publishConfig` → `./dist/*.js` (applies to `pnpm pack` / `pnpm publish`; **npm ignores it**) |
| Bundling | `tsup`, `format: esm`, `dts: true`, `platform: node`, `target: node22` |
| External deps | Everything `external` (including `@ginkgolab/*`) — no inlining |
| Server/client boundary | Client entries get a `"use client"` banner; server entries (`./server`, `./manifest`) do not |
| Root entry | The two app packages **do not publish** a root entry (they inline client components); servers use `./manifest` / `./server`, the full app definition (client contract data + slot components) uses `./definition`, pure UI uses `./client` |
| Code splitting | Multi-entry server packages enable `splitting`: harness-core `.js` went from 1226KB to 466KB (shared deps no longer inlined per entry) |
| engines | `node >= 22.12` (`@ginkgolab/datasources` depends on `node:sqlite`, still experimental in Node 22) |

## 2.1 Seed files are templates only (never local data or credentials)

Everything under `packages/ginkgo-cli/seeds/*.json` ships in the tarball and is copied into
`$GINKGO_HOME/config/` on first run, so it may only hold empty templates:

| File | Allowed content |
| --- | --- |
| `datasources.json` | `{"sources": []}` |
| `mcp-servers.json` | `[]` |
| `certified-queries.json` | `[]` |
| `cross-source-map.json` | `{"mappings": []}` (the comment may stay) |
| `apps.json` | seeded entries only (projected by `pnpm cli:assemble` from `config/apps.json`) |

Incident (2026-12): `assemble-cli` used to copy the developer's `config/*.json` verbatim into
`seeds/`, so datasource DSNs, an MCP GitLab token and business queries shipped to every new user
(all published 0.1.x–0.2.x releases were affected). Assembly now projects `apps.json` only, and two
guards pin the rule down: `src/lib/cli-seeds-guard.test.ts` (committed templates, runs in
`pnpm test`) and `node scripts/verify-pack.mjs` (what actually lands in the tarball — credential
keys, in-URL passwords, long random strings, non-empty datasources/MCP lists).

Local data belongs in `$GINKGO_HOME/config/` or the repo's `config/` (gitignored) — never `seeds/`.

## 2.6 App npm Publishing (ginkgo-apps repo, since 0.4.2)

The extracted apps (analytics/ppt/video/design) publish to the npm registry
formally, **decoupled from the platform release** (independent tags, versions,
and workflow):

- **Trigger**: a tag push `app-<name>-v<version>` (e.g. `app-analytics-v0.4.5`)
  in the ginkgo-apps repo → `release.yml` publishes that app;
- **Publish form**: the app `build` tail produces a `publish/` staging dir
  (`package.json` + `dist/`) — npm does not apply publishConfig (exports
  rewriting is pnpm-only), so the publish form is carried by the build; the
  tarball unpacks to the host installer layout contract (`dist/` subdir). See
  app-integration-guide §4.11.1;
- **Compat declaration**: the app manifest `engines.platform` is anchored to
  `PLATFORM_APP_API_VERSION` (currently `0.3.0`) — declare `>=0.3.0 <0.5.0`;
  declaring the platform npm version (e.g. `>=0.4.1`) is correctly rejected by
  the compat gate;
- **Secret**: configure `NPM_TOKEN` in the ginkgo-apps repo (automation token
  with @ginkgolab publish rights);
- **Install loop**: after publishing, install via the app center or
  `POST /api/apps/install` with `@ginkgolab/app-<name>@<version>` — compat gate
  (engines + clientAbi) → npm resolve/fetch → runtime provisioning →
  registration. CLI ≥0.4.2 carries the install-loop fixes (resolve
  prefer-offline / @types filtering); older CLIs should run
  `npm cache clean --force` before installing new apps;
- **Known pitfall**: large-package publishes have an "accepted ≠ visible" delay
  (validating: minutes to hours, worst case 9 hours) — the CI ✅ is a real
  acceptance, not visibility; a version stuck in staged makes republishing fail
  with E409 — bump the patch number to bypass (0.4.1→0.4.2 field-tested).

## 3. Release: CI Is the Main Path (tag it)

```bash
# 1) Bump versions in lockstep (15 packages must share one version; the tag must match it)
pnpm pkg:bump patch          # or minor / major / an explicit version like 0.1.2
#    The script: asserts versions are consistent → batch-writes → reads back to verify
#    If a previous batch-write was interrupted (half old, half new), it refuses and suggests:
#      node scripts/bump-version.mjs <target-version> --force
# 2) Run the full pre-flight locally
pnpm verify
pnpm -r --filter "./packages/**" run build
pnpm pkg:verify        # packaging check: private/license/engines/whether export files exist
pnpm pkg:smoke         # simulate a real consumer install + import with local tarballs

# 3) Tag and push — triggers .github/workflows/publish.yml
git tag -a v0.1.1 -m "v0.1.1"
git push origin v0.1.1
```

The CI pipeline (`.github/workflows/publish.yml`) runs in order: tag/version consistency → npm credentials → `pnpm verify` → build → packaging check → local artifact smoke → **layered publishing** → post-publish reinstall-from-registry smoke.

- **Idempotent**: `scripts/publish-packages.mjs` skips existing versions — just re-run the same tag after a failure;
- **Required secret**: repo Settings → Secrets → `NPM_TOKEN` (granular token, Read and write + `@ginkgolab` scope);
- To enable npm provenance: add `--provenance` to the publish step's script and declare `permissions: id-token: write`.

## 3.1 Manual Publishing (without CI)

```bash
node scripts/publish-packages.mjs --dry-run   # preview the plan first
node scripts/publish-packages.mjs             # publish by layer for real (skips existing versions)
node scripts/smoke-published.mjs --version 0.1.1
```

## 3.2 Pre-publish Validation Detail (already covered by scripts)

```bash
# 1) Full gates
pnpm verify

# 2) Per-package build + pack, inspect the release manifest
pnpm --filter @ginkgolab/app-sdk build
pnpm --filter @ginkgolab/app-sdk pack --pack-destination /tmp/pk
tar -xzOf /tmp/pk/*.tgz package/package.json | jq '.main, .exports'

# 3) Consumer smoke (the only step that proves "what shipped actually works")
mkdir -p /tmp/consumer && cd /tmp/consumer && npm init -y
npm i /tmp/pk/*.tgz react@19 react-dom@19
node -e 'await import("@ginkgolab/app-analytics/manifest"); await import("@ginkgolab/app-analytics/server")'
```

The smoke must cover 5 things: every package on the chain is importable, every subpath export exists, `./server` executes, the root entry is sealed (`ERR_PACKAGE_PATH_NOT_EXPORTED`), and `node:sqlite` loads.

## 4. Publish Commands

```bash
# Layer 1 (parallelizable)
pnpm --filter @ginkgolab/app-sdk  publish --access public --no-git-checks
pnpm --filter @ginkgolab/models     publish --access public --no-git-checks
pnpm --filter @ginkgolab/chart-spec publish --access public --no-git-checks
pnpm --filter @ginkgolab/datasources publish --access public --no-git-checks

# Layer 2
pnpm --filter @ginkgolab/components   publish --access public --no-git-checks
pnpm --filter @ginkgolab/harness-core publish --access public --no-git-checks

# Layer 3
pnpm --filter @ginkgolab/sandbox publish --access public --no-git-checks
pnpm --filter @ginkgolab/llm     publish --access public --no-git-checks

# Layer 4
pnpm --filter @ginkgolab/app-analytics publish --access public --no-git-checks
pnpm --filter @ginkgolab/app-design    publish --access public --no-git-checks
```

**You must use `pnpm publish`, not `npm publish`**: npm does not rewrite `workspace:*` (verified `EUNSUPPORTEDPROTOCOL`), nor does it apply the `publishConfig` `main`/`exports` overrides.

## 5. Known Trade-offs

1. **The `node:sqlite` artifact fix**: esbuild rewrites `node:sqlite` to bare `"sqlite"`; the datasources tsup `onSuccess` performs a fix **with an assertion** (throws if the pattern isn't found — never silently ships a broken package). Source stays on standard static imports — switching to `createRequire` makes the in-repo Next build fail with `Unsupported external type Url for commonjs reference`.
2. **No root entry published**: an app package's root entry inlines client slot components, so it can only be a client artifact; the release form exposes explicit subpaths only, preventing consumers from triggering RSC boundary errors via accidental server-side imports.
3. **`node:sqlite` is experimental**: Node 22 prints an ExperimentalWarning — expected.
4. **`./definition` is a client artifact**: it contains slot components with the `"use client"` banner. When a server only needs the manifest/runtime capabilities, use `./manifest` / `./server` — never import `./definition`.
5. **Versions must move in lockstep**: 15 packages share one version number; `release-version.mjs` enforces it. The single source of truth for the manifest is `scripts/published-packages.mjs` (shared by bump / release validation / packaging check / publishing; the flat order derives from the DAG layers) — **adding a published package changes only this one file**. We once missed app-ppt because four scripts each hardcoded their own list, letting a version drift silently pass the CI tag gate. Moving to changesets later would allow independent versions, but requires adjusting the script and pipeline together.
6. **Plugin-form artifacts must self-contain critical runtime dependencies**: tsup makes package.json `dependencies` **auto-external** (removing entries from the `external` array alone has no effect; set `noExternal` explicitly). npm-install-form apps (like app-ppt) inline schema-construction dependencies (zod) and UI runtimes without exception — the consumer's plugins-directory dependency tree may drift from the manifest (e.g. zod@3 installed), and external deps would resolve to the old version at runtime and crash module-top-level registration (openui's assertV4Schema refuses to load). Rule of thumb: **data crossing bundles is consumed duck-typed → inline; runtimes explicitly injected by the host (react etc.) → external + shim**.

## 6. License: MIT (landed)

The repo root and all 10 published package directories each carry a `LICENSE` (MIT, `Copyright (c) 2026 Ginkgo contributors`); every package's `license` field is `"MIT"`, and the README ends with a licensing note.

- Tarballs include `LICENSE` (npm/pnpm automatically include a LICENSE in the package directory — no `files` whitelist entry needed);
- To change the copyright holder or year, edit the root `LICENSE` and sync it into the 15 package directories (`cp LICENSE <pkg>/`);
- MIT requires "including the copyright and permission notice in all copies of the software" — shipping `LICENSE` in each package exists for exactly that.

## 7. After Publishing

- Re-run the §3 smoke from a clean environment with `npm i @ginkgolab/app-analytics`;
- Versions are irreversible: only `npm deprecate`, or unpublish within 24h — so §3 must never be skipped;
- Future releases should adopt changesets for multi-package version coordination;
- **The plugins directory is host-managed** (the install snapshot lives in per-app private trees
  `<storage root>/plugins/apps/<enc>/` — package, deps, declarations, and the resolve index are all inside
  that app's tree; the flat `plugins/node_modules` layer was retired by the stage-3b migration and only
  returns under the `GINKGO_PLUGINS_LAYOUT=flat` emergency fallback; npm never builds this tree):
  hand-overwriting package artifacts inside it (e.g. `cp dist` after a local rebuild) gets restored from the
  registry per the app's per-app declaration on the next install. To debug new builds of an install-form app
  locally, use the "bump → publish → reinstall" flow; boot-time snapshot drift is repaired by the host's
  self-heal (targeted reinstall, see packageManager) guarded by the cross-process `withPluginsDirLock`.
- **The runtime flat root equals the host's resolved direct-dependency versions** (`scripts/assemble-cli.mjs`):
  the plugins installer treats the runtime as "the platform version" **only for contract-whitelisted packages**
  (CONTRACT ∪ HEAVY, when the major version matches the resolution), so `runtime/node_modules`' flat root must
  match what the host itself resolved for the repo-root `dependencies`; other versions of the same package are
  materialized per dependency edge into the consumer's private `node_modules`. Canonical case: `react`
  (platform pins 19.x; an app declaring ^17 fails the major-version gate and downloads from the registry into
  its own per-app tree instead of silently taking the runtime version). Non-whitelisted dependencies never take
  part in this comparison (always registry-downloaded, per-app version independence). Assembly has a
  **post-install assertion**: a flat root that disagrees with the host aborts the build.

## 8. Troubleshooting

| Symptom | Cause | Handling |
| --- | --- | --- |
| `ERR_PNPM_OTP_NON_INTERACTIVE` / `EOTP` | The account enables auth-and-writes 2FA; CI cannot type an OTP interactively | Use a Granular Access Token with **Bypass 2FA** as `NPM_TOKEN` (see below) |
| `EOTP` only locally | The OTP from the same publish session timed out | Reuse the same OTP across consecutive publishes (~30s window) or switch to a bypass token |
| `EPUBLISHCONFLICT` / version exists | Re-running the same tag | The script skips existing versions — just re-run |
| `npm i` fails with `ETARGET`/`E404` after publishing | Registry propagation delay | Already handled: `smoke-published.mjs` polls with the **tarball direct-link HEAD 200** as the readiness signal (up to **300s** by default, adjustable via `SMOKE_WAIT_TIMEOUT_MS`) until every pending package is visible before installing (manifest in `scripts/published-packages.mjs`). Do not use `npm view` — during validating it sees nothing and misreads "not published" |
| Post-publish smoke times out, but the publish step shows ✅ | npm validating/propagation incomplete (measured: normal packages ~4 minutes; the large `@ginkgolab/cli` v0.1.4 took **58 minutes** to become visible; meanwhile packument shows no new version, `time.modified` doesn't move, unpkg/jsdelivr 404 too — all normal) | **Not a failed release**. Once the tarball direct link returns 200: re-run the same workflow (idempotent, skips published versions) or run `node scripts/smoke-published.mjs --version <ver>` locally. Do not re-publish during validating — `exists()` won't find it and will publish again, creating a fake failure |
| `private: true` refuses to publish | The private field was left in | `pnpm pkg:verify` catches it early |

### 2FA and CI Publishing

With npm auth-and-writes enabled, manual publishing works, but **CI cannot type an OTP**. Two correct fixes:

1. **Granular Token with Bypass 2FA** (recommended, smallest change)
   npmjs.com → Access Tokens → Granular Access Token → Read and write + `@ginkgolab` scope
   → check **"Bypass two-factor authentication"** → replace the repo secret `NPM_TOKEN`.
2. **Trusted Publishing (OIDC, tokenless)**
   Bind the GitHub repo and workflow in the npm package settings; CI publishes directly with `id-token: write`, no secrets needed. Requires a newer npm CLI and per-package (or per-org) setup — worth migrating once the package count stabilizes.

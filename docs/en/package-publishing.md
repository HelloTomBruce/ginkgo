# Package Publishing Manual (Independent Versions / Changesets)

> Status: switched to **independent per-package versions** in 2026-12. Changesets drives versioning; the Release workflow publishes only the pending set.
> Sources of truth: `scripts/published-packages.mjs` (package list / layers / embedding edges) and
> `scripts/lib/release-graph.mjs` (per-package tags / closure / release plan).
> Background & migration record: [package-independent-versioning-plan.md](../package-independent-versioning-plan.md) (Chinese).

> Migration note: already-published 0.9.1 artifacts still carry the old exact internal pins; `workspace:^` takes effect for each package on its next changeset release. No one-off full re-release is required.

## 1. Release Scope & Order

Everything uses the **`@ginkgolab`** scope. The 13 publishable packages form a 5-layer dependency DAG. A release
still runs in topological order (lower layers publish first), but package versions are independent — **no more lockstep**.

```
Layer 1 (no internal dependencies)
  @ginkgolab/app-sdk  @ginkgolab/app-build  @ginkgolab/models  @ginkgolab/datasources
Layer 2
  @ginkgolab/components  @ginkgolab/harness-core
Layer 3
  @ginkgolab/sandbox  @ginkgolab/skills  @ginkgolab/llm  @ginkgolab/diagram  @ginkgolab/web
Layer 4
  @ginkgolab/app-kit (inlines browser)
Layer 5
  @ginkgolab/cli (full aggregate: standalone runtime + seeds + templates)
```

**Private packages (not published to npm)**: `@ginkgolab/browser` (inlined into `app-kit`) and
`@ginkgolab/app-general` (CLI seed app). Changesets still versions them, but they get no release tags.

> **Why not `@ginkgo`**: an npm scope is the "organization/username" — globally unique. `ginkgo` is already taken, so
> we use `@ginkgolab`. `node scripts/set-scope.mjs @<new-scope>` renames the scope; re-scoping published packages requires
> deprecating the old names and updating every consumer's imports.

Notes:

- Add/remove packages only in `scripts/published-packages.mjs` (manifest, layers, and `EMBEDS`). The guards in
  `src/lib/release-guards.test.ts` reject unregistered packages and undeclared internal protocol.
- Internal runtime dependencies use `workspace:^`; `pnpm publish` rewrites them to `^x.y.z` (`devDependencies` stay
  `workspace:*`). `pnpm pkg:verify` fails if a packed manifest leaks `workspace:` or an internal range does not satisfy
  the current version.

## 2. Release Form (per-package conventions)

| Item | Convention |
| --- | --- |
| Dev-time exports | `exports` → `./src/*.ts` (the repo never depends on dist; a fresh clone can run verify directly) |
| Release-time exports | `publishConfig` → `./dist/*.js` (applies to `pnpm pack` / `pnpm publish`; **npm ignores it**) |
| Bundling | `tsup`, `format: esm`, `dts: true`, `platform: node`, `target: node22` |
| External deps | Library packages stay `external`; app server/install entries are the exception: inline `@ginkgolab/*`, zod, ai via `noExternal` with a createRequire banner (self-contained; banner and noExternal come as a pair) |
| Server/client boundary | Client entries get a `"use client"` banner; server entries (`./server`, `./manifest`) do not |
| Root entry | This repo has no publishable app packages; `app-general` is a private seed. External apps' install-root convention is documented in app-integration-guide |
| Code splitting | Multi-entry server packages enable `splitting` (shared deps no longer inlined per entry) |
| engines | `node >= 22.12` (`@ginkgolab/datasources` depends on `node:sqlite`, still experimental in Node 22) |

## 2.1 Seed files are templates only (never local data or credentials)

Everything under `packages/ginkgo-cli/seeds/*.json` ships in the tarball and is copied into `$GINKGO_HOME/config/`
on first run, so it may only hold empty templates:

| File | Allowed content |
| --- | --- |
| `datasources.json` | `{"sources": []}` |
| `mcp-servers.json` | `[]` |
| `certified-queries.json` | `[]` |
| `cross-source-map.json` | `{"mappings": []}` (the comment may stay) |
| `apps.json` | seeded entries only (projected by `pnpm cli:assemble` from `config/apps.json`) |

Incident (2026-12): `assemble-cli` used to copy the developer's `config/*.json` verbatim into `seeds/`, shipping
datasource DSNs, MCP tokens, and business queries to every new user's storage root. Assembly now projects `apps.json`
only and keeps the other files empty. `src/lib/cli-seeds-guard.test.ts` guards committed templates, and
`node scripts/verify-pack.mjs` guards what actually lands in the tarball (credential keys, in-URL passwords, long
random strings, non-empty datasource/MCP lists).

Local data belongs in `$GINKGO_HOME/config/` or the repo's `config/` (gitignored) — never `seeds/`.

## 2.2 Seed app and embedding relations

- `app-general` is the private seed app. `pnpm cli:assemble` packs it via `pnpm pack` into
  `packages/ginkgo-cli/seeds/apps/`; `manifest.json` records version + sha256, and the CLI first-run installer is
  idempotent by version.
- `browser` is inlined into `app-kit`'s dist via tsup `noExternal`; it is not published separately.
- The CLI is a **full aggregate**: runtime (platform packages), seeds (`app-general`), and templates
  (`app-build/template`) all ship with the CLI. Any platform package content change must therefore bump the CLI.

Containers must be released together with their embedded content; the edges live in `EMBEDS`:

| Container | Embedded content | Why |
| --- | --- | --- |
| `@ginkgolab/app-kit` | `@ginkgolab/browser` | tsup inlining |
| `@ginkgolab/app-general` | app-sdk / app-kit / models / components / web / diagram / sandbox / skills / harness-core / browser | server/install inlining + client IIFE inlining + manifest ranges |
| `@ginkgolab/cli` | the other 12 publishable packages + app-general + browser | standalone runtime + seeds + templates |

- **Automatic at version time**: `scripts/version-packages.mjs` reads `changeset status`, computes the transitive closure
  over `EMBEDS`, and adds patch changesets for missing containers (authors do not hand-write container changesets).
- **Checked at publish time**: `scripts/release-plan.mjs` computes the pending set from package tags and verifies that
  published containers (the CLI) are in the pending set.
- **Private package drift check**: `release-plan` also compares current private package versions with the versions recorded
  in the latest CLI tag; if a private package changed while the CLI is not pending, it fails (prevents bypassing the version script).
- Private packages get no tags; their versions advance with containers (`privatePackages.version: true`). No Changesets
  `fixed`/`linked` groups are used.

## 2.3 External app npm publishing

Extracted apps (analytics / ppt / video / design, etc.) are published from the `ginkgo-apps` repo with **independent
tags, versions, and workflows**, decoupled from the platform. They install via the app center / `POST /api/apps/install`
(compat gate: `engines.platform` + `clientAbi` → npm resolve/fetch → runtime provisioning → registration). That repo
configures its own `NPM_TOKEN`. The npm "accepted ≠ visible" delay also applies to those packages.

## 3. Versioning and release flow

### 3.1 Daily changes: write a changeset

```bash
pnpm changeset            # interactively pick affected packages, bump type, and summary
pnpm changeset status -v  # preview the release plan
```

- During 0.x, mark breaking changes as **minor** and say `BREAKING:` in the summary; reserve `major` for 1.0.0. The version
  script rejects major changesets on 0.x packages (unless `--allow-0x-major` is passed explicitly).
- Purely internal changes can use an empty changeset (`pnpm changeset --empty`).
- Changing a package that is inlined/tagged into a container does not require a container changeset; version time adds it
  automatically (see §2.2).
- Private packages (`browser`, `app-general`) can appear in changesets too; they enter the Version PR but are not published.

### 3.2 Merge to main: Version Packages PR

On push to `main`, `.github/workflows/publish.yml` first runs the `version` job:

- `changesets/action@v2.2.0` receives only `version-script: pnpm release:version` and **no `publish-script`**; with no
  changesets the action is a no-op;
- `scripts/version-packages.mjs` enforces the 0.x guard, adds missing container patch changesets, then runs
  `changeset version`;
- the action creates/updates the "Version Packages" PR (versions, CHANGELOGs, internal ranges only — no publish).

### 3.3 Merge the Version PR: publish the pending set

After the Version PR is merged, the Release workflow's `publish` job recomputes from a clean `main` checkout:

1. `node scripts/release-plan.mjs --json`: compute the pending set from package tags (packages without a tag for their
   current version) and validate the CLI aggregate closure;
2. build all workspace packages and run `pnpm verify` (lint / typecheck / test / next build, same gates as CI, so publishing cannot race ahead of tests); **only when the CLI is pending** additionally run `assemble-cli` + `cli:smoke`; validation/publishing still covers only the pending set;
3. `verify-pack --only <pending>` (add the `app-general` seed when the CLI is pending) → `smoke-published --from-pack --only <pending>` (also pass `--include-seeds` when the CLI is pending);
4. `publish-packages --push-tags` publishes in topological order; if the registry already has the version, skip publishing
   and just add the tag;
5. create/push the package tag `@ginkgolab/<pkg>@<version>` on success; the public tarball-direct-link check only warns.

> The old unified `vX.Y.Z` tag flow is **retired**; historical tags stay. `workflow_dispatch` can re-run release on `main`
> (idempotent).

### 3.4 Command cheat sheet

```bash
pnpm changeset                              # write a changeset
pnpm release:plan                           # show pending set and closure checks
pnpm release:plan --json                 # machine-readable
node scripts/version-packages.mjs --dry-run # preview the version plan without writing files
pnpm release:version                        # used by CI action: guards + container changesets + changeset version
pnpm release:publish --dry-run           # preview what would be published (no publish, no tags)
pnpm release:publish --push-tags         # local publish + push package tags (after local verification)
pnpm release:check @ginkgolab/llm@0.10.0    # check that a package tag matches the current version

# Selective validation / smoke
node scripts/verify-pack.mjs --only @ginkgolab/llm,@ginkgolab/cli
node scripts/smoke-published.mjs --from-pack --only @ginkgolab/llm
node scripts/smoke-published.mjs --only @ginkgolab/llm        # verify the current versions on the registry
```

`smoke-published` no longer accepts a unified `--version`; each package is verified against its own `package.json` version.

### 3.5 Local pre-release validation

```bash
pnpm verify
pnpm -r --filter "./packages/**" run build
pnpm pkg:verify                  # full pack validation (workspace: leaks / internal ranges)
pnpm pkg:smoke                   # full local-tarball consumer smoke (including the app-general seed)
# For a partial release:
node scripts/verify-pack.mjs --only @ginkgolab/llm
node scripts/smoke-published.mjs --from-pack --only @ginkgolab/llm
# When the pending set includes the CLI:
pnpm build && node scripts/assemble-cli.mjs && pnpm cli:smoke
```

### 3.6 Manual / emergency publishing

```bash
node scripts/release-plan.mjs          # confirm the pending set
node scripts/publish-packages.mjs --dry-run
# after running the same build, pkg:verify, and smoke checks as CI:
node scripts/publish-packages.mjs --push-tags
```

- **You must use `pnpm publish`** (the scripts call it); `npm publish` does not rewrite `workspace:` or apply
  `publishConfig` exports.
- Do not hand-edit versions outside Changesets; do not delete a tag and republish the same version; do not use
  `changeset tag`/`git-tag` as a release marker (it tags every published package at its current version).
- After a partial failure, re-run: packages already published are skipped by tag/registry and only the rest are processed;
  if a version was published but the tag is missing, the tag is added.

## 4. Versioning policy and coupling

- **No lockstep**: each package has independent semver. A patch/compatible feature release upstream does not force
  downstream republishing.
- **Ranges**: internal dependencies use `workspace:^` → published as `^x.y.z`; downstream manifests declare what they
  accept. When an upstream release falls outside that range, Changesets bumps downstream
  (`updateInternalDependencies: "patch"`), and the suite layer must also satisfy the `EMBEDS` container closure.
- **Release state**: package tags win (`@ginkgolab/<pkg>@<version>`); the registry is only an idempotency fallback. A local
  version lower than an existing tag is rejected.
- **0.x**: breaking changes are minor; major is reserved for 1.0.0 (version-script guard).
- **CLI**: the aggregate distribution; its version must move when its content changes. Decoupling the CLI (fetching
  platform packages from the registry at runtime) is a separate project.

## 5. Known trade-offs

1. **`node:sqlite` artifact fix**: esbuild rewrites `node:sqlite` to bare `"sqlite"`; `datasources` fixes it in tsup's
   `onSuccess` with an assertion. Source keeps standard static imports.
2. **Client/server boundary**: `./definition` and client entries carry `"use client"`; servers should import only
   `./manifest` / `./server`.
3. **Plugin-form artifacts self-contain key runtime dependencies**: tsup auto-externalizes package.json dependencies
   (removing `external` entries is not enough; set `noExternal` explicitly). Rule of thumb: data crossing bundles consumed
   duck-typed → inline; host-injected runtimes (react, etc.) → external + shim.
4. **App release manifests are rewritten from build output**: before publishing an app, `publish-packages.mjs` rewrites
   dependencies to the actual runtime externals and restores the source manifest afterwards; `verify-pack` uses the same
   derivation up front.
5. **CLI aggregate**: the CLI's runtime/seeds/templates are a full aggregate, so any platform package change bumps the CLI.
6. **Action version**: pin `changesets/action@v2.2.0` (there are no floating v1/v2 tags); input names are
   `version-script`/`publish-script`, and it requires `@changesets/cli` v3.

## 6. License: MIT

The repo root, all 13 publishable package directories, and the `app-general` seed directory each contain a `LICENSE`
(MIT, `Copyright (c) 2026 Ginkgo contributors`); every publishable package has `"license": "MIT"`. Tarballs include the
package-local LICENSE automatically.

- To change the copyright holder or year, edit the root `LICENSE` and sync it into each package directory
  (`cp LICENSE <pkg>/`);
- The private `browser` package is not published and does not require its own LICENSE;
- MIT requires including the copyright and permission notice in all copies.

## 7. After publishing

- Use the **tarball direct link returning 200** as the authority:
  `https://registry.npmjs.org/@ginkgolab/<pkg>/-/<pkg>-<ver>.tgz`. During npm validating, packument / `npm view` may be
  invisible for a long time — normal; **do not republish because of it**.
- Versions are immutable: only `npm deprecate` or unpublish within 24h.
- **The plugins directory is host-managed**: install snapshots live in per-app private trees
  `<storage root>/plugins/apps/<enc>/` (package + deps + declarations + resolve index); hand edits are restored from the
  per-app declaration from the registry on the next install/self-heal. To debug a new build of an install-form app, go
  through "change version → publish → reinstall".
- **The runtime flat root equals the host's resolved direct-dependency versions**: `assemble-cli.mjs` checks the
  CONTRACT ∪ HEAVY allowlist; non-allowlisted dependencies are fetched from the registry per app. Assembly has a
  post-install version-consistency assertion.
- `app-general` ships inside the CLI seeds; its version bump causes the CLI to repack the seed tarball. `browser` is
  inlined into `app-kit`; changes must bump `app-kit` (the version step adds the container changeset automatically).

## 8. Troubleshooting

| Symptom | Cause | Handling |
| --- | --- | --- |
| `ERR_PNPM_OTP_NON_INTERACTIVE` / `EOTP` | Account enables auth-and-writes 2FA; CI cannot enter an OTP | Use a Granular Access Token with **Bypass 2FA** (below) |
| `EOTP` only locally | OTP expires within the same publish session | Reuse the same OTP (~30s window) or use a bypass token |
| `EPUBLISHCONFLICT` / version exists | Re-running the same version | The script skips by registry/tag and adds the tag; do not republish |
| `npm i` fails with `ETARGET`/`E404` after publish | npm validating / propagation delay | Wait for the tarball direct link 200; `smoke-published` waits on HEAD 200 by default (`SMOKE_WAIT_TIMEOUT_MS`) |
| Post-publish smoke times out but publish shows ✅ | npm validating not finished (large packages can take hours) | **Not a failure**. Wait for direct-link 200, re-run the workflow (idempotent) or run `node scripts/smoke-published.mjs --only <name>`; do not republish |
| `release:plan` reports an embedding container is not being released | Container version did not move with its content | Add the changeset and regenerate the Version PR; version time adds container patches automatically |
| `release:plan` reports "behind an existing tag" | Local version is lower than a published tag | Do not roll back; align package.json with the tag |
| `0.x package major changeset` | Breaking change marked major on 0.x | Use minor with `BREAKING:`; only use `--allow-0x-major` for 1.0.0 |
| Package tag exists but the version is not on the registry | Tag created by mistake / publish failed | Verify and delete the wrong tag, then re-run; the publish script is idempotent by registry |
| `workspace:` leak / invalid internal range | Broken pack path or dependency edit | Run `node scripts/verify-pack.mjs --only <pkg>`; publish must go through pnpm |
| Old `vX.Y.Z` trigger fails | Unified-tag flow is retired | Use Changesets + package tags; `release:check` reports this explicitly |

### 2FA and CI publishing

With npm auth-and-writes enabled, CI cannot type an OTP. Two correct fixes:

1. **Granular Token with Bypass 2FA** (recommended): npmjs.com → Access Tokens → Granular Access Token → Read and write
   + `@ginkgolab` scope → check "Bypass two-factor authentication" → replace the repo secret `NPM_TOKEN`.
2. **Trusted Publishing (OIDC, tokenless)**: bind the GitHub repo and workflow in the npm package settings and let CI
   publish with `id-token: write`. Requires a newer npm CLI; worth migrating once the package count is stable.

# Environment Variables

All variables are optional — configuration in the in-page **Settings** takes priority (stored in browser localStorage).

## LLM Access

| Variable | Description | Default |
| --- | --- | --- |
| `OPENAI_API_KEY` / `LLM_API_KEY` | LLM API key | none |
| `OPENAI_BASE_URL` / `LLM_BASE_URL` | OpenAI-compatible endpoint | `https://api.openai.com/v1` |
| `OPENAI_MODEL` / `LLM_MODEL` | Model name | `gpt-4o-mini` |

## Task Circuit Breaking & Budget

| Variable | Description | Default |
| --- | --- | --- |
| `LLM_TASK_TIMEOUT_MS` | Wall-clock cap per task (auto-abort on timeout) | 600000 (clamped 30s–60min) |
| `LLM_TASK_TOKEN_BUDGET` | Cumulative token budget **per run** (exceeded → `budget_exhausted` terminal state and abort). **Enabled by default since B3-2**: model context window × 2 (clamped 10k–5M); an explicit >0 value overrides the default (same clamping); **explicit ≤0 disables it** (restores the old "unlimited" behavior). ⚠️ Counting is per-run: resuming after `budget_exhausted` starts a new run with a fresh budget (each manual resume grants a new allowance); cross-run per-task accumulation is a registered follow-up | window × 2 (clamped 10k–5M) |
| `LLM_MAX_CONCURRENT_TASKS` | Process-level cap on concurrently running tasks (over-limit returns 429) | 8 (clamped 1–64) |
| `LLM_TOOL_OUTPUT_MAX_BYTES` | Byte cap on a single tool result entering model context (head/tail-preserving truncation) | 32768 (clamped 4KB–1MB) |
| `LLM_TOOL_TIMEOUT_MS` | Unified tool execution timeout fallback (applies only to tools without their own timeout; on timeout raises `ToolTimeoutError` which is converged into a tool failure visible to the model). Invalid / non-positive values are treated as unset and fall back to the default | 90000 (clamped 5s–10min) |
| `LLM_TOOL_APPROVAL` (alias `HARNESS_TOOL_APPROVAL`) | Tool approval gate enforcement tier (A1 front-blocking): explicit `off` bypasses the gate (local-dev friction switch; bypass emits `TOOL_APPROVAL_DISABLED` telemetry); any other value / unset = enforced | enforce |
| `HARNESS_MCP_ENV_PASSTHROUGH` | **High-risk emergency switch**: MCP stdio child-process env defaults to whitelist scoping (host API keys etc. never enter child processes); explicit `1` restores full passthrough (only for temporary use when the whitelist breaks an existing self-built server; prefer the `env` field in `mcp-servers.json` for out-of-whitelist dependencies) | 0 (whitelist scoping) |
| `LLM_TIER_B_KEY` | **Eval-only** (Tier B real-model eval, `pnpm eval:tier-b`): dedicated eval key — never reuse `OPENAI_API_KEY`, so CI environments cannot accidentally trigger costly runs; unset → the eval auto-skips (`pnpm test` stays green) | (unset = skip) |
| `LLM_TIER_B_MODEL` | Eval-only: model under test (defaults to the handler's default model) | (unset = default model) |
| `LLM_TIER_B_BASE_URL` | Eval-only: override the eval endpoint (e.g. Zhipu/Kimi gateways; defaults to the handler's default endpoint) | (unset = default endpoint) |
| `LLM_TIER_B_ENABLED` | Eval-only: **second switch** (explicit `1` required to really run) — prevents dev machines with an exported key from accidentally triggering real-model calls via `pnpm test` | (unset = structural validation only) |
| `LLM_TIER_B_BUDGET` | Eval-only: token budget for one eval run (remaining cases skip once exceeded; read by the eval script itself, not by harness config) | (unset = unlimited) |
| `LLM_MAX_OUTPUT_TOKENS` | Output token cap per step | 16384 (clamped 1024–1000000) |
| `LLM_MAX_STEPS` | Global step circuit-breaking cap | execute 50 / plan 25 (clamped 1–150) |
| `LLM_BUILD_MAX_STEPS` | Independent step budget for execute/build mode | 50 |
| `LLM_PLAN_MAX_STEPS` | Independent step budget for plan mode | 25 |

| `LLM_TENANT_TOKEN_LIMIT` | Tenant token quota (accumulated across tasks; unset = zero enforcement). **Soft cap**: accounted per completed task; in-flight usage is not reserved | none |
| `LLM_EXECUTE_MAX_STEPS` | Legacy name for execute mode, equivalent to `LLM_BUILD_MAX_STEPS` (kept for compatibility) | 50 |

::: tip Deployment advice
For single-user local use, the token budget defaults to window × 2 (B3-2); **for multi-user or public deployments, set `LLM_TASK_TOKEN_BUDGET` explicitly** (e.g. `600000`), forming a three-gate cost guardrail together with `LLM_TASK_TIMEOUT_MS` and `LLM_MAX_CONCURRENT_TASKS`.
:::

## Task Storage & Multi-Instance

| Variable | Description | Default |
| --- | --- | --- |
| `LLM_TASK_STORE` | Task store backend: `memory` / `file` / `redis` | `memory` |
| `LLM_TASK_STORE_DIR` | Persistence directory for the `file` backend (**relative to cwd**; prefer an explicit absolute path) | `data/stream-tasks` |
| `REDIS_URL` | Required when `LLM_TASK_STORE=redis` (e.g. `redis://localhost:6379`) | none |
| `LLM_INSTANCE_ID` | Instance identity (telemetry / multi-instance provenance) | `hostname:pid` |
| `HARNESS_FINOPS_STORAGE_PATH` | FinOps cost-ledger ndjson file path (legacy alias `LLM_COST_STORE_PATH`); its parent directory also serves as the pricing-table root (`<dir>/config/model-pricing.json`). Always set an explicit persistent path for multi-replica / container deployments | none (cwd fallback: `data/cost-ledger.ndjson`) |
| `HARNESS_*` | Layered configuration surface for the capability package (streaming, circuit breaking, MCP, telemetry, graph orchestration — ~40 variables, plus `LLM_*` compatibility aliases); full list in `packages/ginkgo-harness-core/src/config/envLoader.ts` | — |

> For multi-instance deployments read the [LLM Harness multi-instance guide](../llm-harness-multi-instance) — its "required" items are not optional.

## Model Resilience & Fallback

| Variable | Description | Default |
| --- | --- | --- |
| `HARNESS_RESILIENCE_MAX_RETRIES` | Max retries per model call (exponential backoff, 0 disables) | see `resilience.ts` defaults |
| `HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS` | Per-request model timeout (ms) | see `resilience.ts` defaults |
| `HARNESS_RESILIENCE_FALLBACK_MODELS` | Fallback model chain, JSON array (e.g. `["gpt-4o-mini","claude-3-5-haiku"]`); a same-named field in the request body takes priority | none |
| `LLM_MAX_RETRIES` **@deprecated** | Legacy alias, still honored; equivalent to `HARNESS_RESILIENCE_MAX_RETRIES` | see `resilience.ts` defaults |
| `LLM_REQUEST_TIMEOUT_MS` **@deprecated** | Legacy alias, still honored; equivalent to `HARNESS_RESILIENCE_REQUEST_TIMEOUT_MS` | see `resilience.ts` defaults |
| `LLM_FALLBACK_MODELS` **@deprecated** | Legacy alias, still honored; equivalent to `HARNESS_RESILIENCE_FALLBACK_MODELS` (sibling legacy `HARNESS_FALLBACK_MODELS` also honored) | none |
| `LLM_TOKENIZER` | Set to `tiktoken` to load a real tokenizer via the `model-tokenizer.json` mapping (otherwise heuristic estimation) | off |

> For the resilience variables above, the **request body takes priority over environment variables** (overridable per request). The legacy `LLM_*` names remain honored for compatibility; new deployments should use `HARNESS_RESILIENCE_*`. **Migration note**: `*_FALLBACK_MODELS` accepts a JSON array as the standard format (e.g. `["gpt-4o-mini","claude-3-5-haiku"]`); the comma-separated (CSV) form is **deprecated** — still parsed for existing deployments with a deprecation warning — please migrate to a JSON array.

## App-Specific Variables

| Variable | Description | Default |
| --- | --- | --- |
| `CLAUDE_DESIGN_PORT` | Port for the Design Studio (design) `claude-design` board service | decided by the CLI |
| `CLAUDE_DS_PORT` | Port for the design `claude-design-system` service | decided by the CLI |

> These two belong to the **design app's** domain configuration; the platform layer is unaware of them. Other apps should own similar variables in their own `server.healthCheck` / configuration.
>
> Evaluation-internal only: `LLM_TIER_B_BUDGET` (Tier B evaluation budget), `OPENAI_API_AUTH_TOKEN` (test stub) — no need to set these in normal deployments.

## Data Sources

| Variable | Description | Default |
| --- | --- | --- |
| `PGUSER` / `PGHOST` / `PGDATABASE` / `PGPASSWORD` / `PGPORT` | Analytics DB connection (missing tables are auto-created with sample data) | local `ginkgo_analytics` database |
| Dynamic DB sources | Choose from dbType: postgres / mysql / sqlite / clickhouse, configured in **Settings → Data sources**, all dual read-only protected | — |
| GitLab MCP Endpoint / Token | Configured in page **Settings**, stored in browser localStorage | `http://127.0.0.1:5002/mcp` |

The ZenTao data source relies on a locally logged-in `zentao` CLI (`zentao mcp --read-only`) — no extra configuration.

## Deployment Auth

| Variable | Description | Default |
| --- | --- | --- |
| `GINKGO_API_AUTH_TOKEN` | API auth token for deployment mode; once set, all `/api/*` calls must carry `Authorization: Bearer <token>` | none |

## App installation & reproducibility

| Variable | Description | Default |
| --- | --- | --- |
| `GINKGO_ALLOW_APP_INSTALL` | Allow installing apps from UI/API (executes code from the package — high risk) | off |
| `GINKGO_APP_INSTALL_TOKEN` | Dedicated token for the install endpoint (used with the flag above) | none |
| `GINKGO_APP_INSTALL_FROZEN` | When `1`, an install is **refused** if the freshly resolved dependency versions differ from the app's per-app resolve index (`plugins/apps/<enc>/.resolved.json`) (reproducible/audit setups) | off |

Every install records the **versions actually installed** (with integrity and whether they came from the
runtime or the registry) into `<storage root>/plugins/apps/<enc>/.resolved.json` (one per app, inside that
app's per-app private tree). The platform deliberately generates no npm lockfile, so this index is the single
answer to "what did this app actually install?", and the basis for drift detection and frozen installs.
Delete it to let the next install follow the latest resolution.

## Storage Root

Platform data (sessions, dashboards, uploaded files, workspace sandboxes) and configuration (data sources, MCP, app manifests, etc.) live under a single **storage root**, organized into `config/`, `data/`, `plugins/`, `logs/`, `secrets/`.

| Variable | Description | Default |
| --- | --- | --- |
| `GINKGO_HOME` | Absolute path of the storage root (**relocates only if explicitly set**) | see resolution order below |
| `GINKGO_DATA_DIR` | Legacy variable, equivalent to `GINKGO_HOME` (`GINKGO_HOME` wins when both are set) | none |
| `GINKGO_LOCAL_STORAGE` | Set to `1` to **explicitly** place the storage root in the current directory (in-repo dev / self-hosting) | off |

Resolution order (0.3.0 onwards: **no more guessing from directory contents**):

1. `GINKGO_HOME` / `GINKGO_DATA_DIR` explicitly set → use that path;
2. `GINKGO_LOCAL_STORAGE=1` → current directory (`pnpm dev` / `pnpm start` inject it automatically in this repo; the CLI supports `--local`);
3. everything else → `~/.ginkgo` (Windows falls back to `%USERPROFILE%\.ginkgo`).

> **0.3.0 breaking change**: older versions implicitly kept the current directory whenever `./data` or `./config`
> existed, which produced **two storage roots** (`ginkgo start` → `~/.ginkgo`, plain `next start` → cwd). Placing
> data in cwd must now be declared explicitly; startup logs offer a migration hint when legacy layout is detected.

### Secrets (`secrets/`)

Datasource connection strings, MCP tokens and similar sensitive fields are **not written into `config/`**; they live
under `<storage root>/secrets/<group>/<id>.json`:

- `config/datasources.json` keeps only a `secretRef` (e.g. `datasources/psql`), so the config is safe to back up or paste into an issue;
- `config/mcp-servers.json` carries no `headers` (the token is in `secrets/mcp/<id>.json`);
- directories are `0700`, files `0600` (best effort where POSIX modes are unavailable); a `.env` that is too permissive is tightened to `0600` at CLI startup with a warning;
- the first start after upgrading performs a one-off, idempotent migration of inline credentials into `secrets/` (the log reports how many entries moved).

::: warning Migrating existing data
The platform **never migrates automatically**. If `./data`/`./config` still exist locally after setting `GINKGO_HOME`, startup logs warn and a migration helper is offered:

```bash
GINKGO_HOME=~/.ginkgo pnpm storage:migrate --dry-run   # preview what it would do
GINKGO_HOME=~/.ginkgo pnpm storage:migrate             # copy and verify
```

It only **copies** — it never overwrites or deletes the source directory; after verifying data integrity, delete the old directory manually.
:::

`GINKGO_RESOLVED_HOME` is injected automatically by the platform at startup (so capability and app packages align on the same storage root) and generally **does not need to be set manually**.

## Maintaining Config via Env Files (CLI launch form)

`@ginkgolab/cli` launches the Next.js standalone runtime, whose `server.js` does **not** load `.env`; the launcher reads and injects it itself before forking, so placing a config file under the **storage root** persists across restarts:

| Location | Description |
| --- | --- |
| `<storage root>/.env` (default `~/.ginkgo/.env`) | Loaded by default; follows `--home` / `GINKGO_HOME` |
| `GINKGO_ENV_FILE` | Point at a different file |
| `ginkgo start --env <path>` | Explicit CLI path (highest priority) |

```bash
# Inspect the current path, loaded variable names, and a copyable template
ginkgo config

# Write a value that persists (example: enable app install)
echo 'GINKGO_ALLOW_APP_INSTALL=1' >> ~/.ginkgo/.env
ginkgo
```

Syntax is the common dotenv subset: `KEY=VALUE`, `export KEY=VALUE`, `#` comments, values wrapped in single/double quotes; a trailing `#` is **not** treated as a comment (tokens containing `#` are not truncated).

::: tip Priority
**Same-named variables set explicitly in the shell win**; the file only fills gaps (matching Next.js / dotenv conventions).
So temporary overrides can be `GINKGO_ALLOW_APP_INSTALL=0 ginkgo` without editing the file.
:::

Changes to the file require **restarting the service** to take effect (env vars are read at process start).

## App Installation (High-Risk Capability)

App installation downloads the package from the registry and `import()`s third-party code — equivalent to executing arbitrary code on the host — so it is **disabled by default**.

| Variable | Description | Default |
| --- | --- | --- |
| `GINKGO_ALLOW_APP_INSTALL` | Set to `1` to enable `POST /api/apps/install`; the endpoint returns 403 otherwise | off |
| `GINKGO_APP_INSTALL_TOKEN` | Dedicated token for the install endpoint; requests must carry the `x-ginkgo-install-token` header | none |
| `GINKGO_ALLOW_LOCAL_APP_PACKAGE` | Set to `1` to allow installing from local tarballs (`file:` / absolute-path `.tgz`) | off |

## Local dev links (dev-link, high risk)

`ginkgo dev` / `ginkgo link` let the platform load **built artifacts from an external app directory** — equivalent to executing arbitrary local code on this machine. It only takes effect when explicitly enabled; plain `ginkgo` / `ginkgo start` ignores local links entirely.

| Variable | Description | Default |
| --- | --- | --- |
| `GINKGO_DEV_APPS` | Injected automatically by `ginkgo dev` (set to `1` to read link config and load external apps); you normally never set it by hand | off |
| `GINKGO_DEV_APP_PATHS` | Temporary links injected by `ginkgo dev <dir>` (JSON string array); when set (even to an empty array), the persisted `config/dev-apps.json` links are ignored | none |

Persistent links live in `<storage root>/config/dev-apps.json` (managed via `ginkgo link/unlink/links`). Enable/disable/uninstall/install operations on dev-linked apps are rejected by the platform APIs and managed from the CLI.

::: warning Read this for shared/public environments
`GINKGO_API_AUTH_TOKEN` is **unset by default** (local single-machine mode allows everything), and the install endpoint's blast radius far exceeds other write endpoints. When deploying to a shared environment, always set `GINKGO_ALLOW_APP_INSTALL=1` + `GINKGO_APP_INSTALL_TOKEN` together.
:::

Even with installation enabled, three built-in constraints remain: the package name must match `@scope/name[@semver]` (path traversal and bare names rejected); built-in app ids cannot be overridden by dynamic packages; packages declaring `permissions` stay disabled until the permissions are confirmed in the UI (unmapped tools are never mounted).

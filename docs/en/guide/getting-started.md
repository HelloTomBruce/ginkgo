# Getting Started

## Requirements

- **Node.js** ≥ 22.12 (`@ginkgolab/datasources` relies on the built-in `node:sqlite`; vitest 5 also requires 22.12+)
- **pnpm** ≥ 10
- An API key from any LLM provider (DeepSeek / OpenAI / Anthropic / Zhipu / Kimi and 20+ presets to choose from)

## Install & Run

```bash
git clone git@github.com:HelloTomBruce/ginkgo.git
cd ginkgo
pnpm install
pnpm dev        # http://localhost:3006
```

Once the page opens, click **Settings** in the top-right corner:

1. Pick a built-in provider preset (or add a custom endpoint);
2. Paste your API key (the **Test connection** probe verifies it in one click);
3. Choose a default model, save, and start chatting.

You can also pre-provision credentials via environment variables (see [Environment variables](/en/guide/environment-variables)).

## Built-in Apps

The platform ships with three standard apps, switchable at the top of the sidebar:

| App | Capabilities |
| --- | --- |
| **Data Analyst (analytics)** | Ask in natural language; the LLM orchestrates multiple data sources and streams interactive dashboards (KPI cards, funnels, heatmaps, radars, budget simulators — 24 components) |
| **Design Studio (design)** | Responsive visual boards for multiple viewports, a Design System Token overview, and style compliance audits |
| **General Assistant (general)** | Sandbox atomic tools (read/edit/write/bash) + the ArtifactViewer workbench |

New apps plug in with zero host changes — see the [Integration Guide](/en/app-integration-guide).

## Data Source Configuration

Structured data sources are configured in **Settings → Data sources** (or written to `config/datasources.json`):

- **Five dbTypes**: postgres / mysql / sqlite / clickhouse / duckdb, all with dual read-only protection (lexical guard + engine-level read-only);
- **GitLab**: configure an MCP endpoint and token in page settings (stored in browser localStorage);
- **ZenTao**: relies on a locally logged-in `zentao` CLI (`zentao mcp --read-only`), no extra setup;
- **Files**: drop in CSV / Excel and query them as DuckDB.

Cross-source joins are driven by the `mappings` in `config/cross-source-map.json` — when a mapping exists and both sides are active, the cross-source tools, prompt rules, and welcome message claims switch on together.

## Common Commands

```bash
pnpm dev          # dev server (port 3006)
pnpm lint         # ESLint (includes theme token guards)
pnpm typecheck    # TypeScript type check
pnpm test         # full Vitest suite
pnpm build        # production build
pnpm verify       # all four gates chained (run before committing)
pnpm dev:clean    # clear .next then start (for stale Turbopack caches)
pnpm pkg:verify   # packaging check (before releasing)
pnpm docs:dev     # preview this docs site locally
```

## Next Steps

- [Foundation architecture](/en/guide/architecture) — understand the L0–L4 layers and dependency direction
- [Five foundation principles](/en/guide/principles) — the design constitution that governs all new code
- [Integration Guide](/en/app-integration-guide) — build your first app package

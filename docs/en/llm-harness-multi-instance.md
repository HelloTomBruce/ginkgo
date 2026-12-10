# LLM Harness Multi-Instance Deployment Guide (WS-8)

> Applies to: harness-maturity-v2 and later. This is the **mandatory ops document** for multi-instance deployment:
> any configuration marked "required" must not be skipped, or task state becomes inconsistent across replicas.

## 1. Topology

```text
                ┌────────────── LB (no sticky sessions needed) ──────────────┐
                │                                                             │
        ┌───────▼───────┐                             ┌───────▼───────┐
        │  Next instance A  │                             │  Next instance B  │
        │  owner: task X │                             │               │
        │  reader loop   │                             │               │
        └───────┬───────┘                             └───────┬───────┘
                │                                             │
        ┌───────▼─────────────────────────────────────────────▼───────┐
        │                          Redis                              │
        └─────────────────────────────────────────────────────────────┘
```

Core semantics:

- **Owner model**: the instance that creates a task holds the provider reader loop, the AbortController, the watchdog, and the lease heartbeat; chunks are pushed to local subscribers while being written to Redis (list append + channel publish).
- **Any replica can serve a reconnect**: the reconnect protocol is "subscribe to the channel first, then read the list replay, deduplicate by chunk sequence number (seq)" — chunks published between subscription and list read exist on both sides; after seq deduplication **nothing is lost and nothing is doubled**. The LB needs no sticky sessions.
- **Cross-replica abort**: any instance receiving a stop broadcasts on the `harness:control` channel; the owner instance listens, triggers its local AbortController, and cancels the upstream reader (billing stops).
- **Leases & orphan reaping**: the owner renews immediately after registering a task (cold-start window), then refreshes every TTL/3; any instance's sweeper (±20% jitter for de-synchronization) marks a running task honestly as `error: owner_lost` and broadcasts subscriber shutdown when the lease is missing and owner liveness cannot be proven. **No task takeover/migration**: the provider stream is dead — pretending it can resume is a lie.
- **Distributed admission**: the `harness:running` set replaces in-process counting; sweepers reconcile and evict lease-missing members, and admission slots are released automatically.

## 2. Required Configuration

```bash
LLM_TASK_STORE=redis          # Required: enables the Redis backend
REDIS_URL=redis://host:6379   # Required: redis mode fails fast in the factory without this
LLM_INSTANCE_ID=              # Recommended: a stable, unique instance id (default hostname:pid;
                              # container hostnames change across restarts — prefer injecting the pod name)
LLM_LEASE_TTL_MS=15000        # Optional: lease TTL (heartbeat = TTL/3)
LLM_SWEEP_INTERVAL_MS=30000   # Optional: sweep interval (±20% jitter)
LLM_TASK_TIMEOUT_MS=600000    # Optional: per-task watchdog (existing)
```

**Mandatory: the app-layer sessionStore must switch to shared storage too.** The harness's in-flight task state (the part this guide covers) is only half of session state; session context metadata (token anchors, summary cache, pendingPlan) is injected via `SessionContextStore`, whose default implementation is in-process / local files (app layer `src/lib/sessionStore`). In multi-instance deployment it must be replaced with shared storage (Redis hash / database), or token anchors and plan artifacts diverge across replicas — context-compaction decisions drift and plan→execute handoffs get lost. This is part of deployment acceptance, not a suggestion.

Dependency form: `ioredis` is **peer optional** — single-process deployments (`LLM_TASK_STORE=memory|file`) are unaffected without it; redis mode requires `ioredis` in the target process and fails with a clear error including install instructions if missing.

## 3. Redis Key Conventions

| Key | Type | Purpose | TTL |
|---|---|---|---|
| `harness:task:{sessionKey}` | hash | snapshot metadata (status/ownerInstanceId/…) | running 10min (heartbeat-renewed); terminal 30s |
| `harness:task:{sessionKey}:chunks` | list | base64 chunks (the RPUSH return value is the seq) | same as above |
| `harness:chan:{sessionKey}` | pub/sub | live chunks `{t:"c",s,d}` and terminal close `{t:"e",st,m}` | — |
| `harness:control` | pub/sub | abort broadcast `{k,r}` (single channel) | — |
| `harness:lease:{sessionKey}` | string | owner instanceId | leaseTtlMs |
| `harness:running` | set | distributed admission count | — |

`sessionKey = {tenantId}:{sessionId}` (WS-10 tenant namespace; default tenant `anon`).

Implementation constraint: only basic commands are used (hash/list/set/string/pubsub/TTL), **no Lua** — minimizing the behavioral diff surface against ioredis-mock (the CI contract test).

## 4. Local Verification with docker-compose

The repo-root `docker-compose.yml` provides a redis + dual-replica topology. Verification checklist:

1. `docker compose up -d redis` → redis ready.
2. The two replicas listen on 3006/3007, both injected with `LLM_TASK_STORE=redis`,
   `REDIS_URL=redis://redis:6379`, and distinct `LLM_INSTANCE_ID`s.
3. **Reconnect without stickiness**: start an analysis on replica A → kill A's frontend connection mid-stream → request replica B's `POST /api/analyze?reconnect=1` with the same sessionId → full replay + continuation to the terminal state.
4. **Cross-replica stop**: a task is running on A → send `{"action":"stop","sessionId":…}` to B → A's provider side stops billing (telemetry `abort` event appears in A's logs).
5. **Orphan reaping**: a task is running on A → `docker compose kill app-a` (simulated crash) → wait `LLM_LEASE_TTL_MS + LLM_SWEEP_INTERVAL_MS` → B's logs show `abort reason=timeout`
   → reconnect receives the `owner_lost` error semantics.
6. **Admission slots**: saturate `LLM_MAX_CONCURRENT_TASKS` with concurrent tasks → 429s; kill one replica → wait a sweep period → slots release and new tasks return 200.

## 5. Failure Semantics Reference

| Failure | Behavior |
|---|---|
| Owner crashes | Sweeper marks `owner_lost`; reconnect receives an error; the running slot is released |
| Redis unreachable | New task creation fails (streaming error); local push for in-flight tasks is unaffected, and best-effort state persistence failures record `TASK_STATUS_PERSIST_FAILED` telemetry |
| Terminal-state write fails | Local finalization (timers / subscribers / telemetry) completes normally; the Redis side self-heals via TTL |
| Chunk write fails (e.g. disk full) | Task ends in error state; no unhandled rejection is produced |

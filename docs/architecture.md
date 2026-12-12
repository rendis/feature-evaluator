# Architecture

System design and runtime flow for the Feature Evaluator.

## Overview

The system has two deployable units:

- `server/`: Go 1.26 API built with Gin, PostgreSQL, Redis, and `expr-lang`
- `console/`: React 19 SPA built with Vite, TanStack Router, and TanStack Query

The backend exposes two API surfaces:

- `/features`: native evaluation and admin API
- `/ofrep/v1` and `/features/ofrep/v1`: OpenFeature Remote Evaluation Protocol endpoints

Workspace isolation is applied at request time through the `X-Workspace` header. If the header is absent, the server falls back to the `default` workspace for backward compatibility.

## System Diagram

```mermaid
graph TD
    SDK["Client / Native SDK"] -->|POST /features/eval| GW["Gateway / Edge"]
    OFSDK["OpenFeature SDK"] -->|POST /ofrep/v1/evaluate/flags| GW
    Console["Admin Console<br/>React 19 SPA"] -->|/features/admin/*| GW
    GW --> API["Feature Evaluator API<br/>Go 1.26 + Gin"]
    API --> PG["PostgreSQL<br/>DB: feature_flags"]
    API --> Redis["Redis 7<br/>Cache, Rate Limits, Metrics"]
    API -.->|Optional| Ext["External Validation Endpoints"]
    API -.- Worker["Schedule Worker<br/>30s polling"]
    Worker --> PG
```

## Backend Structure

Core evaluation and admin services use repository interfaces implemented by PostgreSQL and Redis adapters.

```text
handlers -> domain services -> repository interfaces <- storage implementations
```

### Layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| Entry | `cmd/server/main.go` | config loading, DI wiring, graceful shutdown |
| Config | `internal/config/` | env var parsing and defaults via Viper |
| Server | `internal/server/` | route registration and middleware composition |
| Middleware | `internal/server/middleware/` | auth, rate limit, workspace resolution, request pipeline |
| Domain | `internal/domain/` | business rules, service orchestration, and repository interfaces |
| Engine | `internal/engine/` | `expr-lang` compile/cache/evaluate |
| External | `internal/external/` | outbound HTTP validation with circuit breaker |
| Handler | `internal/handler/` | HTTP input, response mapping, and route-specific access checks |
| DTO | `internal/dto/` | request/response types and mappers |
| Storage | `internal/storage/` | PostgreSQL and Redis adapters |
| Errors | `pkg/apierror/` | structured API error responses |

### Domain Packages

| Package | Purpose |
| --- | --- |
| `feature` | features, rules, rollout salt, CRUD |
| `evaluation` | eval orchestration, reasons, bulk/all evaluation |
| `segment` | segment CRUD and membership resolution |
| `pack` | feature bundles and activations |
| `member` | RBAC, roles, permissions, ownership |
| `apikey` | eval and admin API keys |
| `tag` | feature tags |
| `audit` | evaluation error logging |
| `changelog` | immutable admin change history |
| `workspace` | workspace CRUD and request scoping |
| `schedule` | scheduled feature changes and worker |
| `experiment` | experiments, exposures, conversions, stats |
| `metrics` | workspace dashboards, per-feature summaries, and trace persistence |

## Request Pipeline

### Global Middleware

Applied to all requests in this order:

| Order | Middleware | Responsibility |
| --- | --- | --- |
| 1 | `Recovery()` | panic recovery and structured error logging |
| 2 | `RequestID()` | request correlation ID |
| 3 | `BodySizeLimit(1<<20)` | 1 MiB request cap |
| 4 | `Logging()` | request/response logs via `slog` |
| 5 | `CORS()` | origin validation and allowed headers |
| 6 | `TenantExtractor()` | `X-Tenant-ID`, `X-Campus-ID`, `X-Program-ID` |
| 7 | `WorkspaceResolver()` | `X-Workspace` -> request context, fallback `default` |

### Route-Level Middleware

| Routes | Authentication and authorization |
| --- | --- |
| `POST /features/eval`, `/features/eval/bulk`, `/features/eval/active`, and OFREP | Require an active workspace and apply the evaluation rate limiter by client IP. Each feature evaluates its own access policy and configured inbound auth profile against the request. |
| `POST /features/eval/conversions` | Uses the evaluation rate limiter. Accepts either OIDC authentication for an existing workspace member or a workspace-scoped admin API key. Both require `experiments.write`. Conversion cannot claim an empty workspace. |
| Most `/features/admin/*` routes | Require an active workspace and use `AdminAuth`. OIDC JWTs identify a workspace member, whose role determines permissions. Admin API keys are checked in the selected workspace and granted only their assigned permissions. The admin limiter uses the authenticated identity. |
| `/features/admin/workspaces/*` | Uses `WorkspaceReadAuth` to authenticate OIDC identity independently of the selected workspace. Handlers enforce membership, owner, and bootstrap rules for the target workspace. |

Native and OFREP evaluation use the same access policies. `public` permits anonymous evaluation. `optional` permits absent credentials and rejects attempted authentication that fails. `required` requires successful authentication. A feature with a legacy empty policy uses `required`. The inbound profile determines which credentials are read and how to validate them. Saving a public feature clears its profile. Use `optional` with a profile to accept anonymous calls and validate credentials when supplied. OIDC admin identity and feature credentials serve different roles.

## Evaluation Flow

The native and OFREP handlers call the same evaluation service. Workspace-wide listing preloads enabled features and omits unavailable flags. The service authorization gate runs before returning any flag value, including an inactive flag's default.

1. Load the feature configuration for the workspace and determine availability from its enabled state, active window, and environment. An authorized single or explicitly requested flag outside that scope returns an availability reason with its default. If the stored default has the wrong type, the evaluation returns an error.
2. For active features, resolve enabled packs containing the feature, including inherited membership. A matching unexpired tenant, campus, or program activation sets the pack grant. Rules and the simulator expose the resulting `derived.packGranted` and `derived.packs`. A grant by itself leaves the configured default unchanged.
3. Return the trial value when a trial is active and a value is configured. The feature trial takes precedence. Each matching activation can grant a trial until the earlier of the pack's trial deadline and that activation's expiry. If several pack trials apply, use the latest valid end time.
4. For a running experiment and a user ID, select a variant deterministically from the experiment ID and user ID. The service attempts to persist exposure before returning the assignment, with a 250 ms write deadline. A failed exposure write leaves the evaluation result intact and may prevent immediate conversion attribution. Conversions use the persisted exposure to resolve the variant and accept running or completed experiments.
5. Resolve the segment memberships referenced by rules. In priority order, evaluate enabled rules with their segment source bindings and configured outbound API bindings. The first matching expression that passes its rollout returns the rule's value. If no rule applies, return the typed default.

Configuration guides cover [features and rules](flows/features-flow.md) and [pack activations](flows/packs-flow.md).

### Batch Evaluation

- Native `/eval/bulk` evaluates the supplied list with up to 10 workers and preserves request order, including repeated keys.
- Native `/eval/active` and OFREP bulk load enabled features and their attached rules and tags from PostgreSQL. They evaluate the list with up to 20 workers. Native `/eval/active` returns active results. OFREP bulk keeps eligible per-flag errors and omits unavailable and unauthorized flags, including flags whose profile could not be validated.
- Native `/eval/bulk` loads each distinct feature key once per request. Every entry keeps its own context and result. A batch reuses the result of each inbound profile validation within the request. Pack lookup is shared per distinct target, and experiment assignments use one lazy batched PostgreSQL lookup. A single evaluation resolves packs directly from PostgreSQL, so revocation and expiry do not depend on the lifetime of a cached feature. A pack lookup must match both the feature ID and its revision. If another transaction edits the feature or its rules between reads, the affected evaluation fails and can be retried.

### Native Evaluation Reasons

| Reason | Meaning |
| --- | --- |
| `matched_rule` | an enabled rule matched and passed rollout |
| `default_value` | no rule applied |
| `trial_active` | an active trial supplied the value |
| `experiment` | a running experiment supplied the assigned variant |
| `feature_disabled` | feature disabled |
| `not_yet_active` | before `activeFrom` |
| `expired` | after `activeUntil` |
| `environment_mismatch` | current environment outside the feature's scope |
| `unauthorized` | feature access policy denied the request |
| `error` | the evaluation failed |

## OFREP Adapter

`internal/handler/ofrep.go` provides an OFREP-compatible facade over the same evaluation service.

### Context Mapping

Both OFREP endpoints require a nonempty `context.targetingKey`.

- `context.targetingKey` fills `context.user.id` when no nested ID is set
- `tenantId` -> `tenant.id`
- `campusId` -> `campus.id`
- `programId` -> `program.id`
- other flat attributes -> `user.*`, except the reserved top-level `id`
- namespaced fields take precedence over flat attributes. Tenant, campus, and program headers fill gaps.

### OFREP Reason Mapping

| Internal reason | OFREP reason |
| --- | --- |
| `matched_rule`, `trial_active` | `TARGETING_MATCH` |
| `default_value` | `STATIC` |
| `experiment` | `SPLIT` |
| `feature_disabled`, `not_yet_active`, `expired`, `environment_mismatch` | `DISABLED` |
| `rollout_excluded` | `DEFAULT` |
| `error` | `ERROR` |
| other reasons | `UNKNOWN` |

OFREP bulk evaluates the request before computing an `ETag` from the serialized response. A response without per-flag errors uses `Cache-Control: private, no-cache` and returns `304 Not Modified` for a matching `If-None-Match`. A response containing per-flag errors uses `Cache-Control: no-store`.

## Workspace Isolation

PostgreSQL repositories use the workspace from request context. Workspace-owned records include features, segments, packs, members, credentials, schedules, and experiments. Child records inherit scope through their owning entity or carry their own workspace key. Workspace-scoped unique constraints allow the same feature or pack key in different workspaces. The initial migration creates the `default` workspace used when `X-Workspace` is absent.

Redis feature, segment, profile, experiment, and telemetry keys also include the workspace. Tenant, campus, and program IDs are evaluation inputs for targeting within the selected workspace. Admin permissions come from workspace membership or a workspace-scoped admin key. The system CORS policy and the Redis rate-limit counters apply across workspaces. The CORS policy endpoint requires the owner's `security.manage` permission.

## Scheduled Changes

The schedule subsystem consists of:

- `schedule.Service`: validation and CRUD
- `schedule.Worker`: background executor
- PostgreSQL atomic claim via `FOR UPDATE SKIP LOCKED`

Runtime behavior:

- worker interval: 30 seconds
- execution context: scoped to `ScheduledChange.WorkspaceKey`
- multi-instance safety: row claim with `FOR UPDATE SKIP LOCKED`
- executed changes write changelog entries with `Actor: "system:scheduler"` and `ActorType: "system"`

## Caching and Resilience

| Resource | Backend | Behavior |
| --- | --- | --- |
| Feature configuration | Redis and PostgreSQL | Opt-in TTL per feature. A cache hit checks the PostgreSQL revision and current inbound profile reference. The snapshot holds configuration, rules, and tags. |
| Segment membership and records | Redis | Configurable per-segment TTLs. Keys include the active dataset version so an import can switch datasets without reusing results from the previous version. |
| Pack activations | PostgreSQL | Resolves membership, inheritance, and current activation expiry. Reuse is limited to the evaluation request. |
| Running experiment | Redis and PostgreSQL | A single lookup can use an opt-in cached snapshot after verifying the running revision in PostgreSQL. Batch lookups load assignment data directly from PostgreSQL. |
| Compiled expressions | In-memory LRU | Up to 10,000 compiled programs. Unbound rules on a feature evaluation can also reuse the prepared expression environment. |
| Admin OIDC signing keys | In-memory | Ten-minute TTL. A new signing-key ID triggers a shared refresh while known keys remain available within their TTL. Failed refreshes and unresolved keys trigger a short retry cooldown. |
| Custom inbound auth and outbound API results | Redis | Configured cache keys incorporate the workspace, resource identity, and revision. Outbound calls use circuit breakers. Each binding selects its result on a call failure through its fail-open or fail-closed setting. |

A Redis outage bypasses the evaluation caches and rate limiter. PostgreSQL remains the source of truth for feature configurations, pack activations, experiment status, and evaluation error records. Changelog writes run as bounded background work where the server supplies a task group.

## Metrics and Evaluation Traces

The evaluation observer records each attempt once before filtering the response, including unauthorized or inactive candidates omitted from bulk lists. Tenant IDs go to aggregate counters and stay out of the stored trace. Dashboard metrics are scoped by workspace and grouped into UTC day buckets in Redis. The collector batches evaluation counts, reasons, tenants, environments, cache access, segment lookups, external latency, circuit breaker transitions, and rate-limit rejections. Buckets expire after seven UTC days. External latency keeps up to 1,000 samples per workspace per day.

Per-feature observability is separate from the dashboard. A bounded background queue batches feature, component, rule, and external call summaries into Redis with 30-day expiry. PostgreSQL receives traces with errors, traces lasting at least 500 ms, and a deterministic sample of the remaining traces. Telemetry can be dropped if the queue fills or storage becomes unavailable. Both the dashboard metrics endpoints and per-feature observability endpoints require `audit.read`. If Redis cannot serve aggregates, the API reports HTTP 503. The trace history remains accessible through PostgreSQL.

## Frontend Structure

### Provider Stack

```text
QueryClientProvider
  -> AuthProvider
    -> GlobalLoadingProvider
      -> TooltipProvider
        -> Suspense
          -> RouterProvider
```

### Frontend Patterns

| Concern | Solution |
| --- | --- |
| server state | TanStack Query |
| routing | TanStack Router file-based routes |
| auth | OIDC via `oidc-client-ts` |
| forms | React Hook Form + Zod |
| workspace selection | Zustand store + `X-Workspace` request header |
| i18n | `react-i18next`, Spanish default |

Console modules cover the implemented admin surface: features, rules, segments, packs, history, schedules, experiments, members, API keys, audit, and workspaces.

## Storage Model

The PostgreSQL schema is workspace-aware. Core tables include:

- `features`
- `segments`
- `segment_records`
- `members`
- `tags`
- `feature_rules`
- `feature_tags`
- `api_keys`, `auth_profiles`, and `external_apis`
- `packs`
- `pack_features`, `pack_activations`, and `pack_inheritance`
- `evaluation_errors` and `evaluation_traces`
- `changelog`
- `workspaces`
- `schedules`
- `experiments`
- `experiment_exposures`
- `experiment_conversions`

## Operational Notes

- startup runs PostgreSQL migrations automatically
- the HTTP server sets `ReadHeaderTimeout` to 5 seconds
- graceful shutdown stops the schedule and policy workers, drains HTTP handlers, then drains accepted telemetry and background writes before closing PostgreSQL and Redis. The process applies the configured shutdown deadline.

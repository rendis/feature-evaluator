# Feature Evaluator backend

Go API for typed feature flags, rules, segments, packs and experiments. See the [API reference](../docs/api-reference.md), [OpenAPI schema](docs/openapi.yaml) and [architecture](../docs/architecture.md).

## Run locally

Run commands from the repository root. Use Go 1.26.12, PostgreSQL with `pg_trgm` and Redis. PostgreSQL 17 and Redis 7 are the reference versions for local testing.

Provision a development database. Copy `.env.example` to the root `.env` if needed and follow the [configuration guide](../docs/configuration.md#local-development). The server requires `DATABASE_URL`, `REDIS_URI` and a persistent `AUTH_SECRETS_MASTER_KEY` even in development.

Start the supplied Redis service and the API. Skip `make redis` if you already provide Redis.

```bash
make redis
make server
```

Check the process and both dependencies from another terminal.

```bash
curl -fsS http://localhost:8080/features/healthz
curl -fsS http://localhost:8080/features/readyz
```

The server applies embedded migrations before accepting requests. PostgreSQL must be reachable. The API can start with Redis unavailable, so inspect `checks.redis` in the readiness response. Follow the [deployment guide](../docs/deployment.md) before exposing the API or signing in to a new database.

## Evaluation and authentication

Send `X-Workspace` with the workspace key (default `default`). The workspace selects the configuration. Tenant, campus and program IDs select targets within it. Validate the caller's right to act for each target in the integrating application.

| Route | Access |
| --- | --- |
| `POST /features/eval`, `/features/eval/bulk`, `/features/eval/active` | Per-feature access policy |
| `POST /ofrep/v1/evaluate/flags` and `/ofrep/v1/evaluate/flags/:key` | Same policy. Both routes also accept a `/features` prefix |
| `POST /features/eval/conversions` | Existing member or admin API key with `experiments.write` |
| `/features/admin/workspaces` | OIDC bearer identity with authorization on the target workspace |
| Other `/features/admin/*` routes | OIDC workspace member or admin `X-Api-Key` with the required permissions |

`AUTH_DISABLED=true` substitutes a development identity for admin, workspace and conversion requests. Feature evaluation still enforces `accessPolicy`. The default `required` needs an `authProfileKey` and valid credentials. `optional` permits missing credentials but rejects failed authentication attempts. `public` clears the profile binding.

Inbound profiles support a fixed `api_key` in a header or query parameter, an `oidc_standard` bearer token validated through discovery and JWKS, or a `custom` HTTP validator. Prefer headers for credentials. Admin OIDC access tokens must have a subject, expiration, matching issuer and audience, and a valid email. An explicit `email_verified: false` is rejected.

### Rules and integrations

For an authorized single evaluation, disabled, out-of-window or environment-mismatched flags return their configured default. Workspace-wide active lists omit them. For eligible flags, a trial value takes precedence over an experiment variant, then the first matching rule in ascending priority, then the default.

- A pack grant supplies targeting data. Use a rule such as `derived.packGranted == true` with the desired typed value. In OFREP, `targetingKey` fills a missing user ID and `tenantId` fills a missing tenant ID. See [plan entitlements](../docs/plan-entitlements.md) for boolean rights and numeric limits.
- Define outbound HTTP checks as workspace external APIs. A rule's `externalApiBindings` map inputs or literals to parameters. The server resolves bindings before evaluating the expression. Read the result with `externalApi("key")`. On a call error, `failMode` determines the boolean result (`open` returns true, `closed` returns false). See the [rule engine](../docs/rule-engine.md).

## Caching and metrics

PostgreSQL holds the configuration and activation state. Redis accelerates individual lookups. A cached feature snapshot or running experiment must pass a PostgreSQL freshness check. Segment cache keys include the workspace and dataset version. Batch evaluations share a running-experiment lookup across flags.

| Redis data | Lifetime |
| --- | --- |
| Feature snapshots, segment membership and records, external API binding results | When enabled, 30–3,600 seconds, default 300 |
| Running experiment lookups | When enabled, 30–3,600 seconds, default 60 |
| Successful custom auth checks | When enabled, 30–3,600 seconds, default 30. Fixed key and OIDC profiles disable result caching |
| Dashboard aggregates | Seven UTC day buckets per workspace. Longer query windows cannot recover expired buckets |
| Feature, rule and component counters | Expire 30 days after their last write |

Dashboard cache hits count successful Redis feature reads, including snapshots later rejected as stale. Feature traces record whether the evaluator used a cached snapshot. The cache circuit opens after three consecutive errors at most ten seconds apart and retries after 30 seconds.

Daily rankings admit up to 10,000 tenant IDs (256 bytes each) and 128 environment labels (128 bytes each) per workspace. Excess and oversized labels still count toward totals. Failed feature lookups and missing flags stay out of feature rankings. External latency percentiles use up to 1,000 samples per day.

Metrics and traces are best effort. A bounded queue can drop traces under load. The server attempts to persist errors, evaluations taking at least 500 ms and a roughly 10% sample of the rest in PostgreSQL. These rows have no automatic expiry. Plan database retention separately and monitor write failures and drops.

## Testing

Use isolated test services. Export `DATABASE_URL` for a PostgreSQL role that can create temporary databases, `REDIS_TEST_ADDR` for Redis integration tests and `TEST_METRICS_REDIS_ADDR` for metrics tests (Redis database 8). Some integration tests skip when dependencies are unavailable.

```bash
go test -C server -race -count=1 ./internal/domain/evaluation ./internal/engine
make test-go
make lint-go
```

`make test-go` runs the backend suite with race detection and coverage. `make lint-go` and `make fmt` use the [golangci-lint configuration](.golangci.yaml). Follow the [installation notes](../README.md#commands) for the compatible v2 binary. Regenerate the API schemas with `make swagger` after changing handler annotations.

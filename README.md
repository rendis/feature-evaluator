<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/branding/hero-banner.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/branding/hero-banner.svg">
    <img alt="Feature Evaluator" src="docs/assets/branding/hero-banner.svg" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.26.12-00ADD8?logo=go&logoColor=white" alt="Go 1.26.12"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19"></a>
  <a href="https://openfeature.dev/specification/appendix-c-ofrep/"><img src="https://img.shields.io/badge/OFREP-compatible-6544e4" alt="OFREP Compatible"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green" alt="MIT License"></a>
</p>

<p align="center">
  Self-hosted feature flags with typed values, targeting rules, segments, packs and A/B experiments.<br>
  Manage flags in the console and evaluate them through the HTTP API or OpenFeature.
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#api-usage">API Usage</a> ·
  <a href="docs/api-reference.md">API Reference</a> ·
  <a href="docs/deployment.md">Deployment</a>
</p>

---

## Admin Console

<p align="center">
  <img src="docs/assets/screenshots/dashboard.png" alt="Dashboard — system health, stats, metrics, and recent activity" width="100%">
</p>

<details>
<summary><strong>More screenshots</strong></summary>
<br>

**Feature list** — search by key, filter by status, environment or tag, and toggle features inline

<img src="docs/assets/screenshots/feature-list.png" alt="Feature list with filters, tags, and inline toggles" width="100%">

**Segments** — import CSV records and inspect membership by record key

<img src="docs/assets/screenshots/segments.png" alt="Segment list showing Beta Users, Enterprise Tenants, Early Adopters" width="100%">

</details>

## Key Features

- Return boolean, string, number or JSON values. Target by environment, time window, user attributes or deterministic percentage rollout.
- Import segment records from CSV. Check membership with `inSegment("beta_users")` or bind a record to a rule.
- Assign packs to tenants, campuses or programs. Use inheritance, trials and [plan rules](docs/plan-entitlements.md) for access and numeric limits.
- Run experiments with stable variant assignment, exposure tracking and conversion reporting.
- Schedule changes, review history, inspect evaluation errors and trace individual rules.
- Manage workspace members and credentials in a Spanish or English console.

## Architecture

```mermaid
graph TD
    SDK["Client"] -->|POST /features/eval| API
    OFSDK["OpenFeature provider"] -->|POST /ofrep/v1/evaluate/flags| API
    Console["Admin Console<br/>React 19 + TanStack"] -->|/features/admin/*| API
    API["Feature Evaluator<br/>Go + Gin"]
    API --> Engine["Rule Engine<br/>Expr + compiled expression cache"]
    API --> PG["PostgreSQL<br/>Features, rules and assignments"]
    API --> Redis["Redis<br/>Cache, rate limits and metrics"]
    API -.->|Optional| Ext["External APIs"]
    API -.- Worker["Schedule worker"]
    Worker --> PG
```

### Evaluation Pipeline

```mermaid
flowchart LR
    A["Feature lookup"] --> B["Access and availability"]
    B -->|Eligible| C["Packs and trials"]
    C -->|No trial value| D["Experiment"]
    D -->|No variant| E["Segments and rules"]
    E -->|No match| F["Default value"]
```

The first enabled rule whose [Expr](https://github.com/expr-lang/expr) condition and rollout match supplies the value. Lower priority numbers run first. Pack membership is available to expressions through `derived.packGranted` and `derived.packs`. See the [rule engine](docs/rule-engine.md) for inputs, external API bindings and evaluation order.

## Quick Start

Run commands from the repository root with Go 1.26.12, Node.js 24 (24.15 or later) and pnpm 11.9.0. Provide a development PostgreSQL database with `pg_trgm` available (tested with PostgreSQL 17). The supplied Docker Compose file starts Redis 7 only.

```bash
cp -n .env.example .env
pnpm -C console install --frozen-lockfile
make redis
```

Edit the root `.env` before starting.

1. Point `DATABASE_URL` at your development database. The API applies migrations on startup.
2. Generate `AUTH_SECRETS_MASTER_KEY` once with `openssl rand -base64 32` in a private terminal. Save the key securely and reuse it across restarts.
3. For this isolated local example, keep `SERVER_HOST=127.0.0.1` and set both `AUTH_DISABLED=true` and `VITE_AUTH_DISABLED=true`. This gives local callers owner access by default. For shared deployments, configure [OIDC](docs/configuration.md#oidc) and protect [first sign-in](docs/deployment.md#before-startup).

```bash
make dev
```

Open `http://localhost:5173` and inspect `http://127.0.0.1:8080/features/readyz`. PostgreSQL must be reachable. An unavailable Redis instance leaves the API ready with a degraded check. Ctrl+C or either process exiting stops both the API and the console. Use `make redis-stop` separately.

## API Usage

These examples use the isolated local setup above and a fresh `default` workspace. Run the two creation requests once. The example flag is public and uses a caller-supplied plan for demonstration. For access decisions, validate identity and tenant scope in your application.

### Create a feature and a rule

```bash
curl -fsS http://127.0.0.1:8080/features/admin/features \
  -H 'X-Workspace: default' -H 'Content-Type: application/json' \
  -d '{
    "key": "checkout_v2", "name": "Checkout", "enabled": true,
    "valueType": "boolean", "defaultValue": false,
    "accessPolicy": "public", "environments": ["production"]
  }'

curl -fsS http://127.0.0.1:8080/features/admin/features/checkout_v2/rules \
  -H 'X-Workspace: default' -H 'Content-Type: application/json' \
  -d '{
    "name": "Enterprise users", "priority": 1, "enabled": true,
    "expression": "user.plan == \"enterprise\"", "value": true
  }'
```

### Single Feature Evaluation

```bash
curl -fsS http://127.0.0.1:8080/features/eval \
  -H 'X-Workspace: default' -H 'Content-Type: application/json' \
  -d '{
    "featureKey": "checkout_v2", "environment": "production",
    "context": { "user": { "id": "u-123", "plan": "enterprise" } }
  }'
```

Example response with a generated rule ID and timestamp.

```json
{
  "featureKey": "checkout_v2",
  "value": true,
  "valueType": "boolean",
  "environment": "production",
  "matchedRule": { "id": "019cbd76-98e0-7010-a4cd-96acf8bf31c9", "name": "Enterprise users" },
  "segments": [],
  "reason": "matched_rule",
  "evaluatedAt": "2026-03-06T12:00:00Z"
}
```

### Bulk Evaluation

```bash
curl -fsS http://127.0.0.1:8080/features/eval/bulk \
  -H 'X-Workspace: default' -H 'Content-Type: application/json' \
  -d '{
    "features": [
      {"featureKey":"checkout_v2","environment":"production","context":{"user":{"id":"u-123","plan":"enterprise"}}},
      {"featureKey":"checkout_v2","environment":"production","context":{"user":{"id":"u-456","plan":"basic"}}}
    ]
  }'
```

Check each item in `results` for an `error` before using its `value`. Expect `true` with `matched_rule` followed by `false` with `default_value`.

### OFREP (OpenFeature)

```bash
curl -fsS http://127.0.0.1:8080/ofrep/v1/evaluate/flags/checkout_v2 \
  -H 'X-Workspace: default' -H 'Content-Type: application/json' \
  -H 'X-Environment: production' \
  -d '{"context":{"targetingKey":"u-123","tenantId":"acme","plan":"enterprise"}}'
```

Expect `value: true`, `reason: TARGETING_MATCH` and `variant: Enterprise users`. The required `targetingKey` fills `user.id`. The separate `tenantId` fills `tenant.id`. For all eligible flags send the same request to `/ofrep/v1/evaluate/flags`.

See [plan entitlements with OFREP](docs/plan-entitlements.md) for a working example of inherited packs, revocation, trials and numeric limits.

## Roles & Permissions

Roles apply in the selected workspace. Each role includes the permissions of the rows above it.

| Role | Capabilities |
| --- | --- |
| Viewer | Read features, segments, packs, experiments and members. Inspect metrics, audit and history |
| Editor | Manage features, rules, schedules, segments, packs, assignments and experiments |
| Admin | Manage members, administrative API keys, auth profiles and external APIs |
| Owner | Transfer ownership, manage workspaces and edit the global CORS policy |

Workspace management uses OIDC bearer tokens. Other admin routes accept a member's bearer token or an admin API key with the required permissions. Native and OFREP evaluations use the feature's own access policy and auth profile. Recording conversions requires `experiments.write`. See [authentication](docs/api-reference.md#authentication) and the [permission matrix](docs/api-reference.md#role-matrix).

## Commands

For `make quality`, `make lint-go` and `make fmt`, install an [official golangci-lint v2 binary](https://golangci-lint.run/docs/welcome/install/local/) built with Go 1.26 or later. Check both versions with `golangci-lint version`. The project was tested with v2.12.2.

| Command | Purpose |
| --- | --- |
| `make dev` | Start both processes with the root development configuration |
| `make server` or `make console` | Run one process |
| `make redis` or `make redis-stop` | Start or stop the local Redis container |
| `make quality` | Run lint, tests and TypeScript checks |
| `make test` | Run Go tests with race detection and coverage, then Vitest |
| `make fmt` | Format Go and console sources |
| `make swagger` | Regenerate Swagger and validate the OpenAPI 3 schema |
| `pnpm -C console run build` | Type-check and build with the current Vite environment. [Configure public values before deployment](docs/deployment.md#console-builds) |
| `pnpm -C console run e2e` | Run the [Chromium suite](console/e2e/README.md) |

## Documentation

| Guide | Contents |
| --- | --- |
| [Backend](server/README.md) and [admin console](console/README.md) | Development and testing |
| [Architecture](docs/architecture.md) | Request flow, storage and caching |
| [API reference](docs/api-reference.md) and [OpenAPI](server/docs/openapi.yaml) | Routes, authentication and payloads |
| [Configuration](docs/configuration.md) | Environment variables and defaults |
| [Rule engine](docs/rule-engine.md) | Expressions, inputs and rollouts |
| [Console workflows](docs/UI-FLOW.md) | Navigation and module guides |
| [Plan entitlements](docs/plan-entitlements.md) | Pack inheritance, numeric limits, revocation and OFREP examples |
| [MCP setup](docs/mcp_setup.md) | Proxy installation, OIDC, headers and connection checks |
| [Product roadmap (Spanish)](docs/requirements/roadmap-features.md) | Current behavior and future work |
| [Deployment](docs/deployment.md) | Docker, proxy configuration and health checks |

## MCP Integration

The repository's [MCP configuration](.mcp.json) loads `server/docs/openapi.yaml` through `mcp-openapi-proxy`. The three tools are `fe_list_endpoints`, `fe_describe_endpoint` and `fe_call_endpoint`. The first two inspect the local schema. The third sends an HTTP request. See [MCP setup](docs/mcp_setup.md) for installation and authentication, and the [agent skill](skills/feature-evaluator/SKILL.md) for examples.

## Deployment

The [API image](server/Dockerfile) runs as a non-root user on port 8080. The [console image](console/Dockerfile) builds with authentication enabled and serves the SPA through Nginx on port 80. Supply public OIDC settings at build time. On the shared Docker network, keep the backend reachable at `server:8080` and leave `SERVER_HOST` unset in that container. Follow the [deployment steps](docs/deployment.md) for secrets, TLS, trusted proxies and readiness checks.

## Contributing

Run `make quality` before submitting a pull request. See the [backend testing notes](server/README.md#testing) for isolated integration services and the [console checks](console/README.md#testing-and-build) for production builds and browser tests.

## License

MIT — see [LICENSE](LICENSE)

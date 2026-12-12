# AGENTS.md

This file provides guidance to AI agents when working with code in this repository.

## Overview

Feature Evaluator — a feature flag system with rule-based evaluation, segment targeting, and pack-based feature bundling. Monorepo: Go backend (`server/`) + React frontend (`console/`).

## Commands

```bash
make dev              # API + console. Start PostgreSQL and Redis separately
make server           # Go backend on :8080
make console          # React frontend on :5173
make redis            # Redis via docker-compose

make quality          # full CI gate: lint + test + typecheck
make lint             # lint-go + lint-console
make test             # test-go (with -race) + test-console
make typecheck        # pnpm -C console run typecheck

# individual
make lint-go          # golangci-lint (config: server/.golangci.yaml)
make lint-console     # eslint
make test-go          # go test -C server -race -count=1 -cover ./...
make test-console     # vitest
make fmt              # golangci-lint fmt + Prettier

# Swagger
make swagger          # regenerate Swagger 2 and validate the derived OpenAPI 3 spec
```

Single Go test: `go test -C server -run TestName ./internal/domain/feature/...`
Single TS typecheck: `pnpm -C console run typecheck`

See [local setup](docs/configuration.md#local-development) for tool versions and [backend testing](server/README.md#testing) for the isolated PostgreSQL and Redis settings. Check for skipped integration tests when verifying database or cache behavior.

## Conventions

- **Never `cd`**: use `go run -C server`, `pnpm -C console`, `git -C /path`
- **Base API path**: `/features`. OFREP also accepts `/ofrep/v1` at the root.
- **i18n**: Spanish default, English secondary. Keep locale keys and placeholders aligned in `console/public/assets/locales/{lang}/{namespace}.json`.
- **Config**: `make server` and `make dev` pass the root `.env` to the API when present. Viper's `AutomaticEnv()` reads process variables. The console reads public Vite values from the repository root at build time.

## Validation Policy (mandatory)

- **Always run all validations required by the affected surface before saying a change is done, asking for review, committing, or pushing.**
- **Do not rely on a single check** if the change can fail elsewhere (example: frontend route/search typing may require a full `build`, not only `typecheck`).
- If any validation fails, **fix it first**. Do not commit/push known-red code.
- **Before every commit/push, default to the strongest reasonable validation set**, not the weakest one that happens to pass.
- If there is any doubt about whether a check is needed, **run it**.
- In your final response, explicitly list:
  - which validations you ran
  - whether they passed/failed
  - any validation you intentionally did not run, and why

### Minimum validation matrix

- **Docs-only changes**: no code validation required.
- **Frontend code (`console/`)**:
  - Run `pnpm -C console run typecheck`
  - Run focused Vitest coverage for the changed behavior when tests exist or are added
- **Frontend routing / TanStack Router / search params / route contracts / Vite build-sensitive changes**:
  - Run `pnpm -C console run typecheck`
  - Run relevant focused tests
  - Run `pnpm -C console run build`
- **Backend Go changes (`server/`)**:
  - Run focused `go test -C server ...` for affected packages
  - If handlers, repositories, shared DTOs, or cross-package behavior changed, run `make test-go`
- **Cross-cutting or risky changes** (shared contracts, API shapes, repo-wide refactors, mixed frontend+backend work):
  - Prefer `make quality`
  - If `make quality` is too heavy for the iteration, explain why and run the nearest equivalent subset (`make lint`, `make test`, `make typecheck`, plus any focused checks)

### Pre-push default checklist

Use this checklist as the default behavior before commit/push:

- **Frontend-only change (`console/`)**
  - Run focused tests for the changed behavior
  - Run `pnpm -C console run typecheck`
  - Run `make lint-console` (or equivalent eslint check)
  - Run `pnpm -C console run build` for any UI/routing/type-sensitive change
- **Backend-only change (`server/`)**
  - Run focused `go test -C server ...`
  - Run `make lint-go`
  - Run `make test-go` if the change touches handlers, repositories, shared DTOs, or cross-package behavior
- **Mixed frontend + backend**
  - Run `make lint`
  - Run `make test`
  - Run `make typecheck`
  - Run `pnpm -C console run build`
- **High-risk / release-like / broad refactor**
  - Run `make quality`
  - If frontend is affected, also run `pnpm -C console run build`

### Validation reporting requirement

- Never say "validated" or "ready" without naming the exact commands that were executed.
- Never commit/push after only running focused tests if broader checks are warranted by the change.
- If a build emits warnings but succeeds, mention them explicitly in the final report.

## Architecture

### Backend (`server/`)

Use the Go version in [go.mod](server/go.mod). The API uses Gin, PostgreSQL (`pgx/v5`), Redis, expr-lang and log/slog.

```
server/
├── cmd/server/          # entrypoint
├── internal/
│   ├── config/          # Viper config structs
│   ├── domain/          # business logic and repository interfaces
│   │   ├── evaluation/  # shared native and OFREP evaluation
│   │   ├── experiment/  # variants, exposures and conversions
│   │   ├── schedule/    # scheduled feature changes
│   │   ├── workspace/   # workspace scope, archive and restore
│   │   ├── feature/     # feature + rules CRUD
│   │   ├── pack/        # feature bundles + activations (tenant/campus/program targets)
│   │   ├── segment/     # user segments + membership
│   │   ├── member/      # RBAC (owner/admin/editor/viewer)
│   │   ├── audit/       # eval error tracking
│   │   └── tag/         # feature tagging
│   ├── engine/          # expr-lang expression compiler, LRU cache (10K), security validation
│   ├── external/        # HTTP external validation with circuit breakers (gobreaker)
│   ├── handler/         # Gin handlers — only DTO transformation, no business logic
│   ├── dto/             # request/response types + mappers
│   ├── server/          # route registration + middleware stack
│   └── storage/postgres/ # repository implementations
└── pkg/apierror/        # structured API errors (code + messageKey for i18n)
```

**Evaluation.** Follow the [shared evaluation flow](docs/architecture.md#evaluation-flow) and [rule engine](docs/rule-engine.md). After access and availability checks, pack activations populate `derived.packGranted` and `derived.packs`. A grant alone leaves the value unchanged. Trials with a value take precedence over experiment assignments, followed by rules in priority order and the typed default. See [plan examples](docs/plan-entitlements.md).

**Key gotchas**:

- `pkg/apierror`: always use `NewBadRequest(message, "error.messageKey")` pattern — messageKey is used for frontend i18n
- Redis fail-open: custom circuit breaker (3 errors → 30s cooldown → PING retry). Rate limiting also fail-open
- For a slice, `binding:"required"` checks for a non-nil value. Use `min=1` when the API also requires at least one element. Some update operations use `[]` to clear a list.

### Frontend (`console/`)

React 19, Vite, TypeScript, TanStack Router (file-based), TanStack Query, shadcn/ui, Tailwind v4, react-hook-form + Zod, i18next, oidc-client-ts.

```
console/src/
├── api/           # typed API client (fetch wrapper) + per-resource modules
├── routes/        # TanStack file-based routing ($param for dynamic segments)
├── components/
│   ├── ui/        # shadcn/ui primitives
│   ├── shared/    # reusable (PageHeader, ConfirmDialog, PermissionButton, EmptyState)
│   ├── features/  # feature list, form and observability
│   ├── rules/     # rule editor, rollout and simulation
│   ├── segments/  # segment list, import wizard
│   ├── packs/     # pack modals + features/activations tabs
│   └── dashboard/ # stats, charts, metrics
├── hooks/         # useUnsavedChanges, useDebounce, etc.
├── mutations/     # TanStack Query mutation hooks (invalidation logic)
├── queries/       # TanStack Query query factories
└── lib/           # permissions, auth, utils
```

**Patterns**:

- Packs and segments use dialogs for creation and edits. Their detail routes are `/settings/packs/:key` and `/segments/:key`.
- Features and rules use full-page forms with `useUnsavedChanges` hook for back navigation
- `PermissionButton` checks RBAC before rendering actions
- Query invalidation happens in mutation hooks, not in components

## API Routes

See the [API reference](docs/api-reference.md#authentication) for routes and permissions. Native evaluation and OFREP use each feature's access policy and authentication profile. Conversions require `experiments.write`. Workspace management uses a bearer token. Other admin routes accept a member's token or an admin key with the required permission. An omitted `X-Workspace` selects `default`.

## MCP (OpenAPI Proxy)

[.mcp.json](.mcp.json) points `mcp-openapi-proxy` at [OpenAPI 3](server/docs/openapi.yaml). Discover operations with `fe_list_endpoints`, inspect a returned `toolName` with `fe_describe_endpoint` and pass it to `fe_call_endpoint` to send HTTP. After changing handler annotations, run `make swagger` and restart the proxy.

See [setup and authentication](docs/mcp_setup.md) and the [usage examples](skills/feature-evaluator/SKILL.md). For local Swagger UI, enable `SERVER_SWAGGER_UI=true` and open `/features/swagger/index.html`.

## Code Quality

- Go: golangci-lint with cyclop, funlen, gocognit, gosec, revive
- React: ESLint 9 flat config + Prettier
- Clean architecture: keep new domain logic free of external dependencies and handlers focused on DTO mapping. Existing exceptions include metrics storage, UUIDs and JSON schema validation.
- Errors: wrap with context in Go (`fmt.Errorf("doing X: %w", err)`), `pkg/apierror` for API responses
- Logging: `log/slog` (JSON in prod, text in dev)

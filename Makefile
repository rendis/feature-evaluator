SHELL := /bin/bash

# Keep temporary paths valid when Go switches into server/.
ifdef TMPDIR
ifeq ($(filter /%,$(TMPDIR)),)
export TMPDIR := $(CURDIR)/$(TMPDIR)
endif
endif

SERVER_DIR := server
CONSOLE_DIR := console
.PHONY: dev server console lint test quality format fmt \
        lint-go lint-console test-go test-console typecheck \
        redis redis-stop swagger

## Development

dev: ## Start API and console, stop both when either exits
server: ## Run Go backend (port 8080)
console: ## Run React frontend (port 5173)
dev server console:
	@exec /bin/bash scripts/dev.sh $@

redis: ## Start local Redis via docker-compose
	docker compose up -d redis

redis-stop: ## Stop Redis
	docker compose stop redis

## Quality

lint: lint-go lint-console ## Run all linters

lint-go: ## Run golangci-lint on server
	env -C $(SERVER_DIR) golangci-lint run -c .golangci.yaml ./...

lint-console: ## Run ESLint on console
	pnpm -C $(CONSOLE_DIR) run lint

test: test-go test-console ## Run all tests

test-go: ## Run Go tests with race detection and coverage
	go test -C $(SERVER_DIR) -race -count=1 -cover ./...

test-console: ## Run React tests
	pnpm -C $(CONSOLE_DIR) run test

typecheck: ## TypeScript type checking
	pnpm -C $(CONSOLE_DIR) run typecheck

quality: lint test typecheck ## Full quality gate (CI)

## Formatting

fmt: format

format: ## Format all code
	env -C $(SERVER_DIR) golangci-lint fmt -c .golangci.yaml
	pnpm -C $(CONSOLE_DIR) run format

## Swagger

swagger: ## Regenerate OpenAPI spec from handler annotations
	go run -C $(SERVER_DIR) github.com/swaggo/swag/cmd/swag@v1.16.4 init -d cmd/server,internal,pkg -g main.go -o docs --parseInternal --parseDependencyLevel 1 --quiet
	@set -euo pipefail; tmp=$$(mktemp -d); trap 'rm -f "$$tmp/openapi.json" "$$tmp/openapi.yaml"; rmdir "$$tmp"' EXIT; \
		npx --yes swagger2openapi@7.0.8 $(SERVER_DIR)/docs/swagger.json | node scripts/openapi.mjs > "$$tmp/openapi.json"; \
		npx --yes swagger2openapi@7.0.8 "$$tmp/openapi.json" --yaml -o "$$tmp/openapi.yaml"; \
		go run -C $(SERVER_DIR) github.com/getkin/kin-openapi/cmd/validate@v0.134.0 "$$tmp/openapi.yaml"; \
		mv "$$tmp/openapi.yaml" $(SERVER_DIR)/docs/openapi.yaml

## Help

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

.DEFAULT_GOAL := dev

# Deployment

Run commands from the repository root. The supplied [Compose file](../docker-compose.yml) runs **Redis only** for [local development](configuration.md#local-development). The production example below uses two images, an existing PostgreSQL database and a private Redis endpoint.

## Before startup

1. Back up PostgreSQL and rehearse the upgrade on a restored copy. Startup runs embedded migrations, including `pg_trgm` on a new database. The [profile ownership constraint](../server/internal/storage/postgres/migrations/010_auth_profile_reference_integrity.sql) requires a feature and its authentication profile to belong to the same workspace. If the upgrade reports a violation, review the affected bindings before retrying. Use a TLS-protected `DATABASE_URL` reachable from the container and budget pool connections across replicas.
2. Supply `REDIS_URI` as `host:port` and `REDIS_PASSWORD` if needed. The client uses plain TCP. Keep Redis on a protected network. Allow transactions, expiration and Lua scripting (`EVAL` and `EVALSHA`) for metrics and rate limiting. A successful `PING` alone cannot verify these permissions.
3. Store one persistent `AUTH_SECRETS_MASTER_KEY` per deployment in a secret manager and share it across replicas. Protect this key alongside your recovery plan. Losing it prevents decryption of stored integration secrets.
4. Register the console as a public OIDC client. Set the [callback URLs, issuer and audience](configuration.md#oidc) and allow the public HTTPS origin in `CORS_ALLOW_ORIGINS`. The API needs access to provider discovery and JWKS endpoints. Leave Swagger and both development auth switches off.
5. Restrict initial access to the intended owner. On a fresh database with no members, the first eligible bearer request to the admin middleware can claim the migration-created `default` workspace. Sign in and verify the owner role through `GET /features/admin/members/me` before opening access. New workspaces assign ownership to their creator.

## Console builds

`pnpm -C console run build` reads Vite variables from the repository root. A local `.env` can point the resulting bundle at localhost or enable development access. When publishing `console/dist` directly, use a clean build environment. Set `VITE_AUTH_DISABLED=false`, `VITE_API_URL=/features` for the same-origin proxy, and the public `VITE_OIDC_AUTHORITY` and `VITE_OIDC_CLIENT_ID` for that deployment. Verify the [callback URLs](configuration.md#frontend-console) before publishing. The API must also enforce authentication.

## Docker images

Export the variables named below through your deployment environment. Use hostnames reachable from the Docker network. Inside the API container, `localhost` refers to the container itself. Leave `SERVER_HOST` unset there. The local development template binds to loopback.

The [API image](../server/Dockerfile) builds with Go 1.26.12 and runs as a non-root user on port 8080. The [console image](../console/Dockerfile) builds with Node.js 24 and serves static files through Nginx on port 80. The build forces `VITE_AUTH_DISABLED=false`. Pass only public values as build arguments. Rebuild to change console configuration.

```bash
docker build -t feature-evaluator-server server/
docker build -t feature-evaluator-console \
  --build-arg VITE_API_URL=/features \
  --build-arg VITE_OIDC_AUTHORITY \
  --build-arg VITE_OIDC_CLIENT_ID \
  console/
```

These commands use the default browser callback URLs. For overrides, pass the corresponding `VITE_OIDC_*_URI` build arguments too.

```bash
docker network create feature-evaluator
docker run -d --name server --network feature-evaluator --stop-timeout 20 \
  -e DATABASE_URL -e REDIS_URI -e REDIS_PASSWORD \
  -e AUTH_SECRETS_MASTER_KEY -e AUTH_DISABLED=false \
  -e OIDC_ISSUER -e OIDC_AUDIENCE -e CORS_ALLOW_ORIGINS \
  -e SERVER_TRUSTED_PROXIES -e LOG_FORMAT=json \
  feature-evaluator-server
docker run -d --name console --network feature-evaluator \
  -p 127.0.0.1:8081:80 feature-evaluator-console
```

## Nginx configuration

Terminate TLS at the public edge and forward requests to `127.0.0.1:8081` on the Docker host. Keep the API port private. [Nginx](../console/nginx.conf) resolves `server:8080` via Docker DNS. Preserve that network name and port or adapt the configuration.

The proxy forwards admin, evaluation, Swagger and health routes under `/features` and both `/ofrep/v1` and `/features/ofrep/v1`. HTML navigations to console feature pages can share API paths. Use `Accept: application/json` for probes and API calls.

Strip untrusted forwarding headers at the public edge and set the real client address there. Configure `SERVER_TRUSTED_PROXIES` with only the IPs or dedicated CIDRs of trusted proxy hops, including the console proxy. Empty trusts none, so proxied clients can share a rate limit. Broad trust can let callers supply their own client IP. Keep callback query strings out of upstream logs.

## Health checks

```bash
curl -fsS -H 'Accept: application/json' http://127.0.0.1:8081/features/healthz
curl -fsS -H 'Accept: application/json' http://127.0.0.1:8081/features/readyz
```

- Liveness returns HTTP 200 and `status: ok` when the API responds.
- Readiness returns HTTP 503 when PostgreSQL fails. Redis failure leaves readiness at 200 with `checks.redis` set to `unhealthy (degraded)`. Inspect the response body as well as the status.
- During Redis outages cache reads fall back to their sources, rate limiting fails open and dashboard metrics endpoints can return 503. Monitor pipeline and rate limiter warnings. After a test evaluation, check the authenticated dashboard for new metrics. See [cache and retention](../server/README.md#caching-and-metrics).

## Graceful shutdown

Send `SIGTERM` or `SIGINT`. The server stops accepting requests, drains in-flight work and flushes metrics before closing clients. `SERVER_SHUTDOWN_TIMEOUT` covers the whole shutdown (default `10s`). Exceeding it exits with an error. Give the container a longer stop timeout.

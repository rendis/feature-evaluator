# Configuration

Use [`.env.example`](../.env.example) as a local template. Commands below run from the repository root. For container builds, proxy settings and startup checks, see [Deployment](deployment.md).

## Local development

Use Go 1.26.12, Node.js 24 (24.15 or later) and pnpm 11.9.0. Provision a separate PostgreSQL database (tested with 17). Docker Compose runs the supplied Redis 7 service.

```bash
cp -n .env.example .env
pnpm -C console install --frozen-lockfile
make redis
```

Edit the root `.env` before starting. Set `DATABASE_URL` to the development database. Generate `AUTH_SECRETS_MASTER_KEY` once with `openssl rand -base64 32` in a private terminal and save it securely. For isolated local development only, set both `AUTH_DISABLED=true` and `VITE_AUTH_DISABLED=true`. The template binds the API to loopback. Keep this setting when disabling authentication.

```bash
make dev
```

Open `http://localhost:5173`. The console requires port 5173 so its origin matches the default CORS policy. Check `http://localhost:8080/features/readyz` for dependency status. `make server` and `make console` run the processes separately. `make redis-stop` stops the local Redis container.

## How settings load

- `make server` and `make dev` pass the root `.env` to the API if present. A direct launch reads process variables unless given `--env-file`, e.g. `go run -C server ./cmd/server --env-file ../.env`. Non-empty exported values take precedence over the file, then defaults apply. To clear a file setting, remove it from the file.
- Vite also reads environment files from the repository root. Treat every `VITE_*` value as public. Restart the dev server or rebuild the console after changes.

## Backend (`server/`)

### Server and logging

| Variable | Default | Meaning |
| --- | --- | --- |
| `SERVER_HOST` | All interfaces | IP address to bind. The local template sets `127.0.0.1`. Omit it in the API container so the reverse proxy can reach it. |
| `SERVER_PORT` | `8080` | TCP port, 1–65535 |
| `SERVER_SWAGGER_UI` | `false` | Exposes public Swagger UI at `/features/swagger/index.html` |
| `SERVER_TRUSTED_PROXIES` | Empty | Comma-separated trusted proxy IPs or CIDRs. Empty trusts none |
| `SERVER_SHUTDOWN_TIMEOUT` | `10s` | Overall graceful shutdown deadline |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `LOG_FORMAT` | `text` | `json` also selects Gin release mode |

### PostgreSQL

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | Required | PostgreSQL connection string. pgx supports multiple hosts and Unix sockets. |
| `POSTGRES_MAX_CONNS` | `20` | Positive pool limit per process, capped at 100 |
| `POSTGRES_MIN_CONNS` | `min(2, max)` | Between zero and the maximum. Overrides `pool_min_conns` in the connection string even when set to zero. |
| `POSTGRES_MAX_CONN_LIFETIME` | `30m` | Maximum connection age |
| `POSTGRES_MAX_CONN_IDLE_TIME` | `5m` | Maximum idle time |
| `POSTGRES_HEALTHCHECK_PERIOD` | `1m` | Pool health check interval |
| `POSTGRES_CONNECT_TIMEOUT` | `10s` | Maximum time for the initial connection and ping, including host selection |

Use positive Go durations such as `5s` or `2m`. The server runs migrations before listening. The initial migration installs `pg_trgm` and creates the `default` workspace. Provision the extension in advance if the database role cannot install it.

### Redis and rate limiting

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDIS_URI` | Required | `host:port`, e.g. `localhost:6379`. A bare hostname uses port 6379 |
| `REDIS_PASSWORD` | Empty | Password for the default Redis user |
| `RATE_LIMIT_EVAL` | `500` | Requests per second per client IP across eval, conversions and OFREP |
| `RATE_LIMIT_ADMIN` | `60` | Requests per second per identity on the admin middleware group |

Both limits must be positive. Admin identity uses the member email or API key name. Workspace management uses separate middleware. The Redis client uses plain TCP and database 0. Use a private endpoint and allow Lua scripts. A malformed address blocks startup. An unreachable instance degrades caching, metrics and rate limiting. After a 30-second cooldown the next cache or metrics operation can probe Redis. Metrics dropped during an outage cannot be reconstructed. See [operational checks](deployment.md#health-checks).

### Authentication

| Variable | Default | Meaning |
| --- | --- | --- |
| `AUTH_SECRETS_MASTER_KEY` | Required | Standard Base64 encoding of 32 random bytes for AES-256-GCM |
| `AUTH_DISABLED` | `false` | Development identity for admin, workspace and conversion routes |
| `DEV_USER_EMAIL` | `dev@local.dev` | Development identity email |
| `DEV_USER_ROLE` | `owner` | `owner`, `admin`, `editor` or `viewer` |

Every process needs the same persistent master key, even with development auth. Back it up separately from PostgreSQL. Replacing it makes stored auth profile and external API secrets unreadable. Feature evaluation applies its own [access policy](../server/README.md#evaluation-and-authentication).

### OIDC

Set `OIDC_ISSUER` to the provider issuer URL and `OIDC_AUDIENCE` to the expected API access-token audience. Use HTTPS in production. The issuer must exclude credentials, query and fragment. With authentication enabled, setting only one fails validation. Leaving both empty logs a warning and disables bearer access. The console and workspace management require bearer access in production.

### CORS

`CORS_ALLOW_ORIGINS` defaults to `http://localhost:5173`. Supply comma-separated origins (`scheme://host[:port]`) without paths, queries or fragments. Include the console's public origin even behind a same-origin proxy.

The console at `/settings/security` manages additional origins in PostgreSQL. Environment entries are read-only. The server refreshes the merged policy every five seconds. A request with an unlisted `Origin` receives 403. Requests without that header bypass the origin check.

## Frontend (`console/`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `VITE_API_URL` | `http://localhost:8080/features` in development, `/features` in production | API base including `/features` |
| `VITE_AUTH_DISABLED` | `false` | Only the literal `true` enables development mode |
| `VITE_OIDC_AUTHORITY` | Empty | Public OIDC authority URL |
| `VITE_OIDC_CLIENT_ID` | Empty | Public client ID |
| `VITE_OIDC_REDIRECT_URI` | `{origin}/auth/callback` | Sign-in callback |
| `VITE_OIDC_SILENT_REDIRECT_URI` | `{origin}/auth/silent-renew.html` | Silent renewal callback |
| `VITE_OIDC_POST_LOGOUT_REDIRECT_URI` | `{origin}` | Return URL after logout |

Register both callbacks and the logout URL with the provider. The console uses authorization code flow with `openid profile email` and sends the access token to the API. Ensure the provider includes the API audience and a usable email in that token.

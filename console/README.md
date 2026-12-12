# Feature Evaluator admin console

React 19 and TypeScript application for configuring and inspecting feature flags. Vite 8 builds the console. TanStack Router handles navigation and TanStack Query manages API data.

## Development

Run commands from the repository root with Node.js 24 (24.15 or later) and pnpm 11.9.0. For a first installation, use the [project quick start](../README.md#quick-start) to configure the backend and start both processes with `make dev`.

If the API is already running, start only the console.

```bash
pnpm -C console install --frozen-lockfile
make console
```

Open `http://localhost:5173`. The development API defaults to `http://localhost:8080/features`. The console origin must be allowed by the server's [CORS policy](../docs/configuration.md#cors).

### Environment and sign-in

[Vite](vite.config.ts) reads environment files from the repository root. Restart Vite after editing the root `.env`. Every `VITE_*` value is public and is compiled into production assets.

- Use `VITE_API_URL` with the `/features` base path. Production builds default to `/features` when the variable is unset.
- For isolated local development, keep `SERVER_HOST=127.0.0.1` and set both `AUTH_DISABLED=true` and `VITE_AUTH_DISABLED=true`. The console uses the role returned by the workspace list for its development identity.
- For OIDC, set `VITE_OIDC_AUTHORITY` and `VITE_OIDC_CLIENT_ID`. Register `/auth/callback`, `/auth/silent-renew.html` and the post-logout URL for your origin. See [configuration](../docs/configuration.md#frontend-console) for overrides and [first sign-in](../docs/deployment.md#before-startup) for workspace ownership.

## Navigation

See the [console workflows](../docs/UI-FLOW.md) for step-by-step instructions and the [role matrix](../docs/api-reference.md#role-matrix) for permissions.

| Route | Purpose |
| --- | --- |
| `/` | Workspace dashboard, dependency status and activity |
| `/features` and `/features/:key` | Search flags, configure values and inputs, edit rules and schedule changes |
| `/features/:key/observability` | Inspect evaluation traces, rule timings and cache use |
| `/segments` | Import CSV records and manage segment data |
| `/settings/packs` | Configure pack inheritance and assignments. See [plan entitlements](../docs/plan-entitlements.md) |
| `/experiments` | Create variants, manage experiments and inspect results |
| `/history` and `/audit` | Compare configuration changes and investigate evaluation errors |
| `/settings/members` and `/settings/api-keys` | Manage workspace access and administrative keys |
| `/settings/auth-profiles` and `/settings/external-apis` | Configure inbound authentication and outbound rule checks |
| `/settings/workspaces` | Manage accessible workspaces |
| `/settings/security` | Review inherited origins and edit the global CORS policy |

## Working in the source

- [Routes](src/routes/) use file-based routing. The Vite plugin generates `src/routeTree.gen.ts`. The [authenticated layout](src/routes/_authenticated.tsx) handles workspace selection and onboarding.
- The [API client](src/api/client.ts) sends `X-Workspace` and the OIDC access token when available. [Switching workspace](src/stores/workspace-store.ts) clears scoped queries and the mutation cache. Keep reads in [queries](src/queries/) and write invalidations in [mutations](src/mutations/).
- [Permissions](src/auth/roles.ts) control available UI actions. The API enforces permissions independently. Shared controls live in [components](src/components/).
- [Translations](public/assets/locales/) load by namespace. Update both `es` and `en`. Spanish is the default and fallback. The [theme store](src/stores/theme-store.ts) supports light, dark and system preferences.

## Testing and build

```bash
pnpm -C console run lint
pnpm -C console run typecheck
pnpm -C console run test
pnpm -C console run build
```

The build runs `tsc -b` and `vite build`, including the silent renewal page. It writes to `console/dist/`. The [console image](Dockerfile) builds with OIDC enabled and serves assets through [Nginx](nginx.conf). Supply public settings at build time as shown in [Deployment](../docs/deployment.md#docker-images).

The [Playwright suite](e2e/README.md) builds the console separately from `dist` and opens the compiled output in Chromium with intercepted admin HTTP requests. It runs without a backend or credentials. Stop other Vite processes for this checkout before running it. The default test server uses `127.0.0.1:4173`.

```bash
pnpm -C console exec playwright install chromium
pnpm -C console run e2e
```

`make quality` covers lint, Go tests, Vitest and type checking. Run the production build and browser tests separately.

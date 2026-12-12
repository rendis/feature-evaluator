# Playwright E2E

This folder contains the browser automation stack for the console.

## Local run

```bash
pnpm -C console exec playwright install chromium
pnpm -C console run e2e
```

Playwright builds an isolated copy of the console in `node_modules/.cache/e2e-dist` and runs Vite preview on loopback. This catches production bundle loading errors and preserves the deployable `dist` output. The test build uses

- `VITE_AUTH_DISABLED=true`
- `VITE_API_URL=http://127.0.0.1:8080/features`

The tests exercise the rendered console in Chromium. Playwright intercepts admin
HTTP requests and serves workspace and resource fixtures. Unmatched admin requests
are blocked, so the suite runs without a backend or credentials.

## Environment assumptions

- Keep port 4173 free. To test a server you already started, set `PLAYWRIGHT_SKIP_WEB_SERVER=true` and `PLAYWRIGHT_BASE_URL` to its local URL.
- The console selects the active workspace from the mocked workspace response.
- Stop other Vite dev servers for this console before starting the suite to avoid
  a Vite command lock.

## Coverage

- Feature cache config create/edit
- Rule external binding cache, default failure policy, and explicit overrides
- Auth profile cache create/edit against the real console UI
- Segment cache config, record search, and keyboard focus restoration
- Large CSV and JSON imports, preservation of string identifiers, and cancellation
- Resource keys that collide with creation routes, including edits and reloads
- Assignment history on mobile, including keyboard focus after closing the change details
- Experiment cache config
- Feature observability summary, rule metrics, trace filters and rule detail

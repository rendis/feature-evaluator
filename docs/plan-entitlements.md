# Plan entitlements with OFREP

Use the evaluated `value` for a boolean right or a numeric ceiling. The application still owns identity, permission to act for an organization, usage, balances and atomic enforcement of the ceiling.

## What a pack does

Activating a pack makes its direct and inherited features available to targeting rules. It does **not** turn an arbitrary feature on. This preserves the existing behavior of a feature with a default or an explicit denial. The native evaluation result's `packGrant` names a matching pack for diagnostics. OFREP returns the effective value and reason.

In an isolated workspace, create these enabled flags with public access, no experiments and no time restrictions. Use the public policy only for this fixture. In production, protect evaluation with an appropriate access profile and trusted server-provided identities. Rules run in ascending priority order and the first match wins. If priorities tie, the oldest rule wins the tie. Equal creation timestamps are ordered by ascending rule ID. When creating each rule via the API, send `"enabled": true` and `"priority": 1` unless the table specifies a different priority. Omitting `enabled` leaves the rule disabled.

| Flag | Type | Default | Rules in order |
| --- | --- | --- | --- |
| `chat`, `llamadas`, `compartida` | boolean | `false` | `derived.packGranted == true` → `true` |
| `sitios` | number | `0` | Priority 1. `derived.packs.ampliado == true` → `10`<br>Priority 2. `derived.packs.inicial == true` → `5` |
| `sin_regla` | boolean | `false` | None |
| `bloqueada` | boolean | `true` | `user.blocked == true` → `false` |
| `prueba` | boolean | `false` | None. Set `trialValue` to `true`. |

1. Create **Inicial** (`inicial`) with `chat`, `sitios`, `compartida`, `sin_regla` and `bloqueada`.
2. Create **Ampliado** (`ampliado`) inheriting Inicial and adding `llamadas`, `compartida` and `prueba`. Set a future `trialUntil` on Ampliado. The test fixture also lists `sitios` directly on both packs to exercise overlapping membership.
3. Enable both packs. Activate only Ampliado for tenant `A` and only Inicial for tenant `B`. An inherited feature can match the activated child. Inheritance does not create a separate subscription to its parent.

Use a pack trial for targeted access. Its effect ends with the grant or the trial, whichever ends first. A feature-level trial applies across eligible users independently of the plan. When a trial has a value it takes precedence over experiments and rules. Keep unrelated trials and experiments off hard entitlement flags.

## Requests

Send the same JSON body to `POST /ofrep/v1/evaluate/flags/chat` and `POST /ofrep/v1/evaluate/flags` with `Content-Type: application/json`, `X-Workspace` set to the workspace key, and the credentials configured for the feature. Both paths also accept a `/features` prefix. Replace only `tenantId` to test B.

```json
{
  "context": {
    "targetingKey": "A",
    "tenantId": "A",
    "blocked": true
  }
}
```

- A nonblank string `targetingKey` is required. It fills `user.id`, useful for segments and rollouts. In this example the same user visits both organizations. The user ID alone never selects a tenant activation.
- `tenantId` fills `tenant.id`. Explicit nested IDs take precedence over flat fields. Headers such as `X-Tenant-ID` only fill missing IDs. Send stable string IDs, including any leading zeros. For example, pass `"9007199254740993"` in quotes. JSON numbers at or beyond ±2^53 lose the ability to distinguish adjacent integers and are rejected with HTTP 400.
- Resolve the workspace, tenant, user and other trusted attributes on your application server from the authenticated session. A public evaluation endpoint accepts caller-supplied context. Its values alone cannot authorize a request.

## Expected results

The individual response and the corresponding entry in `flags` have the same typed value, reason and variant. `TARGETING_MATCH` can signify an explicit denial. Treat a missing flag, error or unexpected type separately from a successful decision.

| Flag | A with Ampliado | B with Inicial | No activation |
| --- | --- | --- | --- |
| `chat` | true · TARGETING_MATCH | true · TARGETING_MATCH | false · STATIC |
| `llamadas` | true · TARGETING_MATCH | false · STATIC | false · STATIC |
| `sitios` | 10 · TARGETING_MATCH | 5 · TARGETING_MATCH | 0 · STATIC |
| `compartida` | true · TARGETING_MATCH | true · TARGETING_MATCH | false · STATIC |
| `sin_regla` | false · STATIC | false · STATIC | false · STATIC |
| `bloqueada` | false · TARGETING_MATCH | false · TARGETING_MATCH | false · TARGETING_MATCH |
| `prueba` | true · TARGETING_MATCH | false · STATIC | false · STATIC |

The native API reports `trial_active` for A's trial. With both packs activated for A, the first numeric rule wins. Revoking Ampliado then leaves five sites and chat. Revoking the last pack, or allowing the sole activation to expire, restores the last column even with warm Redis feature entries. The same keys in another workspace remain independent.

Bulk evaluations share a lookup for each target within one request. Each flag checks the expiry at its evaluation time. If several matching activations grant the same pack, access lasts until the last one expires. A matching permanent activation keeps access open. A trial still ends at its own deadline. A pack lookup must match both the flag identity and its revision. A concurrent rule edit between these reads returns `PACK_LOOKUP_FAILED` in native evaluation or `GENERAL` in OFREP for that flag. Repeat the evaluation with a fresh request.

Use a separate bulk ETag per workspace, environment, identity and context. Revalidate after a change. A matching response can return HTTP 304 with no body. A client that keeps an old value without revalidating can miss a revocation. For paid operations, fail closed on evaluation errors and enforce limits against the current usage in your own transaction.

## Reproduce

From the repository root, point `DATABASE_URL` to a disposable PostgreSQL instance with permission to create test databases and `REDIS_TEST_ADDR` to a disposable Redis host and port. The tests create isolated workspaces and exercise the HTTP handlers, expression engine and storage.

```sh
go test -C server -race -count=1 -v ./internal/storage/postgres \
  -run '^TestPack(ExactTenantIdentifiers|EvaluationPlans|EvaluationExpiryWithWarmCache|ExpiryAndRenewalUseApplicationTime|SnapshotChecksTimeAndFeatureIdentityPerWorker|GrantDoesNotMixRuleRevisions|SnapshotDetectsMissingAndRecreatedFeatures|RolloutWithoutUser)$'
```

Verify that all eight tests ran. Without these services the integration suite can report skips.

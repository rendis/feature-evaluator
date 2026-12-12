# API Reference

The [OpenAPI schema](../server/docs/openapi.yaml) describes request and response fields. Use JSON bodies and `Content-Type: application/json`. Send one UTF-8 JSON object per request with a body, up to 1 MiB including whitespace. Invalid or oversized JSON returns HTTP 400 from the API. The reverse proxy can reject oversized requests earlier with HTTP 413. Use RFC 3339 timestamps and send IDs as strings.

## Base Paths

| Base path | Purpose |
| --- | --- |
| `/features` | Health, native evaluation and administration |
| `/ofrep/v1` or `/features/ofrep/v1` | OpenFeature Remote Evaluation Protocol (OFREP) |

## Authentication

| Operation | Credentials |
| --- | --- |
| Native flag evaluation and OFREP | Each feature's `accessPolicy` and authentication profile determine what to send. |
| Record conversions | Existing workspace member's Bearer JWT or an admin API key. Both require `experiments.write`. |
| Workspace management | `Authorization: Bearer <token>`. The server checks access to the target workspace separately. |
| Other admin routes | Member's Bearer JWT or `X-Api-Key` containing an admin key with the required permission. Only a subset of permissions can be granted to keys. |

A `public` feature accepts anonymous evaluations and clears its profile binding. An `optional` feature accepts anonymous requests but rejects failed authentication attempts detected by its profile. A `required` feature needs an `authProfileKey` and valid credentials. The server defaults to `required` when creating a feature without an explicit policy.

An administrative key authorizes operations in one workspace. A feature's profile separately defines its inbound authentication, including which credentials to inspect. Development mode with `AUTH_DISABLED=true` uses the configured identity for administrative operations and conversions. Evaluation still follows each feature's policy.

## Common Headers

| Header | Meaning |
| --- | --- |
| `X-Workspace` | Workspace key. Omission selects `default`, which must exist and be active for scoped routes. |
| `X-Environment` | Overrides the native body environment. Use this header to select an environment for OFREP. |
| `X-Tenant-ID`, `X-Campus-ID`, `X-Program-ID` | Fill missing namespace IDs in evaluation context. |
| `X-Request-ID` | Correlation ID echoed in the response. The server generates one when absent. |

## Health

| Method | Route | Description |
| --- | --- | --- |
| `GET` | `/features/healthz` | Liveness probe |
| `GET` | `/features/readyz` | Readiness returns 503 when PostgreSQL is unavailable. A Redis outage alone leaves the service ready with a degraded check. |

## Native Evaluation API

Send IDs as strings to preserve leading zeros and long identifiers. Both native and OFREP requests also accept JSON numbers strictly between −2^53 and 2^53 for user and scope IDs. Use a string for OFREP `targetingKey` in all cases. When an ID is ambiguous or has an unsupported type, the server rejects the entire request with HTTP 400 before evaluating any flag. An explicit `null` ID suppresses fallback.

### POST /features/eval

Evaluate one feature in the selected workspace. For example, a feature may return `true` for enterprise users.

```json
{
  "featureKey": "checkout_v2",
  "context": {
    "user": { "id": "u-123", "plan": "enterprise" },
    "tenant": { "id": "cl" }
  },
  "environment": "production"
}
```

A matching rule can produce this response.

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

Read `error` before consuming `value`. An unknown feature returns HTTP 200 with `error.code` set to `FEATURE_NOT_FOUND`. Invalid requests return 400, denied feature access returns 401 and dependency or value type failures can return 500. A disabled, out-of-window or environment-mismatched feature returns its typed default after access checks.

The response can include `experiment`, `inTrial`, `trialEndsAt`, `packGrant`, `tierKeys` and `metadata`. Use the evaluated `value` for the decision. See [Plan entitlements](plan-entitlements.md) for boolean and numeric examples.

### POST /features/eval/bulk

Send a non-empty `features` array. The response contains `results` in request order, with evaluation errors on individual entries. Items have their own context and environment. Request headers and the body used for rule inputs are shared.

```json
{
  "features": [
    { "featureKey": "checkout_v2", "context": { "user": { "id": "u-123" } }, "environment": "production" },
    { "featureKey": "new_dashboard", "context": { "user": { "id": "u-123" } }, "environment": "production" }
  ]
}
```

### POST /features/eval/active

Evaluate enabled features matching all supplied tags. `totalEvaluated` counts candidates. `features` and `totalActive` include successful, eligible evaluations, even when the returned value is `false`. The response also includes `environment` and `evaluatedAt`.

```json
{
  "context": { "user": { "id": "u-123" } },
  "environment": "production",
  "tags": ["mobile"]
}
```

### POST /features/eval/conversions

Requires `experiments.write` in the experiment's workspace. Supply an existing experiment ID, an exposed user's ID and a configured metric key. Running and completed experiments accept conversions. The server resolves the variant from the exposure and returns 201 on success.

```json
{
  "experimentId": "019cbd76-98e0-7020-a4cd-96acf8bf31c9",
  "userId": "u-123",
  "metricKey": "signup",
  "value": 1
}
```

## OFREP

### POST /ofrep/v1/evaluate/flags/:key

Both OFREP endpoints require a non-blank string `context.targetingKey`.

```json
{
  "context": {
    "targetingKey": "u-123",
    "tenantId": "cl",
    "plan": "enterprise"
  }
}
```

The optional `variant` contains the experiment variant key or the matched rule's name. Empty metadata is omitted.

```json
{
  "key": "checkout_v2",
  "value": true,
  "variant": "Enterprise users",
  "reason": "TARGETING_MATCH"
}
```

### POST /ofrep/v1/evaluate/flags

Send the same body to evaluate all eligible flags. The server omits inactive flags and those blocked by authentication or profile validation. Other per-flag failures can appear alongside successes in the `flags` array with `errorCode` and `errorDetails`.

```json
{
  "flags": [
    { "key": "checkout_v2", "value": true, "variant": "Enterprise users", "reason": "TARGETING_MATCH" }
  ]
}
```

Successful bulk results without inline errors include `ETag` and `Cache-Control: private, no-cache`. Revalidate with `If-None-Match` for the same request. A matching tag returns 304 without a body. Results with inline errors use `Cache-Control: no-store` and omit the tag.

### OFREP Context Mapping

| OFREP context | Evaluation context |
| --- | --- |
| `targetingKey` | `user.id` |
| `tenantId`, `campusId`, `programId` | `tenant.id`, `campus.id`, `program.id` |
| Other flat attributes, except `id` | `user.<field>` |

Nested fields take precedence over flat equivalents, including an explicit `user.id`. Scope headers only fill missing IDs. Use `X-Environment` to target restricted features.

### OFREP Reason Mapping

| OFREP reason | Native evaluation |
| --- | --- |
| `TARGETING_MATCH` | Matched rule or active trial |
| `STATIC` | Default value |
| `SPLIT` | Experiment variant |
| `DISABLED` | Disabled, inactive, expired or environment-mismatched flag on a single evaluation |
| `DEFAULT` | Explicit `rollout_excluded` reason. A rule skipped by rollout normally continues to the next rule or default. |
| `UNKNOWN` | Unmapped reason |

### OFREP Error Codes

| HTTP | Error code | Meaning |
| --- | --- | --- |
| `400` | `PARSE_ERROR` | Invalid JSON request |
| `400` | `INVALID_CONTEXT` | Non-null context with the wrong type, or an invalid user or scope ID |
| `400` | `TARGETING_KEY_MISSING` | Missing or invalid `context.targetingKey` |
| `401` | `GENERAL` | Single flag access denied |
| `404` | `FLAG_NOT_FOUND` | Unknown flag key |
| `500` | `GENERAL` | Single evaluation or bulk request failure |

## Admin API

All routes below are relative to `/features/admin`.

For new feature, pack and segment keys use `^[a-z][a-z0-9_]{1,127}$`. Use the key returned by the server. When updating a feature, rule or pack, send its last `updatedAt` unchanged as `expectedUpdatedAt` to reject stale edits with 409.

### Features

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/features` | `features.read` |
| `POST` | `/features` | `features.write` |
| `GET` | `/features/:key` | `features.read` |
| `PUT` | `/features/:key` | `features.write` |
| `DELETE` | `/features/:key` | `features.write` |
| `PATCH` | `/features/:key/toggle` | `features.write` |
| `GET` | `/environments` | authenticated admin request |
| `GET` | `/tiers` | `features.read` |

Create a feature with a key, name, value type, default and access policy. Defaults, rule values, trial values and experiment variants must have the feature's type. Use JSON booleans, strings, finite numbers or a non-null JSON value for `boolean`, `string`, `number` or `json` respectively. Strings such as `"false"` and `"0"` retain their string type.

```json
{
  "key": "checkout_v2",
  "name": "Checkout",
  "enabled": true,
  "accessPolicy": "public",
  "valueType": "boolean",
  "defaultValue": false,
  "environments": ["production"],
  "evalCacheEnabled": true,
  "evalCacheTTLSeconds": 300
}
```

- List filters include `search` (literal substring of the key or name), `enabled`, `valueType`, `environment` and repeated `tags`. Environment filters include flags available in all environments. Use `view=summary` for compact results, `page` and `pageSize` for pagination (default 20, maximum 100).
- `PUT` requires `name`. Send `description` to preserve it. Use `environments: []` for unrestricted evaluation, including requests without an environment. A non-empty list requires an exact match.
- `activeFrom` and `activeUntil` constrain availability. A `trialUntil` needs a `trialValue`. A trial value alone can support a pack trial.
- `inputContract` declares request inputs. See [Rule Engine](rule-engine.md) for header types, expression bindings, tests and cache settings.

### Rules

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/features/:key/rules` | `features.read` |
| `POST` | `/features/:key/rules` | `features.write` |
| `PUT` | `/features/:key/rules/:ruleId` | `features.write` |
| `DELETE` | `/features/:key/rules/:ruleId` | `features.write` |
| `PUT` | `/features/:key/rules/reorder` | `features.write` |
| `GET` | `/features/:key/expression-schema` | `features.read` |
| `POST` | `/features/:key/expression/test` | `features.write` |

Use `name`, `priority`, `enabled`, `expression` and a typed `value`. New priorities are integers from 0 to 10,000. The default when omitted is 0. Smaller numbers run first. An existing legacy priority can be kept when editing another field. Include `sourceBindings`, `externalApiBindings`, `metadata` and `rolloutPercentage` as needed. Send the complete rule on update. Include the **rule** timestamp as `expectedUpdatedAt` in the update body or as a URL-encoded query parameter for deletion. A conflict returns 409 and preserves the latest revision. Omitting this optional parameter on delete leaves the operation unconditional. The feature detail already includes its rules in priority order. To reorder, send `ruleIds` with all current IDs in the intended order. Include the **feature** timestamp in `expectedUpdatedAt`, preserving its full precision, to detect concurrent changes. On HTTP 409, reload the feature and review the latest order before trying again.

`expressionMode` defaults to `guided`. Use `advanced` for boolean expressions outside the visual editor's supported conditions. Both modes require one binding per distinct `externalApi("key")` and one lookup path per bound segment. See the [rule engine](rule-engine.md) for the validation and simulation endpoints.

### Schedules

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/features/:key/schedules` | `features.read` |
| `POST` | `/features/:key/schedules` | `features.write` |
| `DELETE` | `/schedules/:id` | `features.write` |

Choose a future `scheduledAt`. For example, schedule a toggle as follows.

```json
{
  "changeType": "toggle",
  "payload": { "enabled": true },
  "scheduledAt": "2030-03-10T14:00:00Z"
}
```

Other change types are `default_value`, `environment` and `update`. See [Scheduled changes](flows/schedules-flow.md) for payloads. Only pending changes can be cancelled. To change `rolloutPercentage`, [update the rule](#rules) directly. Schedules only accept feature fields.

### Experiments

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/experiments` | `experiments.read` |
| `GET` | `/experiments/:id` | `experiments.read` |
| `GET` | `/experiments/:id/results` | `experiments.read` |
| `POST` | `/experiments` | `experiments.write` |
| `PUT` | `/experiments/:id` | `experiments.write` |
| `POST` | `/experiments/:id/start` | `experiments.write` |
| `POST` | `/experiments/:id/pause` | `experiments.write` |
| `POST` | `/experiments/:id/complete` | `experiments.write` |
| `POST` | `/experiments/:id/declare-winner` | `experiments.write` |

Create a draft with at least two variants. Each key must be unique. Weights are whole numbers from 0 to 100 and must total 100. There is no fixed maximum variant count. Send the draft's original `updatedAt` unchanged as `expectedUpdatedAt` on PUT to catch stale edits. HTTP 409 signals a concurrent change or a competing start for the same feature.

```json
{
  "featureKey": "checkout_v2",
  "name": "Checkout CTA test",
  "description": "Control vs variant",
  "variants": [
    { "key": "control", "value": false, "weight": 50 },
    { "key": "variant_a", "value": true, "weight": 50 }
  ],
  "metrics": [
    { "key": "signup", "name": "Signup" }
  ]
}
```

Omit `featureKey` when updating a draft. Only one experiment per feature may run at a time. Use `start` to start or resume. Complete a running or paused experiment before calling `declare-winner` with `variantKey`. This sets the feature's default. Results count distinct converted users for the first metric, or exposures only when no metrics are configured.

### Changelog

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/changelog` | `audit.read` |
| `GET` | `/changelog/:entityType/:entityKey` | `audit.read` |

Filter with `entityType`, `entityKey`, `actor`, `action`, `from` and `to`. Use `page` and `pageSize` for pagination.

Changelog entries, audit errors and feature traces share inclusive `from` and `to` filters. Use RFC 3339 timestamps for exact instants or `YYYY-MM-DD` dates for whole UTC days. For example, `?from=2026-03-06&to=2026-03-06` selects March 6 in UTC. A malformed date or a start after the end returns HTTP 400 with message key `error.invalidDateRange`.

### Workspaces

Use a Bearer JWT. Listing returns accessible workspaces and `canBootstrap`. The first creator becomes owner. To create another workspace, set `X-Workspace` to an active workspace you own.

| Method | Route | Notes |
| --- | --- | --- |
| `GET` | `/workspaces` | supports `includeArchived=true` |
| `GET` | `/workspaces/:key` | get one workspace |
| `POST` | `/workspaces` | initial setup or current owner |
| `PUT` | `/workspaces/:key` | owner-only update |
| `POST` | `/workspaces/:key/archive` | target owner |
| `POST` | `/workspaces/:key/restore` | target owner or eligible initial owner |
| `DELETE` | `/workspaces/:key` | backward-compatible alias for archive |

Archiving preserves data and memberships. Evaluation and scoped admin routes return HTTP 403 for an archived workspace. Use the workspace management routes above to list and restore it. [Review pending schedules](flows/workspaces-flow.md#archive-and-restore) before archiving.

### Segments

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/segments` | `segments.read` |
| `POST` | `/segments` | `segments.write` |
| `GET` | `/segments/:key` | `segments.read` |
| `PUT` | `/segments/:key` | `segments.write` |
| `DELETE` | `/segments/:key` | `segments.write` |
| `GET` | `/segments/:key/schema` | `segments.read` |
| `GET` | `/segments/:key/records` | `segments.read` |
| `POST` | `/segments/:key/data/import` | `segments.write` |

Search segments by name or key with `search`. Use `q` to search record keys. Both filters treat `%` and `_` as literal characters. Import replaces the whole dataset. Send `mode` set to `replace`, `sourceType` set to `json` or `csv`, a `recordKeyPath`, an object `schema` and a non-empty `records` array with unique keys. See [Segment imports](flows/segments-flow.md).

For an edit or replacement, send the segment's original `updatedAt` as `expectedUpdatedAt` in the JSON body. For deletion, use the same value as a query parameter. Preserve fractional seconds. If the segment changed, HTTP 409 leaves the current dataset intact. Fetch it again and review the changes before retrying. Clients that omit the revision retain unconditional writes.

### Packs

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/packs` | `packs.read` |
| `GET` | `/packs/:key` | `packs.read` |
| `GET` | `/packs/:key/activations` | `packs.read` |
| `GET` | `/packs/by-target` | `packs.read` |
| `POST` | `/packs` | `packs.write` |
| `PUT` | `/packs/:key` | `packs.write` |
| `DELETE` | `/packs/:key` | `packs.write` |
| `PATCH` | `/packs/:key/toggle` | `packs.write` |
| `POST` | `/packs/:key/activate` | `packs.write` |
| `DELETE` | `/packs/:key/activate` | `packs.write` |

- `GET /packs` searches name and key. `GET /packs/:key/activations` searches target ID and includes expired assignments. Both accept `search`, `page` and `pageSize` and return `data` and `pagination`. Omitting both paging parameters returns all matches.
- Use `featureKeys` for direct features and `inheritsFrom` for parents. The detail response separates `inheritedFeatureKeys`. See [Plan entitlements](plan-entitlements.md).
- Activate with `targetType` (`tenant`, `campus` or `program`), `targetId` and an optional future `expiresAt`. A duplicate active assignment returns 409. Filter `/packs/by-target` with `type` and `id`.
- To revoke, send a DELETE body with `targetType` and `targetId`. Include the activation UUID as `expectedId` to reject a changed assignment with 409.

### Tags

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/tags` | `features.read` |
| `POST` | `/tags` | `features.write` |
| `PUT` | `/tags/:key` | `features.write` |
| `DELETE` | `/tags/:key` | `features.write` |

### Auth profiles, external APIs and security

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/auth-profiles` | `features.read` |
| `GET` | `/auth-profiles/:key` | `features.read` |
| `POST` | `/auth-profiles` | `settings.manage` |
| `POST` | `/auth-profiles/test` | `settings.manage` |
| `PUT` | `/auth-profiles/:key` | `settings.manage` |
| `DELETE` | `/auth-profiles/:key` | `settings.manage` |
| `GET` | `/external-apis` | `features.read` |
| `GET` | `/external-apis/:key` | `features.read` |
| `GET` | `/external-apis/expression-profile` | `features.read` |
| `POST` | `/external-apis/expression/validate` | `features.read` |
| `POST` | `/external-apis` | `settings.manage` |
| `POST` | `/external-apis/test` | `settings.manage` |
| `PUT` | `/external-apis/:key` | `settings.manage` |
| `DELETE` | `/external-apis/:key` | `settings.manage` |
| `GET` | `/system/security-policy` | `security.manage` |
| `PUT` | `/system/security-policy` | `security.manage` |

Profiles validate inbound requests. External APIs supply rule conditions. The security policy controls global CORS origins.

When editing an auth profile or external API, copy the original GET response's `id` and `version` into `expectedId` and `expectedVersion` in the PUT body. These fields protect against concurrent edits and replacement under the same key. On HTTP 409, fetch the current resource and compare it with your draft before retrying.

### Members

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/members/me` | authenticated member |
| `GET` | `/members` | `members.read` |
| `POST` | `/members` | `members.manage` |
| `PUT` | `/members/:id/role` | `members.manage` |
| `DELETE` | `/members/:id` | `members.manage` |
| `POST` | `/members/:id/transfer-ownership` | `ownership.transfer` |

For ownership transfer, the path ID identifies the current owner. Send the recipient's ID as `toMemberId`.

### API Keys

| Method | Route | Permission |
| --- | --- | --- |
| `POST` | `/api-keys` | `members.manage` |
| `GET` | `/api-keys` | `members.manage` |
| `PUT` | `/api-keys/:id/rotate` | `members.manage` |
| `DELETE` | `/api-keys/:id` | `members.manage` |

Create keys with `type` set to `admin`, a `name` and at least one permission. Allowed permissions are read and write for features, segments, packs and experiments, plus `audit.read`. Creation and rotation return the secret once. Rotation replaces the secret immediately and preserves expiry. DELETE revokes the key.

### Expression Tools

| Method | Route | Permission |
| --- | --- | --- |
| `POST` | `/expression/validate` | `features.read` |
| `POST` | `/expression/test` | `features.read`, plus `segments.read` when using `inSegment` |
| `GET` | `/expression/schema` | `features.read` |

### Dashboard and Audit

| Method | Route | Permission |
| --- | --- | --- |
| `GET` | `/dashboard/stats` | `features.read` |
| `GET` | `/dashboard/activity` | `features.read` |
| `GET` | `/dashboard/error-summary` | `features.read` |
| `GET` | `/dashboard/operations` | `features.read` |
| `GET` | `/dashboard/metrics/overview` | `audit.read` |
| `GET` | `/dashboard/metrics/features` | `audit.read` |
| `GET` | `/dashboard/metrics/reasons` | `audit.read` |
| `GET` | `/dashboard/metrics/tenants` | `audit.read` |
| `GET` | `/dashboard/metrics/environments` | `audit.read` |
| `GET` | `/dashboard/metrics/cache` | `audit.read` |
| `GET` | `/dashboard/metrics/external` | `audit.read` |
| `GET` | `/audit/errors` | `audit.read` |
| `GET` | `/features/:key/observability/overview` | `audit.read` |
| `GET` | `/features/:key/observability/rules` | `audit.read` |
| `GET` | `/features/:key/observability/rules/:ruleId` | `audit.read` |
| `GET` | `/features/:key/observability/traces` | `audit.read` |

Dashboard metrics use UTC days. Counts include each evaluation attempt, including those hidden from a bulk response by access policy. If aggregate data cannot be read, the metrics and observability summary endpoints return 503 with `error.metricsUnavailable`. Trace queries use PostgreSQL and can still succeed. Filter audit errors by `featureKey`, `tenantId` and `errorType`. Filter feature traces with `ruleId`, `search` (request ID), `cacheStatus` and `usedRedis`. Both lists support the [date and pagination filters](#changelog).

## Role Matrix

| Permission | Owner | Admin | Editor | Viewer |
| --- | :---: | :---: | :---: | :---: |
| `features.read` | Y | Y | Y | Y |
| `features.write` | Y | Y | Y | - |
| `segments.read` | Y | Y | Y | Y |
| `segments.write` | Y | Y | Y | - |
| `packs.read` | Y | Y | Y | Y |
| `packs.write` | Y | Y | Y | - |
| `experiments.read` | Y | Y | Y | Y |
| `experiments.write` | Y | Y | Y | - |
| `members.read` | Y | Y | Y | Y |
| `members.manage` | Y | Y | - | - |
| `settings.manage` | Y | Y | - | - |
| `security.manage` | Y | - | - | - |
| `audit.read` | Y | Y | Y | Y |
| `workspace.delete` | Y | - | - | - |
| `ownership.transfer` | Y | - | - | - |

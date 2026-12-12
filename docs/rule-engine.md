# Rule Engine

Feature Evaluator uses [Expr](https://github.com/expr-lang/expr). Each rule has a boolean expression and a separate return value of the feature's type. A numeric limit, for example, can use the expression `derived.packs.ampliado == true` and return `10`. See [Plan entitlements](plan-entitlements.md) for a complete example.

The default `expressionMode` for rule writes is `guided`. Use `advanced` to save expressions outside the visual editor's vocabulary, such as `user.age >= tenant.minimumAge`. Both modes check syntax and require boolean conditions. If the server can safely represent an expression as a visual tree it supplies that tree on read. Otherwise the console preserves the expression in advanced mode. Use brackets for JSON keys containing a literal dot, for example `requestBody["plan.level"] == "gold"`.

## Rule Evaluation Order

1. A single evaluation checks the feature's authentication policy and availability. A disabled feature, a request outside its active window or an environment mismatch returns the feature default after access checks.
2. For an eligible feature, the evaluator resolves enabled packs, assignments and trials. An active trial with a trial value takes precedence over a running experiment. A feature-level trial takes precedence over pack trials.
3. A running experiment can assign a variant when `user.id` is present. Otherwise the evaluator proceeds to rules.
4. Enabled rules run in ascending priority order. If priorities tie, the oldest rule wins the tie. Equal creation timestamps are ordered by ascending rule ID. Set distinct priorities when the order matters. The server prepares the rule's segment records and external API results before evaluating its expression. An expression error or a non-boolean result is logged and evaluation continues.
5. A matching rule must pass its percentage rollout. The first qualifying rule supplies its value and its metadata overrides matching feature metadata keys. If none qualifies, the feature default applies.

A missing or null `rolloutPercentage` removes the limit. An integer from 0 to 100 selects a stable fraction of identified users using the feature key, rollout salt and user ID. Zero excludes everyone. Requests without a user ID pass any positive percentage. See [Percentage rollouts](flows/rollout-flow.md).

## Context Variables

Each top-level key in the native `context` becomes an expression variable. Use the [OFREP context mapping](api-reference.md#ofrep-context-mapping) for OpenFeature requests. The evaluator supplies the following additional fields and functions.

| Variable | Source |
| --- | --- |
| `user`, `tenant`, `campus`, `program` | Objects with fields such as `user.id`, `user.plan` or `tenant.id`. The user object defaults to an empty map. Scope headers can fill missing IDs. |
| `headers` | Only headers declared in the feature's `inputContract`, addressed by `expressionKey`. |
| `requestBody` | The request body, or `input.body` when supplied as an object. Bulk requests share this input. |
| `authenticated`, `derived.authenticated` | Result of the feature's authentication profile. |
| `derived.bearerTokenPresent`, `derived.apiKeyPresent` | Presence of a Bearer token or `X-Api-Key` header. Presence alone does not establish identity. |
| `derived.userId`, `derived.email` | Start with user context. Validated subject and email take precedence when present. |
| `derived.subject`, `derived.name` | Available from validated authentication claims when supplied. |
| `derived.packGranted`, `derived.packs.<key>` | Whether any applicable pack grants the feature and the individual pack flags. |
| A bound segment key | Record attributes exposed as an object, for example `accounts.plan`. |

Use a feature's `inputContract` to name typed headers and supply a sample body for the editor. Here is a contract fragment.

```json
{
  "inputContract": {
    "headers": [
      { "headerName": "X-Region", "expressionKey": "region", "type": "string" }
    ],
    "requestBodyExample": { "account": { "id": "acme" } }
  }
}
```

Header types are `string`, `number` and `boolean`. A missing header is absent from `headers`. A value that cannot be converted stays a string. The optional `input.headers` object overrides matching header inputs. Treat caller-supplied fields as targeting data. Use validated claims when identity matters.

## Custom Functions

| Function | Behavior |
| --- | --- |
| `inSegment("beta_users")` | Tests `user.id` against the active dataset's record keys. Use a literal segment key. |
| `externalApi("eligibility")` | Returns the boolean result of a configured external API binding. |
| `now()` | Current time. |
| `dateBefore(date, reference)` | True if the first time strictly precedes the second. |
| `dateAfter(date, reference)` | True if the first time strictly follows the second. |

Date helpers accept times or strings in RFC 3339, `YYYY-MM-DDTHH:MM:SS` or `YYYY-MM-DD` format. Invalid dates return `false`.

### Expression examples

Each line is a separate condition. Select **Advanced** or send `"expressionMode": "advanced"` when saving a rule with `now()`, `dateBefore()` or `dateAfter()`. Use namespace fields to restrict the rule to tenants, campuses or programs.

```expr
user.plan == "enterprise" && user.companySize > 100
user.email endsWith "@example.com"
user.country in ["CL", "CO", "MX"]
tenant.id in ["cl", "co"] && headers.region == "south"
authenticated && derived.subject != nil
inSegment("beta_users") == true && user.active == true
dateBefore(now(), user.trialEnd)
dateAfter(user.subscriptionStart, "2025-01-01")
derived.packGranted == true
derived.packs.ampliado == true
```

## Segment Membership and Record Lookups

The evaluator collects literal `inSegment` references across enabled rules and checks each distinct key once per feature evaluation. A missing user ID or a failed membership lookup yields `false`. Membership uses the record key in the active dataset. Use a record binding to look up a different identifier.

For example, if the [accounts segment](flows/segments-flow.md) uses account IDs as record keys, this boolean rule reads the record for `requestBody.account.id`.

```json
{
  "name": "Enterprise accounts",
  "priority": 1,
  "enabled": true,
  "expression": "accounts.plan == \"enterprise\"",
  "value": true,
  "sourceBindings": {
    "segments": [
      { "segmentKey": "accounts", "lookupPath": "requestBody.account.id" }
    ]
  }
}
```

A lookup path starts with `headers.`, `requestBody.` or `derived.`. A missing input or record exposes an empty object under the segment key. The simulator also reports whether it found the record.

## External Validation

Configure the external API in the workspace first. Outbound integrations and custom HTTP authentication profiles reject loopback, link-local and private network destinations by default. Use a reachable test service when checking the connection and keep these restrictions in production. The following rule assumes an active `eligibility` API with a required `accountId` parameter.

```json
{
  "name": "Eligible accounts",
  "priority": 2,
  "enabled": true,
  "expression": "externalApi(\"eligibility\") == true",
  "value": true,
  "externalApiBindings": [
    {
      "externalApiKey": "eligibility",
      "paramMappings": [
        { "paramName": "accountId", "mode": "input", "inputPath": "requestBody.account.id" }
      ],
      "failMode": "closed",
      "cacheEnabled": true,
      "cacheTTL": 300
    }
  ]
}
```

Use `mode` set to `literal` with `literalValue` for fixed parameters. Each binding is resolved before the rule expression runs, so even a short-circuited expression can trigger a call. The external API's response validation determines the boolean on success.

On a failed call, `failMode` set to `closed` supplies `false`. The visual editor selects this for new conditions. Existing rules keep their policy. For backward compatibility, the API uses `open` (returns `true`) when the field is omitted. The expression then applies any negation. For example, `!externalApi("eligibility")` matches on failure with `closed`.

Use one non-empty literal key for each `inSegment` or `externalApi` call. Each segment record source has one lookup path across the rule. Each distinct external API requires exactly one binding. Extra bindings are rejected. If a legacy rule references an unconfigured API, evaluation skips that rule, including negated calls. Map every required request parameter and expression variable. To introduce a required input on an API in use, add it as optional first, update the rules, then mark it required. Renaming or deleting a referenced API returns HTTP 409.

## Caches

Each process keeps up to 10,000 compiled rule conditions and 256 compiled response checks in separate LRU caches. They use the exact source text as the key. Expressions over 16 KiB run without entering the caches. Each execution supplies the current request's inputs and resolved bindings.

The following optional Redis caches use TTLs in seconds. Enabled TTLs are normalized to 30–3600 seconds. The defaults below apply when enabled without a positive TTL.

| Cached data | Switch | TTL field | Default |
| --- | --- | --- | --- |
| Feature configuration for evaluation | `evalCacheEnabled` | `evalCacheTTLSeconds` | 300 |
| Segment membership | `membershipCacheEnabled` | `membershipCacheTTLSeconds` | 300 |
| Segment records | `recordCacheEnabled` | `recordCacheTTLSeconds` | 300 |
| External API binding result | `cacheEnabled` | `cacheTTL` | 300 |
| Running experiment lookup | `lookupCacheEnabled` | `lookupCacheTTLSeconds` | 60 |
| Custom authentication profile validation | `cacheEnabled` | `cacheTTLSeconds` | 30 |

API key and standard OIDC profiles disable the profile validation cache. Segment caches include the dataset version. A feature configuration cache hit still requires evaluating the request's eligibility and targeting.

## Expression Validation and Testing

Routes below are relative to `/features/admin`. Schema queries, validation and generic tests require `features.read`. The feature-specific simulation requires `features.write`.

- `GET /expression/schema` describes the general expression environment. `GET /features/:key/expression-schema` describes inputs and derived fields for a saved feature.
- `POST /expression/validate` takes an `expression` and returns `valid` and an optional `error`. Validation checks syntax, forbidden patterns, quoted string length (up to 1,000 bytes) and a maximum of five `inSegment` calls. Runtime variables may be undefined at compile time.
- `POST /expression/test` runs an expression with sample `context`. Set `context.authenticated` to simulate authentication. `inSegment` checks real membership and requires `segments.read`. Expressions using `externalApi` return a diagnostic here. Use the feature-specific simulator for a rule that relies on bindings.
- `POST /features/:key/expression/test` accepts the draft expression, optional bindings and a `scenario`. It uses the saved input contract, resolves pack assignments and segments, and can call real external APIs. `scenario.authenticated` simulates a profile result when the feature has a profile.

For example, test a tenant's pack assignment with the feature-specific route. Use a native context or paste an OFREP body with a nonblank `context.targetingKey` and `context.tenantId`. The simulator applies the same precedence to nested IDs and scope headers as the corresponding evaluation endpoint. Quote long numeric identifiers.

```json
{
  "expression": "derived.packGranted == true",
  "scenario": {
    "requestBody": { "context": { "tenant": { "id": "tenant_123" } } }
  }
}
```

Inspect `result`, `matched` and `error` even on HTTP 200. The feature-specific test also reports `derived` and `resolvedSources`. A match describes the expression for this scenario. Use the [evaluation API](api-reference.md) to verify the final typed value after availability checks, trials, experiments, rule ordering and rollout.

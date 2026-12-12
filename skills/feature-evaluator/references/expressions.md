# Rule expressions

Rules use `expr-lang/expr` and must return a boolean. The matched rule's **value** has the feature's type. Use the [MCP discovery workflow](../SKILL.md) to inspect the feature's schema and test a rule in its own context.

Rule writes default to `expressionMode: "guided"`. Use `"advanced"` when a valid boolean expression cannot be rendered in the visual builder. Supply exactly one binding for each distinct `externalApi("key")` used. Keys for both `externalApi` and `inSegment` must be non-empty string literals.

## Evaluation inputs

For `POST /eval`, place targeting information under `context`. The following is the request body inside `fe_call_endpoint`.

```json
{
  "featureKey": "checkout",
  "environment": "dev",
  "context": {
    "user": { "id": "user_1", "plan": "pro" },
    "tenant": { "id": "tenant_1" },
    "custom": { "country": "CL" }
  }
}
```

| Input | How to use it |
|---|---|
| Context | The example exposes `user.plan`, `tenant.id` and `custom.country` as top-level paths. Keep identity checks separate from caller-supplied targeting attributes. |
| Environment | `X-Environment` overrides the body environment. The feature uses it for eligibility before evaluating rules. The supported values are `dev`, `uat` and `production`. An empty feature environment list allows all three. |
| Target headers | `X-Tenant-ID`, `X-Campus-ID` and `X-Program-ID` supply the corresponding `id` when that ID is absent, including in a namespace with other attributes. An explicit ID in the body takes precedence. |
| `headers.*` | The feature's input contract maps selected HTTP headers to expression keys. For example, declare `X-Region` with expression key `region` to use `headers.region`. |
| `requestBody.*` | The request body, including `requestBody.context.user.id` for the single evaluation above. |
| Segment bindings | A rule can look up a record using its configured path. The resulting fields are available under the segment key, for example `customers.plan`. |
| External API bindings | Use `externalApi("eligibility")` for the boolean outcome of a configured external API binding. Testing a binding can make a real outbound request. |

## Authentication

`required` is the default access policy and requires a configured authentication profile. `optional` accepts missing credentials and rejects failed authentication attempts. `public` allows evaluation without authentication.

| Field | Meaning |
|---|---|
| `authenticated`, `derived.authenticated` | Whether the evaluator validated authentication |
| `derived.bearerTokenPresent`, `derived.apiKeyPresent` | Credential presence only |
| `derived.subject`, `derived.name` | Available when supplied by validated authentication |
| `derived.userId`, `derived.email` | Validated subject and email take precedence over the corresponding fields in `context.user` |

For identity-based targeting, check `authenticated` and use validated fields. Caller-provided `user.id` and `user.email` can be useful for targeting even on public flags.

## Membership and packs

Pass a stable `context.user.id` for segment membership, experiment assignment and percentage rollouts. For membership, the evaluator looks up the user ID in the segment's active dataset. Supply the segment's stored key as a literal. An explicit comparison works in the visual rule builder.

```text
inSegment('beta_users') == true
```

Pack grants depend on the workspace and the tenant, campus or program in the request. Use a rule to decide what value a grant returns. The grant alone does not override the feature's default.

| Condition | Matches when |
|---|---|
| `derived.packGranted == true` | Any active pack grants the evaluated feature to this target |
| `derived.packs.ampliado == true` | The activated pack named `ampliado` grants this feature directly or through inheritance |
| `derived.packGranted == true && inSegment('beta_users') == true` | Both the pack and segment conditions hold |

Compare the same feature in an activated and an unactivated target. Include a user inside the segment and a user outside it. Check `value`, `reason`, `matchedRule`, `segments` and `packGrant` where present.

## Additional examples

Each line is a separate expression. Send `"expressionMode": "advanced"` when saving rules with date functions.

```text
user.plan == "pro" && custom.country == "CL"
authenticated && derived.subject == "user_1"
headers.region == "us-east-1"
tenant.id == "tenant_1" && externalApi("eligibility")
dateAfter(now(), "2030-01-01") && dateBefore(now(), "2030-02-01")
```

`now()` uses UTC. Each date comparison takes two arguments and accepts RFC 3339 timestamps or dates such as `2030-01-01`. String helpers include `contains`, `startsWith` and `endsWith`.

## Reading a result

Feature access, enabled state, time window and environment can end evaluation before rules run. A trial with a value or an assigned experiment variant can also take precedence. Otherwise the evaluator considers enabled rules in ascending priority order and checks each matching rule's rollout. The first eligible match supplies the value. If priorities tie, the oldest rule wins the tie. Equal creation timestamps are ordered by ascending rule ID. Set distinct priorities when the order matters. If none qualifies, the feature default applies.

For `POST /eval/bulk`, give each entry in `features` its own key, context and environment, then inspect each result. For `POST /eval/active`, check each returned value. A feature evaluated to its default can appear even when that value is `false`.

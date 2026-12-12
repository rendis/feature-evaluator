---
name: feature-evaluator
description: >-
  Inspect and manage Feature Evaluator flags, rules, segment data, packs,
  experiments and schedules through the repository's OpenAPI MCP proxy.
  Use for evaluation debugging, configuration changes and observability queries.
allowed-tools:
  - mcp__feature-evaluator__*
---

# Feature Evaluator MCP

Use the `feature-evaluator` server. The project configuration reads `server/docs/openapi.yaml` from the repository root and targets `http://localhost:8080/features`. Check the actual connection before acting. See [MCP setup](../../docs/mcp_setup.md) for installation, private authentication and client configuration.

## Discover the operation

Check the registered tools. With the project's `fe` prefix, use this workflow.

1. Call `fe_list_endpoints` with filters such as `{"method":"GET","path_prefix":"/admin/features"}`. For more results, pass `nextCursor` back as `cursor`.
2. Match the HTTP method and path. Pass the returned `toolName` to `fe_describe_endpoint`, for example `{"toolName":"fe_get_admin_features_key"}`. Check `baseURLHint`, security requirements, parameter names and body schema.
3. Use `fe_call_endpoint` with that identifier and the relevant `path`, `query`, `headers`, `cookies` and `body`. The operation identifier is an argument. Only this step sends HTTP.

For a connection check, discover `GET /healthz`, describe it, then call `fe_call_endpoint` with `{"toolName":"fe_get_healthz"}`. Expect status 200 and `body.status` equal to `ok`.

## Work in the intended workspace

- Verify the requested target and send `X-Workspace` in `headers` on each scoped request. An omitted workspace defaults to `default`. Keep credentials in the proxy's private configuration.
- The proxy forwards only declared header parameters. For custom rule inputs, see [evaluation headers](../../docs/mcp_setup.md#check-the-connection). Admin calls require credentials at the proxy even when the local API runs with development auth.
- Read the current resource, rules and dependencies before changing them. Preserve unrelated values. Match the feature's value type for defaults, trials, rule results, experiment variants and scheduled defaults.
- Use integer priorities from 0 to 10,000, with smaller numbers evaluated first. For a rule update or deletion, use the rule's exact `updatedAt` as `expectedUpdatedAt` in the update body or the delete query. On 409 fetch the current rule and review the changes.
- Fetch the feature before reordering rules. Send the full ordered `ruleIds` array and the feature's original `updatedAt` as `expectedUpdatedAt`. If the request returns 409, read the current order again before applying the intended change.
- For auth profile and external API updates, pass the loaded `id` and `version` as `expectedId` and `expectedVersion`. On 409, compare the current resource with the intended change.
- Treat writes, imports and evaluations as real operations. A segment import replaces the dataset. Evaluation can record experiment exposures or trigger configured external requests.
- Check the returned HTTP `status` and `body`. For `status: 0`, inspect `proxy_error`. For evaluation, check `reason` and `error` even on HTTP 200. After a write, read back the resource and check the intended behavior.
- For a future environment change, send `{"environments":["dev","uat"]}` as the `environment` payload. An explicit empty list applies to all environments.

## Diagnose an evaluation

Discover `POST /eval` and inspect the operation before running it. For the local `checkout_v2` example in the README, use these arguments with `fe_call_endpoint`. Expect `true` from the enterprise rule.

```json
{
  "toolName": "fe_post_eval",
  "headers": { "X-Workspace": "default" },
  "body": {
    "featureKey": "checkout_v2",
    "environment": "production",
    "context": {
      "user": { "id": "u-123", "plan": "enterprise" },
      "tenant": { "id": "tenant_1" }
    }
  }
}
```

Check the access policy, enabled state, time window and environment first. Then inspect trials, experiments, pack activations and rules in priority order. Search the endpoint list for `observability` to compare the feature overview, rule statistics and available traces. Inspect the trace query parameters before applying filters.

For expression inputs, membership checks, grants, and examples, use the [expression reference](references/expressions.md). Discover the feature's expression schema and test endpoints to verify rules against its configured bindings.

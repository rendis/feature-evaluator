# Implementation and verification guide

See the [product roadmap](roadmap-features.md) for scope and the [console workflows](../UI-FLOW.md) for usage. This guide maps each behavior to the implementation and its regression tests.

| Area | Behavior to check | Evidence |
| --- | --- | --- |
| [OFREP](../api-reference.md#ofrep) | Individual and bulk evaluation agree on typed values and reasons. A matching bulk ETag can return 304. | [Adapter tests](../../server/internal/handler/ofrep_test.go) and [plan scenarios](../plan-entitlements.md#reproduce) |
| [Rule percentages](../flows/rollout-flow.md) | Increasing the percentage keeps previously included users when the feature key, salt and user IDs stay the same. Zero excludes everyone. Requests without a user ID pass positive percentages. | [Evaluation](../../server/internal/domain/evaluation/service.go) and [rollout tests](../../server/internal/domain/evaluation/rollout_test.go) |
| [Change history](../flows/history-flow.md) | Recorded events expose the actor, action and entity. Entries with field changes show the previous and new values. | [Change comparisons](../../server/internal/domain/changelog/diff_test.go) and [history service](../../server/internal/domain/changelog/service_test.go) |
| [Workspaces](../api-reference.md#workspaces) | Archiving retains the workspace and its data. Scoped evaluation requires an active workspace. Restore makes it accessible again. | [Access checks](../../server/internal/server/middleware/workspace_active.go) and [archive and restore tests](../../server/internal/storage/postgres/workspace_access_integration_test.go) |
| [Scheduled changes](../api-reference.md#schedules) | Schedules update feature fields. A rule percentage is edited on the rule itself. Workers serialize due changes per feature and retry rolled-back transactions. | [Allowed fields](../../server/internal/domain/schedule/payload.go) and [worker tests](../../server/internal/storage/postgres/schedule_worker_test.go) |
| [Experiments](../api-reference.md#experiments) | At least two distinct variant keys and integer weights totaling 100 are required. The service assigns identified users consistently and records exposures for conversion tracking. | [Variant validation and assignment](../../server/internal/domain/experiment/service.go) and [experiment tests](../../server/internal/storage/postgres/experiment_integration_test.go) |

## Reproduce the checks

Use the [development setup](../configuration.md#local-development) and [isolated test databases](../../server/README.md#testing). Run `make quality` from the repository root. Check the integration output for skipped tests when PostgreSQL or Redis is unavailable. For the console, follow the [browser test guide](../../console/e2e/README.md). For API changes, compare the [API reference](../api-reference.md) with the [generated OpenAPI schema](../../server/docs/openapi.yaml).

### Check the lifecycle of a populated workspace

1. In a disposable workspace, create an enabled public test feature, a rule with a 10% rollout and a draft experiment with five variants weighted at 20% each.
2. Schedule a future change to disable the feature. Archive the workspace before the scheduled time. An evaluation targeting that workspace should return HTTP 403.
3. Leave the API running through the next worker poll after the deadline. Restore the workspace and open the feature. The feature should now be disabled, the rule should still show 10% and the draft should retain all five variants.

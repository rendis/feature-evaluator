# Dashboard Flow

[< Back to Overview](../UI-FLOW.md)

## Screen: `/` -- Dashboard

```mermaid
flowchart LR
  DASH["Dashboard"]
  DASH -- "View audit log" --> AUDIT["/audit"]
  DASH -- "Create feature" --> FNEW["/features/new"]
  DASH -- "Recently edited features" --> DETAIL["/features/:key"]
```

## Workspace overview

The four cards count features, enabled features, segments and memberships in the active workspace. One user in two segments contributes two memberships.

**Services** shows global PostgreSQL and Redis status, latency and the time of the last check. Refresh status to check again. The usage figures alongside those checks cover the current workspace for today in UTC. They include evaluations, errors, cache hits, rate limiting, external latency and circuit events. When Redis is degraded or offline, this panel marks the workspace metrics as unavailable.

If the workspace has no features, users with `features.write` can [create the first feature](features-flow.md). Once a feature exists, the dashboard also shows activity, errors and performance.

## Investigate a change

- **Recently edited features** lists links to the ten most recently updated features. For a timeline of individual edits, use [Change History](history-flow.md).
- Under **Logged errors**, review saved evaluation errors by type. Choose **View audit log** to [filter the entries](audit-flow.md).
- **Last 7 days** shows evaluations and errors by UTC day. Select a day to inspect its counts. Switch between **Features**, **Reasons** and **Environments** for the period's breakdown. Use **Refresh dashboard** to reload the data.
